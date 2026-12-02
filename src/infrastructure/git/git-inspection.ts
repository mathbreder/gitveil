import { join } from 'node:path';

import { type GitInspectionPort, type RepositoryLocation } from '../../application/ports/git';
import { type GitFailure, type IndexFlagSnapshot, type StatusEntry } from '../../application/types';
import { type InProgressOperation } from '../../domain/protection';
import { parseRelativePath, type RelativePath } from '../../domain/relative-path';
import { err, ok, type Result } from '../../domain/result';
import { pathExists, resolveInside } from '../fs-utils';

import {
  parseBranchList,
  parseLsFilesStage,
  parseLsFilesVerbose,
  parseStatusPorcelain,
  parseWorktreeRoots,
  splitNul,
} from './git-parsers';
import { GitCommandError, type GitRunner } from './git-runner';

const PATH_CHUNK_SIZE = 200;

const IN_PROGRESS_MARKERS: ReadonlyArray<readonly [InProgressOperation, string]> = [
  [ 'merge', 'MERGE_HEAD' ],
  [ 'rebase', 'rebase-merge' ],
  [ 'rebase', 'rebase-apply' ],
  [ 'cherry-pick', 'CHERRY_PICK_HEAD' ],
  [ 'revert', 'REVERT_HEAD' ],
];

export const literalPathspec = (path: string): string => `:(literal)${path}`;

export const chunk = <T>(items: readonly T[], size: number): T[][] => {
  const groups: T[][] = [];
  for (let start = 0; start < items.length; start += size) {
    groups.push(items.slice(start, start + size));
  }

  return groups;
};

const toCanonical = (path: string): string => path.trim().replace(/\\/g, '/');

const toRelative = (path: string): RelativePath => {
  const parsed = parseRelativePath(path);
  if (!parsed.ok) {
    throw new GitCommandError('git-failed', `unexpected path from git: ${parsed.error.detail}`, []);
  }

  return parsed.value;
};

const toFailure = (error: unknown): GitFailure => {
  if (error instanceof GitCommandError) {
    return { code: error.code, message: error.message };
  }
  const message = error instanceof Error ? error.message : String(error);

  return { code: 'git-failed', message };
};

export class GitInspection implements GitInspectionPort {
  constructor(private readonly runner: GitRunner) {}

  public async resolveRepository(path: string): Promise<Result<RepositoryLocation, GitFailure>> {
    try {
      const result = await this.runner.run(path, [
        'rev-parse',
        '--path-format=absolute',
        '--show-toplevel',
        '--git-common-dir',
        '--git-dir',
      ]);
      const [ root, commonDir, gitDir ] = result.stdout.split(/\r?\n/);
      if (
        root === undefined
        || commonDir === undefined
        || gitDir === undefined
        || root.length === 0
      ) {
        return err({ code: 'not-a-repository', message: path });
      }

      return ok({
        root: toCanonical(root),
        commonDir: toCanonical(commonDir),
        gitDir: toCanonical(gitDir),
      });
    } catch (error) {
      return err(toFailure(error));
    }
  }

  public async readIndexFlags(
    root: string,
    paths?: readonly RelativePath[],
  ): Promise<ReadonlyMap<string, IndexFlagSnapshot>> {
    if (paths === undefined) {
      const output = await this.runner.run(root, [ 'ls-files', '-v', '-z' ]);

      return parseLsFilesVerbose(output.stdout);
    }
    const merged = new Map<string, IndexFlagSnapshot>();
    for (const group of chunk(paths, PATH_CHUNK_SIZE)) {
      const output = await this.runner.run(root, [
        'ls-files',
        '-v',
        '-z',
        '--',
        ...group.map(literalPathspec),
      ]);
      for (const [ path, flags ] of parseLsFilesVerbose(output.stdout)) {
        merged.set(path, flags);
      }
    }

    return merged;
  }

  public async findWorktreeChanges(
    root: string,
    paths: readonly RelativePath[],
  ): Promise<readonly RelativePath[]> {
    const changed: RelativePath[] = [];
    for (const group of chunk(paths, PATH_CHUNK_SIZE)) {
      const index = await this.runner.run(root, [
        'ls-files',
        '-s',
        '-z',
        '--',
        ...group.map(literalPathspec),
      ]);
      const blobs = parseLsFilesStage(index.stdout);
      const present: string[] = [];
      for (const [ path ] of blobs) {
        if (await pathExists(resolveInside(root, path))) {
          present.push(path);
        } else {
          changed.push(toRelative(path));
        }
      }
      if (present.length === 0) {
        continue;
      }
      const hashes = await this.runner.run(root, [ 'hash-object', '--stdin-paths' ], {
        input: present.join('\n'),
      });
      const lines = hashes.stdout.split(/\r?\n/).filter((line) => line.length > 0);
      present.forEach((path, position) => {
        if (lines[position] !== blobs.get(path)) {
          changed.push(toRelative(path));
        }
      });
    }

    return changed;
  }

  public async readStatus(
    root: string,
    pathspecs: readonly string[],
  ): Promise<readonly StatusEntry[]> {
    if (pathspecs.length === 0) {
      return [];
    }
    const output = await this.runner.run(root, [
      'status',
      '--porcelain=v1',
      '-z',
      '--ignored=matching',
      '--untracked-files=all',
      '--',
      ...pathspecs,
    ]);

    return parseStatusPorcelain(output.stdout);
  }

  public async readStagedPaths(root: string): Promise<readonly string[]> {
    const output = await this.runner.run(root, [ 'diff', '--cached', '--name-only', '-z' ]);

    return splitNul(output.stdout);
  }

  public async readConflictedPaths(root: string): Promise<readonly string[]> {
    const output = await this.runner.run(root, [ 'diff', '--name-only', '--diff-filter=U', '-z' ]);

    return splitNul(output.stdout);
  }

  public async readInProgressOperations(
    location: RepositoryLocation,
  ): Promise<readonly InProgressOperation[]> {
    const found: InProgressOperation[] = [];
    for (const [ operation, marker ] of IN_PROGRESS_MARKERS) {
      if (await pathExists(join(location.gitDir, marker))) {
        found.push(operation);
      }
    }

    return [ ...new Set(found) ];
  }

  public async listLocalBranches(root: string): Promise<readonly string[]> {
    const output = await this.runner.run(root, [
      'for-each-ref',
      '--format=%(refname:short)',
      'refs/heads',
    ]);

    return parseBranchList(output.stdout);
  }

  public async listWorktreeRoots(root: string): Promise<readonly string[]> {
    const output = await this.runner.run(root, [ 'worktree', 'list', '--porcelain' ]);

    return parseWorktreeRoots(output.stdout).map(toCanonical);
  }
}
