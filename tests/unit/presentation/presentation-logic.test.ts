import { describe, expect, it } from 'vitest';

import { type InspectedEntry, type RepositorySnapshot } from '../../../src/application/usecases/inspect-repository';
import { type FilterEntry, type FilterMechanism, type FilterStatus } from '../../../src/domain/filter-entry';
import { createDirectoryTarget, createFileTarget, type FilterTarget } from '../../../src/domain/filter-target';
import { type RelativePath } from '../../../src/domain/relative-path';
import { findOwningRepository, relativeInsideRoot } from '../../../src/presentation/shared/repository-matching';
import { resolveFsPaths } from '../../../src/presentation/shared/target-resolver';
import {
  buildHiddenChildren,
  countProblems,
  recoveryActionsFor,
  type RepositoryNode,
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
    ownedPaths: [],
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
    recovery: undefined,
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

  it('lists every entry in the single view, followed by the external lines and flags', () => {
    const children = buildHiddenChildren(node, true);
    const labels = children.map((child) => {
      if (child.kind === 'entry') {
        return child.inspected.entry.id;
      }

      return child.kind === 'external' ? child.label : child.kind;
    });
    expect(labels).toEqual([ ...snapshot.entries.map((item) => item.entry.id), 'local.log', 'x.txt', 'y.txt' ]);
  });

  it('shows a switch warning only under the mechanism that owns the blocked file', () => {
    expect(switchWarningsFor(snapshot, 'assume-unchanged')).toEqual([]);
    expect(switchWarningsFor(snapshot, 'skip-worktree')).toEqual([]);
    expect(switchWarningsFor({ ...snapshot, switchBlockers: [ { branch: 'alvo', paths: [ 'b.txt' as RelativePath ] } ] }, 'skip-worktree')).toEqual([ { branch: 'alvo', paths: [ 'b.txt' ] } ]);
  });

  it('hides external lines when the setting is off, and counts items needing attention', () => {
    const children = buildHiddenChildren(node, false);
    expect(children.every((child) => child.kind === 'entry')).toBe(true);
    expect(countProblems(snapshot)).toBe(2);
  });
});

describe('pending recovery nodes', () => {
  const recovery = (conflictedPaths: string[], backupPaths: string[]) => ({
    transactionId: 'tx-1',
    operation: { kind: 'pull' as const },
    stage: 'needs-recovery' as const,
    affectedPaths: [ ...conflictedPaths, ...backupPaths ],
    conflictedPaths,
    backupPaths,
    backupDirectory: 'C:/r/.git/gitveil/backups/tx-1',
  });

  const repository = (recoveryValue: ReturnType<typeof recovery> | undefined): RepositoryNode => ({
    kind: 'repository',
    context: { root: 'C:/r', commonDir: 'C:/r/.git', gitDir: 'C:/r/.git' },
    snapshot: {
      context: { root: 'C:/r', commonDir: 'C:/r/.git', gitDir: 'C:/r/.git' },
      enabled: true,
      recovery: recoveryValue,
      entries: [ inspected('1', 'a.txt', 'skip-worktree', 'recovery-pending') ],
      externalFlags: [],
      externalExcludeLines: [],
      switchBlockers: [],
    },
  });

  it('places the recovery node before the entries only when a recovery is pending', () => {
    const children = buildHiddenChildren(repository(recovery([ 'a.txt' ], [])), false);

    expect(children[0]).toMatchObject({ kind: 'recovery' });
    expect(children[1]).toMatchObject({ kind: 'entry' });
    expect(buildHiddenChildren(repository(undefined), false).map((node) => node.kind)).toEqual([ 'entry' ]);
  });

  it('offers revert only for conflicts and the backup folder only when backups exist', () => {
    const node = { kind: 'recovery' as const, repository: repository(recovery([ 'a.txt' ], [])), recovery: recovery([ 'a.txt' ], []) };
    const actions = recoveryActionsFor(node).map((item) => item.action);

    expect(actions).toEqual([ 'recover', 'revert' ]);
    const withBackup = recovery([], [ 'build.log' ]);
    const backupActions = recoveryActionsFor({ ...node, recovery: withBackup })
      .map((item) => item.action);
    expect(backupActions).toEqual([ 'recover', 'backup' ]);
  });

  it('counts pending recovery entries as problems', () => {
    expect(countProblems(repository(recovery([ 'a.txt' ], [])).snapshot)).toBe(1);
  });
});

