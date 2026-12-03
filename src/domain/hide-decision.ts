export type StatusPair = {
  readonly index: string;
  readonly worktree: string;
};

export const isUnmergedStatus = ({ index, worktree }: StatusPair): boolean =>
  index === 'U'
  || worktree === 'U'
  || (index === 'A' && worktree === 'A')
  || (index === 'D' && worktree === 'D');

export const isStagedStatus = (status: StatusPair): boolean =>
  !isUnmergedStatus(status)
  && status.index !== ' '
  && status.index !== '?'
  && status.index !== '!';

export type FileHideFacts = {
  readonly tracked: boolean;
  readonly ignored: boolean;
  readonly conflicted: boolean;
  readonly stagedPaths: readonly string[];
};

export type DirectoryHideFacts = {
  readonly conflictedPaths: readonly string[];
  readonly stagedPaths: readonly string[];
};

export type HideDecision =
  | { readonly kind: 'apply'; readonly mechanism: 'exclude' | 'skip-worktree' }
  | { readonly kind: 'confirm-unstage'; readonly paths: readonly string[] }
  | { readonly kind: 'refuse'; readonly reason: 'conflict' | 'ignored'; readonly paths: readonly string[] };

export const decideHide = (facts: FileHideFacts): HideDecision => {
  if (facts.conflicted) {
    return { kind: 'refuse', reason: 'conflict', paths: [] };
  }
  if (facts.stagedPaths.length > 0) {
    return { kind: 'confirm-unstage', paths: facts.stagedPaths };
  }
  if (!facts.tracked) {
    return facts.ignored
      ? { kind: 'refuse', reason: 'ignored', paths: [] }
      : { kind: 'apply', mechanism: 'exclude' };
  }

  return { kind: 'apply', mechanism: 'skip-worktree' };
};

export const decideDirectoryHide = (facts: DirectoryHideFacts): HideDecision => {
  if (facts.conflictedPaths.length > 0) {
    return { kind: 'refuse', reason: 'conflict', paths: facts.conflictedPaths };
  }
  if (facts.stagedPaths.length > 0) {
    return { kind: 'confirm-unstage', paths: facts.stagedPaths };
  }

  return { kind: 'apply', mechanism: 'exclude' };
};
