export type FileStanding = {
  readonly exists: boolean;
  readonly tracked: boolean;
  readonly staged: boolean;
};

export type DesiredFileMechanism =
  | { readonly kind: 'inactive' }
  | { readonly kind: 'mechanism'; readonly mechanism: 'exclude' | 'skip-worktree' }
  | { readonly kind: 'waiting-for-staging' };

/**
 * Derives the Git mechanism a hidden file needs from its current state.
 * The user's intent (the registered entry) does not change; only the mechanism does.
 */
export const desiredFileMechanism = (standing: FileStanding): DesiredFileMechanism => {
  if (!standing.exists) {
    return { kind: 'inactive' };
  }
  if (standing.staged) {
    return { kind: 'waiting-for-staging' };
  }

  return { kind: 'mechanism', mechanism: standing.tracked ? 'skip-worktree' : 'exclude' };
};
