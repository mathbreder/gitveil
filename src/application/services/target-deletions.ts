import { parseRelativePath } from '../../domain/relative-path';
import { type GitInspectionPort, type GitMutationPort } from '../ports/git';
import { type FileSystemPort } from '../ports/storage';
import { type RepositoryContext } from '../types';

export type TargetDeletionDeps = {
  readonly inspection: GitInspectionPort;
  readonly mutation: GitMutationPort;
  readonly files: FileSystemPort;
};

const resolveOne = async (
  deps: TargetDeletionDeps,
  context: RepositoryContext,
  path: string,
): Promise<boolean> => {
  const parsed = parseRelativePath(path);
  if (!parsed.ok) {
    return false;
  }
  const statuses = await deps.inspection.readPathStatus(context.root, parsed.value);
  const status = statuses.find((entry) => entry.path === path);
  const deletedByTarget = status?.index === 'D' && status.worktree === 'U';
  const bothDeleted = status?.index === 'D' && status.worktree === 'D';
  const localKept = deletedByTarget && (await deps.files.exists(context, path));
  const collides = (await deps.inspection.listIndexPathsUnder(context.root, parsed.value))
    .some((indexed) => indexed !== path);
  if (collides || !(localKept || bothDeleted)) {
    return false;
  }
  const removed = await deps.mutation.removeFromIndex(context.root, parsed.value);

  return removed.ok;
};

/**
 * Resolves stash conflicts where the target branch deleted a file that the local copy still has.
 * Only the index entry is removed, so the local bytes stay in the working tree as an
 * untracked file.
 * Any other conflict, including a path that would collide with a directory, is returned unresolved.
 */
export const resolveTargetDeletions = async (
  deps: TargetDeletionDeps,
  context: RepositoryContext,
  conflictedPaths: readonly string[],
): Promise<string[]> => {
  const remaining: string[] = [];
  for (const path of conflictedPaths) {
    if (!(await resolveOne(deps, context, path))) {
      remaining.push(path);
    }
  }

  return remaining;
};
