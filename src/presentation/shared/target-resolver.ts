export type FileLike = {
  readonly fsPath: string;
};

export type ResourceStateLike = {
  readonly resourceUri: FileLike;
};

export const isFileLike = (value: unknown): value is FileLike =>
  typeof value === 'object'
  && value !== null
  && 'fsPath' in value
  && typeof value.fsPath === 'string';

export const isResourceStateLike = (value: unknown): value is ResourceStateLike =>
  typeof value === 'object'
  && value !== null
  && 'resourceUri' in value
  && isFileLike(value.resourceUri);

const collect = (value: unknown, into: string[], depth: number): void => {
  if (depth > 2 || value === undefined || value === null) {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collect(item, into, depth + 1);
    }

    return;
  }
  if (isFileLike(value)) {
    into.push(value.fsPath);

    return;
  }
  if (isResourceStateLike(value)) {
    into.push(value.resourceUri.fsPath);
  }
};

export const resolveFsPaths = (args: readonly unknown[]): string[] => {
  const collected: string[] = [];
  for (const arg of args) {
    collect(arg, collected, 0);
  }

  return [ ...new Set(collected) ];
};
