import { type RelativePath } from '../../domain/relative-path';
import { ok, type Result } from '../../domain/result';
import { type ReleasedFlag } from '../../domain/transaction';
import { type GitMutationPort } from '../ports/git';
import { type GitFailure, type IndexFlagSnapshot, type RepositoryContext } from '../types';

export type ReleaseOutcome = {
  readonly released: readonly ReleasedFlag[];
  readonly failure: GitFailure | undefined;
};

export const flagsToRelease = (
  paths: readonly RelativePath[],
  flagged: ReadonlyMap<string, IndexFlagSnapshot>,
): ReleasedFlag[] => {
  const released: ReleasedFlag[] = [];
  for (const path of paths) {
    const snapshot = flagged.get(path);
    if (snapshot === undefined) {
      continue;
    }
    if (snapshot.skipWorktree) {
      released.push({ path, mechanism: 'skip-worktree' });
    }
    if (snapshot.assumeUnchanged) {
      released.push({ path, mechanism: 'assume-unchanged' });
    }
  }

  return released;
};

export const restoreFlags = async (
  mutation: GitMutationPort,
  context: RepositoryContext,
  flags: readonly ReleasedFlag[],
): Promise<Result<void, GitFailure>> => {
  for (const flag of flags) {
    const result = await mutation.setIndexFlag(context.root, flag.path, flag.mechanism, true);
    if (!result.ok) {
      return result;
    }
  }

  return ok(undefined);
};

export const releaseFlags = async (
  mutation: GitMutationPort,
  context: RepositoryContext,
  flags: readonly ReleasedFlag[],
): Promise<ReleaseOutcome> => {
  const released: ReleasedFlag[] = [];
  for (const flag of flags) {
    const result = await mutation.setIndexFlag(context.root, flag.path, flag.mechanism, false);
    if (!result.ok) {
      await restoreFlags(mutation, context, released);

      return { released: [], failure: result.error };
    }
    released.push(flag);
  }

  return { released, failure: undefined };
};
