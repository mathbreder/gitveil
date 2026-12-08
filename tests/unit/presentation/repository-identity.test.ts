import { describe, expect, it } from 'vitest';

import { type RepositorySnapshot } from '../../../src/application/usecases/inspect-repository';
import { type FilterEntry } from '../../../src/domain/filter-entry';
import { createFileTarget } from '../../../src/domain/filter-target';
import {
  isCaseInsensitivePlatform,
  isPathInsideOrEqual,
  normalizePathSeparators,
  pathBasename,
  repositoryDisplayNames,
  repositoryIdentityKey,
  sameRepositoryRoot,
} from '../../../src/presentation/shared/repository-identity';
import { findOwningRepositories, findOwningRepository } from '../../../src/presentation/shared/repository-matching';
import { toTreeItem, treeItemId } from '../../../src/presentation/tree/tree-items';
import { buildHiddenChildren, type RepositoryNode } from '../../../src/presentation/tree/tree-model';

const fileEntry = (id: string, path: string): FilterEntry => {
  const target = createFileTarget(path);
  if (!target.ok) {
    throw new Error(`Invalid fixture path: ${path}`);
  }

  return {
    id,
    target: target.value,
    mechanism: 'skip-worktree',
    suspended: false,
    ownsRestriction: true,
    ownedPaths: [],
  };
};

const makeRepoNode = (root: string, displayLabel?: string): RepositoryNode => {
  const context = { root, commonDir: `${root}/.git`, gitDir: `${root}/.git` };
  const snapshot: RepositorySnapshot = {
    context,
    enabled: true,
    recovery: {
      transactionId: 'tx-42',
      operation: { kind: 'pull' },
      stage: 'needs-recovery',
      affectedPaths: [ 'src/config.json' ],
      conflictedPaths: [ 'src/config.json' ],
      backupPaths: [],
      backupDirectory: `${root}/.git/gitveil/backups/tx-42`,
    },
    entries: [
      {
        entry: fileEntry('entry-1', 'src/config.json'),
        status: 'active',
        observed: { exists: true, tracked: true, applied: true },
        managedByExtension: true,
      },
    ],
    externalFlags: [ { path: 'src/ext.json', skipWorktree: true, assumeUnchanged: false } ],
    externalExcludeLines: [ '*.tmp' ],
    switchBlockers: [],
  };

  return {
    kind: 'repository',
    context,
    snapshot,
    ...(displayLabel === undefined ? {} : { displayLabel }),
  };
};

describe('OS-aware repository identity and path normalization', () => {
  it('treats only Windows as case-insensitive and preserves Linux/macOS case sensitivity', () => {
    expect(isCaseInsensitivePlatform('win32')).toBe(true);
    expect(isCaseInsensitivePlatform('linux')).toBe(false);
    expect(isCaseInsensitivePlatform('darwin')).toBe(false);
  });

  it('normalizes separators, trailing slashes, drive roots and UNC paths', () => {
    expect(normalizePathSeparators('C:\\work\\repo\\')).toBe('C:/work/repo');
    expect(normalizePathSeparators('C:\\\\work//repo\\\\')).toBe('C:/work/repo');
    expect(normalizePathSeparators('C:\\')).toBe('C:/');
    expect(normalizePathSeparators('C:')).toBe('C:/');
    expect(normalizePathSeparators('/')).toBe('/');
    expect(normalizePathSeparators('\\\\server\\share\\repo\\')).toBe('//server/share/repo');
    expect(pathBasename('C:\\work\\app\\')).toBe('app');
    expect(pathBasename('/')).toBe('/');
  });

  it('deduplicates Windows case/separator variants while keeping Linux/macOS case-distinct roots separate', () => {
    expect(sameRepositoryRoot('C:\\Work\\App\\', 'c:/work/app', true)).toBe(true);
    expect(repositoryIdentityKey('C:\\Work\\App\\', true)).toBe('c:/work/app');

    expect(sameRepositoryRoot('/work/App', '/work/app', false)).toBe(false);
    expect(repositoryIdentityKey('/work/App/', false)).toBe('/work/App');
    expect(repositoryIdentityKey('/work/app/', false)).toBe('/work/app');
  });

  it('checks boundary containment without matching sibling prefixes', () => {
    expect(isPathInsideOrEqual('C:/work/app', 'c:\\work\\app', true)).toBe(true);
    expect(isPathInsideOrEqual('C:/work/app', 'c:\\work\\app\\src\\a.ts', true)).toBe(true);
    expect(isPathInsideOrEqual('C:/work/app', 'C:/work/app-other/a.ts', true)).toBe(false);
    expect(isPathInsideOrEqual('/work/App', '/work/app/a.ts', false)).toBe(false);
  });

  it('returns all owning repositories ordered deepest-first', () => {
    const roots = [ { root: '/ws/parent' }, { root: '/ws/parent/nested' }, { root: '/ws/other' } ];
    expect(findOwningRepositories('/ws/parent/nested/file.ts', roots, false).map((r) => r.root)).toEqual([
      '/ws/parent/nested',
      '/ws/parent',
    ]);
    expect(findOwningRepository('/ws/parent/nested/file.ts', roots, false)?.root).toBe(
      '/ws/parent/nested',
    );
  });
});

