import { join } from 'node:path';

import { isInsideDirectory } from '../../domain/filter-target';

import { type RepositoryNode } from './tree-model';

export const hiddenPathsFor = (
  node: RepositoryNode,
  trackedPaths: readonly string[],
): string[] => {
  const absolute = new Set<string>();
  for (const { entry } of node.snapshot.entries) {
    if (entry.target.kind === 'pattern') {
      continue;
    }
    const relative = entry.target.path;
    absolute.add(join(node.context.root, relative));
    if (entry.target.kind === 'directory') {
      for (const tracked of trackedPaths) {
        if (isInsideDirectory(relative, tracked)) {
          absolute.add(join(node.context.root, tracked));
        }
      }
    }
  }

  return [ ...absolute ];
};
