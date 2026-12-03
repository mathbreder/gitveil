export type FlagState = {
  readonly tracked: boolean;
  readonly skipWorktree: boolean;
  readonly assumeUnchanged: boolean;
};

export const candidatePaths = (
  visible: readonly string[],
  flags: ReadonlyMap<string, FlagState>,
): string[] =>
  visible.filter((path) => {
    const state = flags.get(path);
    if (!state?.tracked) {
      return true;
    }

    return !state.skipWorktree && !state.assumeUnchanged;
  });

export const withAncestorDirectories = (paths: readonly string[]): string[] => {
  const result = new Set<string>();
  for (const path of paths) {
    const segments = path.split('/');
    for (let index = 1; index <= segments.length; index += 1) {
      result.add(segments.slice(0, index).join('/'));
    }
  }

  return [ ...result ];
};
