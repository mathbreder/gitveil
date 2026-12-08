import {
  normalizePathSeparators,
  repositoryIdentityKey,
} from './repository-identity';

export type RepositoryRef = {
  readonly root: string;
};

const isRootPrefix = (normalized: string): boolean =>
  normalized === '/' || /^[A-Za-z]:\/$/.test(normalized);

export const relativeInsideRoot = (
  root: string,
  fsPath: string,
  caseInsensitive: boolean,
): string | undefined => {
  const rootPath = normalizePathSeparators(root);
  const filePath = normalizePathSeparators(fsPath);
  const rootKey = repositoryIdentityKey(rootPath, caseInsensitive);
  const fileKey = repositoryIdentityKey(filePath, caseInsensitive);

  if (isRootPrefix(rootPath)) {
    if (!fileKey.startsWith(rootKey) || fileKey.length <= rootKey.length) {
      return undefined;
    }

    return filePath.slice(rootPath.length);
  }

  if (!fileKey.startsWith(`${rootKey}/`)) {
    return undefined;
  }
  const tail = filePath.slice(rootPath.length + 1);

  return tail.length > 0 ? tail : undefined;
};

export const findOwningRepositories = <T extends RepositoryRef>(
  fsPath: string,
  repositories: readonly T[],
  caseInsensitive: boolean,
): T[] => {
  const matching = repositories
    .filter(
      (repository) => relativeInsideRoot(repository.root, fsPath, caseInsensitive) !== undefined,
    )
    .map((repository) => ({
      repository,
      normalizedLength: normalizePathSeparators(repository.root).length,
    }));

  matching.sort((left, right) => right.normalizedLength - left.normalizedLength);

  return matching.map((item) => item.repository);
};

export const findOwningRepository = <T extends RepositoryRef>(
  fsPath: string,
  repositories: readonly T[],
  caseInsensitive: boolean,
): T | undefined => findOwningRepositories(fsPath, repositories, caseInsensitive)[0];
