import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { type FilterEntry } from '../../../src/domain/filter-entry';
import { createDirectoryTarget, createFileTarget } from '../../../src/domain/filter-target';
import { hiddenPathsFor } from '../../../src/presentation/tree/hidden-paths';
import { type RepositoryNode } from '../../../src/presentation/tree/tree-model';

const root = 'C:/r';

const entry = (id: string, target: FilterEntry['target'], suspended = false): FilterEntry => ({
  id,
  target,
  mechanism: 'skip-worktree',
  suspended,
  ownsRestriction: true,
  ownedPaths: [],
});

const nodeWith = (entries: FilterEntry[]): RepositoryNode => ({
  kind: 'repository',
  context: { root, commonDir: `${root}/.git`, gitDir: `${root}/.git` },
  snapshot: {
    context: { root, commonDir: `${root}/.git`, gitDir: `${root}/.git` },
    enabled: true,
    recovery: undefined,
    entries: entries.map((item) => ({
      entry: item,
      status: 'active',
      observed: { exists: true, tracked: true, applied: true },
      managedByExtension: true,
    })),
    externalFlags: [],
    externalExcludeLines: [],
    switchBlockers: [],
  },
});

const file = (path: string): FilterEntry['target'] => {
  const target = createFileTarget(path);
  if (!target.ok) throw new Error(path);

  return target.value;
};

const directory = (path: string): FilterEntry['target'] => {
  const target = createDirectoryTarget(path);
  if (!target.ok) throw new Error(path);

  return target.value;
};

describe('hidden paths published to the menu context', () => {
  it('lists a hidden file, including a suspended one', () => {
    const node = nodeWith([
      entry('1', file('src/app.ts')),
      entry('2', file('docs/a.md'), true),
    ]);

    expect(hiddenPathsFor(node, [])).toEqual([
      join(root, 'src/app.ts'),
      join(root, 'docs/a.md'),
    ]);
  });

  it('lists a hidden folder and only its tracked descendants', () => {
    const node = nodeWith([ entry('1', directory('build')) ]);
    const tracked = [ 'build/out.js', 'build/deep/x.js', 'builder.ts', 'src/app.ts' ];

    expect(hiddenPathsFor(node, tracked)).toEqual([
      join(root, 'build'),
      join(root, 'build/out.js'),
      join(root, 'build/deep/x.js'),
    ]);
  });

  it('ignores pattern entries, which have no single path', () => {
    const node = nodeWith([ entry('1', { kind: 'pattern', pattern: '*.log' }) ]);

    expect(hiddenPathsFor(node, [])).toEqual([]);
  });
});
