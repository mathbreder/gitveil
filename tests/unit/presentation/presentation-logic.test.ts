import { describe, expect, it } from 'vitest';

import { type InspectedEntry, type RepositorySnapshot } from '../../../src/application/usecases/inspect-repository';
import { type FilterEntry, type FilterMechanism, type FilterStatus } from '../../../src/domain/filter-entry';
import { createFileTarget, type FilterTarget } from '../../../src/domain/filter-target';
import { type RelativePath } from '../../../src/domain/relative-path';
import { findOwningRepository, relativeInsideRoot } from '../../../src/presentation/shared/repository-matching';
import { resolveFsPaths } from '../../../src/presentation/shared/target-resolver';
import {
  buildMechanismChildren,
  countProblems,
  type RepositoryNode,
  switchBlockerKeys,
  switchWarningsFor,
} from '../../../src/presentation/tree/tree-model';

const fileTarget = (path: string): FilterTarget => {
  const created = createFileTarget(path);
  if (!created.ok) {
    throw new Error(`fixture path must be valid: ${path}`);
  }

  return created.value;
};

const inspected = (
  id: string,
  path: string,
  mechanism: FilterMechanism,
  status: FilterStatus,
): InspectedEntry => {
  const entry: FilterEntry = {
    id,
    target: fileTarget(path),
    mechanism,
    suspended: false,
    ownsRestriction: mechanism !== 'exclude',
  };

  return {
    entry,
    status,
    observed: { exists: true, tracked: true, applied: status === 'active' },
    managedByExtension: true,
  };
};

describe('target resolution from menu arguments', () => {
  it('extracts uris and SCM resource states, removing duplicates', () => {
    const uri = { fsPath: 'C:\\repo\\a b.txt' };
    const other = { fsPath: 'C:\\repo\\c.txt' };
    const scmState = { resourceUri: other };
    expect(resolveFsPaths([ uri, [ uri, scmState ], undefined, 42, { nothing: true } ])).toEqual([
      'C:\\repo\\a b.txt',
      'C:\\repo\\c.txt',
    ]);
  });

  it('accepts the explorer multi-select array passed as the second argument', () => {
    const selected = [ { fsPath: '/r/x' }, { fsPath: '/r/y' } ];
    expect(resolveFsPaths([ selected[0], selected ])).toEqual([ '/r/x', '/r/y' ]);
  });
});

describe('repository ownership of a path', () => {
  const repositories = [ { root: 'C:/work/app' }, { root: 'C:/work/app/vendor/lib' } ];

  it('picks the most specific repository for nested roots', () => {
    expect(findOwningRepository('C:\\work\\app\\vendor\\lib\\x.ts', repositories, true)?.root).toBe(
      'C:/work/app/vendor/lib',
    );
    expect(findOwningRepository('C:\\work\\app\\src\\x.ts', repositories, true)?.root).toBe('C:/work/app');
  });

  it('compares case-insensitively when requested and rejects siblings that share a prefix', () => {
    expect(relativeInsideRoot('C:/work/app', 'c:\\WORK\\APP\\Src\\Main.ts', true)).toBe('Src/Main.ts');
    expect(relativeInsideRoot('C:/work/app', 'C:/work/app-old/file.ts', false)).toBeUndefined();
    expect(relativeInsideRoot('C:/work/app', 'C:/work/app', false)).toBeUndefined();
  });
});

describe('tree model grouping', () => {
  const snapshot: RepositorySnapshot = {
    context: { root: 'C:/r', commonDir: 'C:/r/.git', gitDir: 'C:/r/.git' },
    enabled: true,
    entries: [
      inspected('1', 'a.txt', 'exclude', 'active'),
      inspected('2', 'b.txt', 'skip-worktree', 'divergent'),
      inspected('3', 'c.txt', 'assume-unchanged', 'failed'),
    ],
    externalFlags: [
      { path: 'x.txt', skipWorktree: true, assumeUnchanged: false },
      { path: 'y.txt', skipWorktree: false, assumeUnchanged: true },
    ],
    externalExcludeLines: [ 'local.log' ],
    switchBlockers: [ { branch: 'alvo', paths: [ 'y.txt' as RelativePath ] } ],
  };
  const node: RepositoryNode = { kind: 'repository', context: snapshot.context, snapshot };

  it('lists only the entries and external flags of the requested mechanism', () => {
    const children = buildMechanismChildren(node, 'skip-worktree', true);
    const labels = children.map((child) => {
      if (child.kind === 'entry') {
        return child.inspected.entry.id;
      }

      return child.kind === 'external' ? child.label : child.kind;
    });
    expect(labels).toEqual([ '2', 'x.txt' ]);
  });

  it('shows a switch warning only under the mechanism that owns the blocked file', () => {
    expect(switchWarningsFor(snapshot, 'assume-unchanged')).toEqual([]);
    expect(switchWarningsFor(snapshot, 'skip-worktree')).toEqual([]);
    expect(switchWarningsFor({ ...snapshot, switchBlockers: [ { branch: 'alvo', paths: [ 'b.txt' as RelativePath ] } ] }, 'skip-worktree')).toEqual([ { branch: 'alvo', paths: [ 'b.txt' ] } ]);
  });

  it('identifies each blocked branch and path set so a blocker is announced once', () => {
    const keys = switchBlockerKeys(snapshot);
    expect(keys).toEqual([ JSON.stringify([ snapshot.context.root, 'alvo', [ 'y.txt' ] ]) ]);
    expect(switchBlockerKeys({ ...snapshot, switchBlockers: [] })).toEqual([]);
  });

  it('hides external lines when the setting is off, and counts items needing attention', () => {
    const children = buildMechanismChildren(node, 'assume-unchanged', false);
    expect(children.every((child) => child.kind === 'entry')).toBe(true);
    expect(countProblems(snapshot)).toBe(2);
  });
});
