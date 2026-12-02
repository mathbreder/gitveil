export type RepositoryRef = {
  readonly root: string;
};

const toSlashes = (path: string): string => path.replace(/\\/g, '/').replace(/\/+$/, '');

export const relativeInsideRoot = (
  root: string,
  fsPath: string,
  caseInsensitive: boolean,
): string | undefined => {
  const rootPath = toSlashes(root);
  const filePath = toSlashes(fsPath);
  const rootKey = caseInsensitive ? rootPath.toLowerCase() : rootPath;
  const fileKey = caseInsensitive ? filePath.toLowerCase() : filePath;
  if (!fileKey.startsWith(`${rootKey}/`)) {
    return undefined;
  }
  const tail = filePath.slice(rootPath.length + 1);

  return tail.length > 0 ? tail : undefined;
};

export const findOwningRepository = <T extends RepositoryRef>(
  fsPath: string,
  repositories: readonly T[],
  caseInsensitive: boolean,
): T | undefined => {
  let best: T | undefined;
  for (const repository of repositories) {
    if (relativeInsideRoot(repository.root, fsPath, caseInsensitive) === undefined) {
      continue;
    }
    if (best === undefined || repository.root.length > best.root.length) {
      best = repository;
    }
  }

  return best;
};