describe('duplicate repository disambiguation', () => {
  it('keeps unique basenames short and expands colliding basenames with minimal parent segments', () => {
    const labels = repositoryDisplayNames(
      [ '/ws/team-a/app', '/ws/team-b/app', '/ws/unique-lib' ],
      false,
    );

    expect(labels.get('/ws/team-a/app')).toBe('team-a/app');
    expect(labels.get('/ws/team-b/app')).toBe('team-b/app');
    expect(labels.get('/ws/unique-lib')).toBe('unique-lib');
  });

  it('handles Windows case-insensitive basename collisions and nested same-name repositories', () => {
    const winLabels = repositoryDisplayNames([ 'C:\\TeamA\\App', 'c:\\teamb\\app' ], true);
    expect(winLabels.get('c:/teama/app')).toBe('TeamA/App');
    expect(winLabels.get('c:/teamb/app')).toBe('teamb/app');

    const nestedLabels = repositoryDisplayNames([ '/ws/app', '/ws/app/packages/app' ], false);
    expect(nestedLabels.get('/ws/app')).toBe('ws/app');
    expect(nestedLabels.get('/ws/app/packages/app')).toBe('packages/app');
  });
});

describe('stable TreeView IDs across repositories and refreshes', () => {
  it('assigns distinct deterministic IDs for two repositories with the same basename and identical relative paths', () => {
    const repoA1 = makeRepoNode('/ws/team-a/app', 'team-a/app');
    const repoB1 = makeRepoNode('/ws/team-b/app', 'team-b/app');
    const repoA2 = makeRepoNode('/ws/team-a/app', 'team-a/app');

    expect(toTreeItem(repoA1).label).toBe('team-a/app');
    expect(toTreeItem(repoB1).label).toBe('team-b/app');
    expect(toTreeItem(repoA1).id).not.toBe(toTreeItem(repoB1).id);
    expect(toTreeItem(repoA1).id).toBe(toTreeItem(repoA2).id);

    const childrenA = buildHiddenChildren(repoA1, true);
    const childrenB = buildHiddenChildren(repoB1, true);

    const folderA = childrenA.find((child) => child.kind === 'folder');
    const folderB = childrenB.find((child) => child.kind === 'folder');
    expect(folderA).toBeDefined();
    expect(folderB).toBeDefined();
    if (folderA?.kind === 'folder' && folderB?.kind === 'folder') {
      expect(toTreeItem(folderA).id).not.toBe(toTreeItem(folderB).id);
      const idsA = folderA.children.map((node) => toTreeItem(node).id);
      const idsB = folderB.children.map((node) => toTreeItem(node).id);
      expect(idsA.every((id) => typeof id === 'string' && id.length > 0)).toBe(true);
      expect(idsA.some((id) => idsB.includes(id))).toBe(false);
    }

    const recoveryA = childrenA.find((child) => child.kind === 'recovery');
    const recoveryB = childrenB.find((child) => child.kind === 'recovery');
    expect(recoveryA).toBeDefined();
    expect(recoveryB).toBeDefined();
    if (recoveryA !== undefined && recoveryB !== undefined) {
      expect(treeItemId(recoveryA, false)).not.toBe(treeItemId(recoveryB, false));
    }
  });
});
