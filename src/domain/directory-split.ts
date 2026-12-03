export type DirectoryChild = {
  readonly name: string;
  readonly isDirectory: boolean;
};

export type SplitTarget = {
  readonly path: string;
  readonly isDirectory: boolean;
};

export const chainBetween = (directory: string, revealed: string): string[] => {
  const segments = revealed.slice(directory.length + 1).split('/');
  const chain = [ directory ];
  let current = directory;
  for (const segment of segments.slice(0, -1)) {
    current = `${current}/${segment}`;
    chain.push(current);
  }

  return chain;
};

export const splitDirectory = (
  directory: string,
  revealed: string,
  listings: ReadonlyMap<string, readonly DirectoryChild[]>,
): SplitTarget[] => {
  const chain = chainBetween(directory, revealed);
  const targets: SplitTarget[] = [];
  chain.forEach((level, index) => {
    const next = chain[index + 1] ?? revealed;
    for (const child of listings.get(level) ?? []) {
      const path = `${level}/${child.name}`;
      if (path !== next && child.name !== '.git') {
        targets.push({ path, isDirectory: child.isDirectory });
      }
    }
  });

  return targets;
};
