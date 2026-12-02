import * as vscode from 'vscode';

import { type GitInspectionPort, type RepositoryLocation } from '../../application/ports/git';

type GitApiRepositoryLike = {
  readonly rootUri: { readonly fsPath: string };
};

type GitApiLike = {
  readonly repositories: readonly GitApiRepositoryLike[];
};

type GitExtensionLike = {
  getAPI(version: 1): GitApiLike;
};

const isGitExtensionLike = (value: unknown): value is GitExtensionLike =>
  typeof value === 'object'
  && value !== null
  && 'getAPI' in value
  && typeof value.getAPI === 'function';

const gitApiRepositoryPaths = async (): Promise<string[]> => {
  const extension = vscode.extensions.getExtension<unknown>('vscode.git');
  if (extension === undefined) {
    return [];
  }
  const exports: unknown = await extension.activate();
  if (!isGitExtensionLike(exports)) {
    return [];
  }

  return exports.getAPI(1).repositories.map((repository) => repository.rootUri.fsPath);
};

export const candidateFolderPaths = async (): Promise<string[]> => {
  const folders = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
  const nativeRepositories = await gitApiRepositoryPaths();

  return [ ...new Set([ ...folders, ...nativeRepositories ]) ];
};

export const discoverRepositories = async (
  inspection: GitInspectionPort,
  candidates: readonly string[],
): Promise<RepositoryLocation[]> => {
  const byRoot = new Map<string, RepositoryLocation>();
  for (const candidate of candidates) {
    const resolved = await inspection.resolveRepository(candidate);
    if (resolved.ok) {
      byRoot.set(resolved.value.root.toLowerCase(), resolved.value);
    }
  }

  return [ ...byRoot.values() ];
};
