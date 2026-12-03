import { randomUUID } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { type GitMutationPort, type StashApplyOutcome } from '../../application/ports/git';
import { type GitFailure } from '../../application/types';
import { type FilterMechanism } from '../../domain/filter-entry';
import { type ProtectedOperation } from '../../domain/protection';
import { type RelativePath } from '../../domain/relative-path';
import { err, ok, type Result } from '../../domain/result';

import { literalPathspec } from './git-inspection';
import { parseStashList, splitNul } from './git-parsers';
import { GitCommandError, type GitRunner } from './git-runner';

export const updateIndexFlagArgument = (
  mechanism: Exclude<FilterMechanism, 'exclude'>,
  enabled: boolean,
): string => {
  if (mechanism === 'skip-worktree') {
    return enabled ? '--skip-worktree' : '--no-skip-worktree';
  }

  return enabled ? '--assume-unchanged' : '--no-assume-unchanged';
};

const referenceArguments = (
  command: 'checkout' | 'switch',
  reference: string,
): Result<string[], GitFailure> => {
  if (reference.trim().length === 0 || reference.startsWith('-')) {
    return err({ code: 'git-failed', message: `invalid reference: ${reference}` });
  }

  return ok([ command, reference ]);
};

export const operationArguments = (operation: ProtectedOperation): Result<string[], GitFailure> => {
  switch (operation.kind) {
    case 'pull':
      return ok([ 'pull', '--no-edit' ]);
    case 'checkout':
      return referenceArguments('checkout', operation.ref);
    case 'switch-branch':
      return referenceArguments('switch', operation.branch);
  }
};

const toFailure = (error: unknown): GitFailure => {
  if (error instanceof GitCommandError) {
    return { code: error.code, message: error.message };
  }

  return { code: 'git-failed', message: error instanceof Error ? error.message : String(error) };
};

export class GitMutation implements GitMutationPort {
  constructor(private readonly runner: GitRunner) {}

  public async setIndexFlag(
    root: string,
    path: RelativePath,
    mechanism: Exclude<FilterMechanism, 'exclude'>,
    enabled: boolean,
  ): Promise<Result<void, GitFailure>> {
    try {
      await this.runner.run(root, [
        'update-index',
        updateIndexFlagArgument(mechanism, enabled),
        '--',
        path,
      ]);

      return ok(undefined);
    } catch (error) {
      return err(toFailure(error));
    }
  }

  public async createStash(
    root: string,
    paths: readonly RelativePath[],
    marker: string,
  ): Promise<Result<string | undefined, GitFailure>> {
    if (paths.length === 0) {
      return ok(undefined);
    }
    const pathspecFile = join(tmpdir(), `gitveil-pathspec-${randomUUID()}.txt`);
    try {
      const payload = `${paths.map(literalPathspec).join('\0')}\0`;
      await writeFile(pathspecFile, payload, 'utf8');
      await this.runner.run(root, [
        'stash',
        'push',
        '--message',
        marker,
        '--pathspec-from-file',
        pathspecFile,
        '--pathspec-file-nul',
      ]);

      return ok(await this.findStashCommit(root, marker));
    } catch (error) {
      return err(toFailure(error));
    } finally {
      await rm(pathspecFile, { force: true });
    }
  }

  public async findStashCommit(root: string, marker: string): Promise<string | undefined> {
    const output = await this.runner.run(root, [ 'stash', 'list', '--format=%H%x09%gs' ]);

    return parseStashList(output.stdout).find((entry) => entry.subject.includes(marker))?.commit;
  }

  public async restoreStashWorktree(
    root: string,
    commit: string,
    path: RelativePath,
  ): Promise<Result<void, GitFailure>> {
    try {
      await this.runner.run(root, [ 'reset', '--quiet', '--', literalPathspec(path) ]);
      await this.runner.run(root, [
        'restore',
        `--source=${commit}`,
        '--worktree',
        '--',
        literalPathspec(path),
      ]);

      return ok(undefined);
    } catch (error) {
      return err(toFailure(error));
    }
  }

  public async restoreFromHead(
    root: string,
    path: RelativePath,
  ): Promise<Result<void, GitFailure>> {
    try {
      await this.runner.run(root, [
        'restore',
        '--source=HEAD',
        '--staged',
        '--worktree',
        '--',
        literalPathspec(path),
      ]);

      return ok(undefined);
    } catch (error) {
      return err(toFailure(error));
    }
  }

  public async applyStash(
    root: string,
    commit: string,
    withIndex: boolean,
  ): Promise<Result<StashApplyOutcome, GitFailure>> {
    try {
      await this.runner.run(root, [
        'stash',
        'apply',
        ...(withIndex ? [ '--index' ] : []),
        commit,
      ]);

      return ok({ status: 'applied' });
    } catch (error) {
      const conflicted = await this.conflictedPaths(root);
      if (conflicted.length > 0) {
        return ok({ status: 'conflict', conflictedPaths: conflicted });
      }

      return err(toFailure(error));
    }
  }

  public async dropStash(root: string, commit: string): Promise<Result<void, GitFailure>> {
    try {
      const output = await this.runner.run(root, [ 'stash', 'list', '--format=%H' ]);
      const position = output.stdout
        .split(/\r?\n/)
        .filter((line) => line.length > 0)
        .indexOf(commit);
      if (position < 0) {
        return ok(undefined);
      }
      await this.runner.run(root, [ 'stash', 'drop', '--quiet', `stash@{${position}}` ]);

      return ok(undefined);
    } catch (error) {
      return err(toFailure(error));
    }
  }

  public async unstagePath(root: string, path: RelativePath): Promise<Result<void, GitFailure>> {
    try {
      const head = await this.runner.run(
        root,
        [ 'rev-parse', '--verify', '--quiet', 'HEAD' ],
        { okExitCodes: [ 0, 1 ] },
      );
      const args = head.exitCode === 0
        ? [ 'restore', '--staged', '--', literalPathspec(path) ]
        : [ 'rm', '--cached', '--quiet', '--', literalPathspec(path) ];
      await this.runner.run(root, args);

      return ok(undefined);
    } catch (error) {
      return err(toFailure(error));
    }
  }

  public async removeFromIndex(
    root: string,
    path: RelativePath,
  ): Promise<Result<void, GitFailure>> {
    try {
      await this.runner.run(root, [
        'rm',
        '--cached',
        '--quiet',
        '--force',
        '--',
        literalPathspec(path),
      ]);

      return ok(undefined);
    } catch (error) {
      return err(toFailure(error));
    }
  }

  public async resetMerge(root: string): Promise<Result<void, GitFailure>> {
    try {
      await this.runner.run(root, [ 'reset', '--merge', '--quiet' ]);

      return ok(undefined);
    } catch (error) {
      return err(toFailure(error));
    }
  }

  public async runOperation(
    root: string,
    operation: ProtectedOperation,
  ): Promise<Result<void, GitFailure>> {
    const args = operationArguments(operation);
    if (!args.ok) {
      return args;
    }
    try {
      await this.runner.run(root, args.value);

      return ok(undefined);
    } catch (error) {
      return err(toFailure(error));
    }
  }

  private async conflictedPaths(root: string): Promise<string[]> {
    const output = await this.runner.run(root, [ 'diff', '--name-only', '--diff-filter=U', '-z' ]);

    return splitNul(output.stdout);
  }
}
