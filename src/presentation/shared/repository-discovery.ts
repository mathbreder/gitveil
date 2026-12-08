import { access, readdir, readFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';

import * as vscode from 'vscode';

import { type GitInspectionPort, type RepositoryLocation } from '../../application/ports/git';

import { activateBuiltInGitExtension } from './built-in-git';
import { mapWithConcurrency } from './concurrency';
import {
  isCaseInsensitivePlatform,
  isPathInsideOrEqual,
  repositoryIdentityKey,
  sameRepositoryRoot,
} from './repository-identity';

const IGNORED_CHILD_DIRECTORIES = new Set([ '.git', 'node_modules' ]);

const hasGitMarker = async (directory: string): Promise<boolean> => {
  try {
    await access(join(directory, '.git'));

    return true;
  } catch {
    return false;
  }
};

const unquote = (value: string): string => {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2
    && ((trimmed.startsWith('"') && trimmed.endsWith('"'))
      || (trimmed.startsWith('\'') && trimmed.endsWith('\'')))
  ) {
    return trimmed.slice(1, -1);
  }

  return trimmed;
};

export const parseGitmodulesPaths = (content: string): string[] => {
  const paths: string[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#') || line.startsWith(';')) {
      continue;
    }
    const match = /^path\s*=\s*(.+)$/i.exec(line);
    if (match?.[1] === undefined) {
      continue;
    }
    const value = unquote(match[1]);
    if (value.length > 0) {
      paths.push(value);
    }
  }

  return paths;
};

export const scanSubmoduleRepositories = async (
  folderPath: string,
  caseInsensitive: boolean = isCaseInsensitivePlatform(),
): Promise<string[]> => {
  let content: string;
  try {
    content = await readFile(join(folderPath, '.gitmodules'), 'utf8');
  } catch {
    return [];
  }

  const found: string[] = [];
  for (const relPath of parseGitmodulesPaths(content)) {
    if (isAbsolute(relPath)) {
      continue;
    }
    const candidate = resolve(folderPath, relPath);
    if (
      !isPathInsideOrEqual(folderPath, candidate, caseInsensitive)
      || sameRepositoryRoot(folderPath, candidate, caseInsensitive)
    ) {
      continue;
    }
    if (await hasGitMarker(candidate)) {
      found.push(candidate);
    }
  }

  return found;
};

const scanDirectChildren = async (folderPath: string): Promise<string[]> => {
  try {
    const entries = await readdir(folderPath, { withFileTypes: true });
    const discovered: string[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || IGNORED_CHILD_DIRECTORIES.has(entry.name)) {
        continue;
      }
      const candidate = join(folderPath, entry.name);
      if (await hasGitMarker(candidate)) {
        discovered.push(candidate);
      }
    }

    return discovered;
  } catch {
    return [];
  }
};

export const scanImmediateChildRepositories = async (folderPath: string): Promise<string[]> => {
  const [ children, submodules ] = await Promise.all([
    scanDirectChildren(folderPath),
    scanSubmoduleRepositories(folderPath),
  ]);

  return [ ...new Set([ ...children, ...submodules ]) ];
};

const nativeRepositoryPaths = async (): Promise<string[]> => {
  const gitExports = await activateBuiltInGitExtension();
  if (gitExports?.enabled !== true) {
    return [];
  }
  try {
    return gitExports.getAPI(1).repositories.map((repository) => repository.rootUri.fsPath);
  } catch {
    return [];
  }
};

export const candidateFolderPaths = async (): Promise<string[]> => {
  const folders = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
  const childRepos = await Promise.all(folders.map(scanImmediateChildRepositories));
  const nativeRepositories = await nativeRepositoryPaths();

  return [ ...new Set([ ...folders, ...childRepos.flat(), ...nativeRepositories ]) ];
};

const DISCOVERY_CONCURRENCY = 6;

export const discoverRepositories = async (
  inspection: GitInspectionPort,
  candidates: readonly string[],
  caseInsensitive: boolean = isCaseInsensitivePlatform(),
): Promise<RepositoryLocation[]> => {
  const outcomes = await mapWithConcurrency(
    candidates,
    DISCOVERY_CONCURRENCY,
    async (candidate) => {
      try {
        const resolved = await inspection.resolveRepository(candidate);

        return resolved.ok ? resolved.value : undefined;
      } catch {
        // Ignore unexpected failures for individual candidates so healthy roots still resolve.
        return undefined;
      }
    },
  );

  const byRoot = new Map<string, RepositoryLocation>();
  for (const location of outcomes) {
    if (location === undefined) {
      continue;
    }
    const key = repositoryIdentityKey(location.root, caseInsensitive);
    if (!byRoot.has(key)) {
      byRoot.set(key, location);
    }
  }

  return [ ...byRoot.entries() ]
    .sort(([ leftKey ], [ rightKey ]) => leftKey.localeCompare(rightKey))
    .map(([ , location ]) => location);
};
