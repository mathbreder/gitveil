import { parseRelativePath } from '../../domain/relative-path';
import { type GitInspectionPort } from '../ports/git';
import { type RepositoryContext } from '../types';

const ancestorsOf = (path: string): string[] => {
  const parts = path.split('/');

  return parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join('/'));
};

export const findStashCollisions = async (
  inspection: GitInspectionPort,
  context: RepositoryContext,
  stashCommit: string,
): Promise<string[]> => {
  const changed = await inspection.listChangedPaths(context.root, `${stashCommit}^1`, stashCommit);
  const collisions: string[] = [];
  for (const path of changed) {
    const parsed = parseRelativePath(path);
    if (!parsed.ok) {
      collisions.push(path);
      continue;
    }
    const insidePath = await inspection.listIndexPathsUnder(context.root, parsed.value);
    if (insidePath.some((indexed) => indexed !== path)) {
      collisions.push(path);
      continue;
    }
    for (const ancestor of ancestorsOf(path)) {
      const parentParsed = parseRelativePath(ancestor);
      if (!parentParsed.ok) {
        continue;
      }
      const atAncestor = await inspection.listIndexPathsUnder(context.root, parentParsed.value);
      if (atAncestor.includes(ancestor)) {
        collisions.push(path);
        break;
      }
    }
  }

  return collisions;
};