describe('file tree of hidden entries', () => {
  const repositoryWith = (entries: InspectedEntry[]): RepositoryNode => ({
    kind: 'repository',
    context: { root: 'C:/r', commonDir: 'C:/r/.git', gitDir: 'C:/r/.git' },
    snapshot: {
      context: { root: 'C:/r', commonDir: 'C:/r/.git', gitDir: 'C:/r/.git' },
      enabled: true,
      recovery: undefined,
      entries,
      externalFlags: [],
      externalExcludeLines: [],
      switchBlockers: [],
    },
  });

  it('groups nested paths into folders and shows only the file name on the leaf', () => {
    const children = buildHiddenChildren(
      repositoryWith([
        inspected('1', 'src/app/main.ts', 'skip-worktree', 'active'),
        inspected('2', 'src/app/util.ts', 'skip-worktree', 'active'),
        inspected('3', 'README.md', 'skip-worktree', 'active'),
      ]),
      false,
    );

    expect(children.map((node) => node.kind)).toEqual([ 'folder', 'entry' ]);
    const src = children[0];
    expect(src).toMatchObject({ kind: 'folder', name: 'src', path: 'src' });
    const app = src?.kind === 'folder' ? src.children[0] : undefined;
    expect(app).toMatchObject({ kind: 'folder', name: 'app', path: 'src/app' });
    const leaves = app?.kind === 'folder' ? app.children : [];
    expect(leaves.map((node) => (node.kind === 'entry' ? node.label : node.kind))).toEqual([
      'main.ts',
      'util.ts',
    ]);
    expect(children[1]).toMatchObject({ kind: 'entry', label: 'README.md' });
  });

  it('keeps pattern entries at the root, labelled by their pattern', () => {
    const pattern: InspectedEntry = {
      ...inspected('p', 'unused.txt', 'exclude', 'active'),
      entry: {
        id: 'p',
        target: { kind: 'pattern', pattern: '*.log' },
        mechanism: 'exclude',
        suspended: false,
        ownsRestriction: false,
        ownedPaths: [],
      },
    };

    const children = buildHiddenChildren(repositoryWith([ pattern ]), false);

    expect(children).toMatchObject([ { kind: 'entry', label: '*.log' } ]);
  });
});
describe('folders before files in the hidden tree', () => {
  const directoryEntry = (id: string, path: string): InspectedEntry => {
    const base = inspected(id, path, 'exclude', 'active');
    const target = createDirectoryTarget(path);
    if (!target.ok) {
      throw new Error(`fixture directory must be valid: ${path}`);
    }

    return { ...base, entry: { ...base.entry, target: target.value } };
  };

  const repositoryWith = (entries: InspectedEntry[]): RepositoryNode => ({
    kind: 'repository',
    context: { root: 'C:/r', commonDir: 'C:/r/.git', gitDir: 'C:/r/.git' },
    snapshot: {
      context: { root: 'C:/r', commonDir: 'C:/r/.git', gitDir: 'C:/r/.git' },
      enabled: true,
      recovery: undefined,
      entries,
      externalFlags: [],
      externalExcludeLines: [],
      switchBlockers: [],
    },
  });

  it('lists folder buckets and folder entries before file entries, each group sorted by name', () => {
    const children = buildHiddenChildren(
      repositoryWith([
        inspected('1', 'README.md', 'skip-worktree', 'active'),
        directoryEntry('2', 'zeta'),
        inspected('3', 'src/app/main.ts', 'skip-worktree', 'active'),
        directoryEntry('4', 'alpha'),
      ]),
      false,
    );

    const labels = children.map((node) => {
      if (node.kind === 'folder') {
        return node.name;
      }

      return node.kind === 'entry' ? node.label : node.kind;
    });
    expect(labels).toEqual([ 'alpha', 'src', 'zeta', 'README.md' ]);
  });
});
