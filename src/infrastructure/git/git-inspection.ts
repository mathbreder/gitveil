import { join } from 'node:path';

import { type GitInspectionPort, type RepositoryLocation } from '../../application/ports/git';
import { type GitFailure, type IndexFlagSnapshot, type StatusEntry } from '../../application/types';
import { type InProgressOperation } from '../../domain/protection';
import { parseRelativePath, type RelativePath } from '../../domain/relative-path';
import { type RenameCandidate } from '../../domain/rename-plan';
import { err, ok, type Result } from '../../domain/result';
import { pathExists, resolveInside } from '../fs-utils';

import {
  parseBranchList,
  parseLsFilesStage,
  parseLsFilesVerbose,
  parseNameStatusRenames,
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

  public async readPathStatus(root: string, path: RelativePath): Promise<readonly StatusEntry[]> {
    return this.readStatus(root, [ literalPathspec(path) ]);
  }

  public async listChangedPaths(
    root: string,
    from: string,
    to: string,
  ): Promise<readonly string[]> {
    const output = await this.runner.run(root, [
      'diff',
      '--name-only',
      '-z',
      '--no-renames',
      from,
      to,
    ]);

    return splitNul(output.stdout);
  }

  public async listRenameCandidates(
    root: string,
    from: string,
    to: string,
  ): Promise<readonly RenameCandidate[]> {
    const output = await this.runner.run(root, [
      'diff',
      '--name-status',
      '-z',
      '-M',
      '-C',
      from,
      to,
    ]);

    return parseNameStatusRenames(output.stdout);
  }

  public async readIndexBlob(root: string, path: RelativePath): Promise<string | undefined> {
    const output = await this.runner.run(root, [ 'ls-files', '-s', '-z', '--', literalPathspec(path) ]);
    const entry = splitNul(output.stdout).find((token) => token.endsWith(`\t${path}`));
    const [ , blob, stage ] = entry?.split(/[ \t]/) ?? [];

    return stage === '0' ? blob : undefined;
  }

  public async readBlobAt(
    root: string,
    revision: string,
    path: RelativePath,
  ): Promise<string | undefined> {
    const output = await this.runner.run(
      root,
      [ 'ls-tree', '-z', revision, '--', path ],
      { okExitCodes: [ 0, 128 ] },
    );
    const entry = splitNul(output.stdout).find((token) => token.endsWith(`\t${path}`));
    const [ , type, oid ] = entry?.split(/[ \t]/) ?? [];

    return type === 'blob' ? oid : undefined;
  }

  public async hashWorktreeFile(root: string, path: RelativePath): Promise<string | undefined> {
    const output = await this.runner.run(root, [ 'hash-object', '--', path ], { okExitCodes: [ 0, 1 ] });
    const hash = output.stdout.trim();

    return output.exitCode === 0 && hash.length > 0 ? hash : undefined;
  }

  public async resolveObject(root: string, spec: string): Promise<string | undefined> {
    const output = await this.runner.run(
      root,
      [ 'rev-parse', '--verify', '--quiet', spec ],
      { okExitCodes: [ 0, 1 ] },
    );
    const oid = output.stdout.trim();

    return output.exitCode === 0 && oid.length > 0 ? oid : undefined;
  }

  public async readHead(root: string): Promise<string | undefined> {
    const output = await this.runner.run(
      root,
      [ 'rev-parse', '--verify', '--quiet', 'HEAD' ],
      { okExitCodes: [ 0, 1 ] },
    );
    const head = output.stdout.trim();

    return output.exitCode === 0 && head.length > 0 ? head : undefined;
  }

  public async listIndexPathsUnder(root: string, path: RelativePath): Promise<readonly string[]> {
    const output = await this.runner.run(root, [
      'ls-files',
      '-z',
      '--',
      literalPathspec(path),
    ]);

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

  public async readSwitchBlockers(
    root: string,
    paths: readonly RelativePath[],
  ): Promise<ReadonlyMap<string, readonly RelativePath[]>> {
    const blockers = new Map<string, readonly RelativePath[]>();
    if (paths.length === 0 || !(await this.hasHead(root))) {
      return blockers;
    }
    const head = await this.readTreeBlobs(root, 'HEAD', paths);
    const changed: RelativePath[] = [];
    for (const path of paths) {
      if ((await this.workingBlob(root, path)) !== head.get(path)) {
        changed.push(path);
      }
    }
    if (changed.length === 0) {
      return blockers;
    }
    const current = await this.currentBranch(root);
    for (const branch of await this.listLocalBranches(root)) {
      if (branch === current) {
        continue;
      }
      const target = await this.readTreeBlobs(root, branch, changed);
      const blocked = changed.filter((path) => target.get(path) !== head.get(path));
      if (blocked.length > 0) {
        blockers.set(branch, blocked);
      }
    }

    return blockers;
  }

  private async hasHead(root: string): Promise<boolean> {
    const output = await this.runner.run(
      root,
      [ 'rev-parse', '--verify', '--quiet', 'HEAD' ],
      { okExitCodes: [ 0, 1 ] },
    );

    return output.exitCode === 0;
  }

  private async currentBranch(root: string): Promise<string | undefined> {
    const output = await this.runner.run(
      root,
      [ 'symbolic-ref', '--quiet', '--short', 'HEAD' ],
      { okExitCodes: [ 0, 1 ] },
    );
    const name = output.stdout.trim();

    return output.exitCode === 0 && name !== '' ? name : undefined;
  }

  private async workingBlob(root: string, path: RelativePath): Promise<string | undefined> {
    if (!(await pathExists(join(root, ...path.split('/'))))) {
      return undefined;
    }
    const output = await this.runner.run(root, [ 'hash-object', '--', path ]);

    return output.stdout.trim();
  }

  private async readTreeBlobs(
    root: string,
    ref: string,
    paths: readonly RelativePath[],
  ): Promise<Map<string, string>> {
    const blobs = new Map<string, string>();
    for (const group of chunk(paths, PATH_CHUNK_SIZE)) {
      const output = await this.runner.run(root, [
        'ls-tree',
        '-z',
        ref,
        '--',
        ...group.map(literalPathspec),
      ]);
      for (const record of splitNul(output.stdout)) {
        const match = /^\d+ blob ([0-9a-f]+)\t(.+)$/s.exec(record);
        if (match !== null) {
          blobs.set(match[2] ?? '', match[1] ?? '');
        }
      }
    }

    return blobs;
  }
}
