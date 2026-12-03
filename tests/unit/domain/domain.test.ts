import { describe, expect, it } from 'vitest';

import {
  EXCLUDE_BLOCK_END,
  EXCLUDE_BLOCK_START,
  readExternalLines,
  readManagedLines,
  renderExcludeFile,
} from '../../../src/domain/exclude-block';
import { deriveFilterStatus, type FilterEntry } from '../../../src/domain/filter-entry';
import {
  createDirectoryTarget,
  createFileTarget,
  createPatternTarget,
  toExcludeLine,
} from '../../../src/domain/filter-target';
import { parseRelativePath } from '../../../src/domain/relative-path';
import {
  addEntry,
  changeMechanism,
  createRepositoryFilters,
  removeEntry,
  setGroupSuspended,
  updateEntry,
} from '../../../src/domain/repository-filters';
import { type Result } from '../../../src/domain/result';
import {
  advanceTransaction,
  createTransaction,
  recoveryActions,
  stashMarkerFor,
} from '../../../src/domain/transaction';

const expectOk = <T, E>(result: Result<T, E>): T => {
  if (!result.ok) {
    throw new Error(`expected ok, got ${JSON.stringify(result.error)}`);
  }

  return result.value;
};

describe('relative paths', () => {
  it('normalizes separators and keeps spaces and accents', () => {
    expect(expectOk(parseRelativePath('src\\pasta com espaço\\arquivo ção.ts'))).toBe(
      'src/pasta com espaço/arquivo ção.ts',
    );
  });

  it.each([
    [ '', 'empty' ],
    [ '/etc/passwd', 'absolute' ],
    [ 'C:/x', 'drive' ],
    [ '../secret', 'traversal' ],
    [ 'a//b', 'empty segment' ],
    [ '.git/config', 'reserved' ],
    [ 'a\nb', 'control characters' ],
  ])('rejects %s (%s)', (input) => {
    expect(parseRelativePath(input).ok).toBe(false);
  });
});

describe('exclude targets', () => {
  it('anchors and escapes literal file names', () => {
    const target = expectOk(createFileTarget('dir/[draft]*?.txt'));
    expect(toExcludeLine(target)).toBe('/dir/\\[draft\\]\\*\\?.txt');
  });

  it('marks directories with a trailing slash', () => {
    expect(toExcludeLine(expectOk(createDirectoryTarget('build/out')))).toBe('/build/out/');
  });

  it('escapes a leading hash in patterns and rejects empty or multiline patterns', () => {
    expect(toExcludeLine(expectOk(createPatternTarget('#notes')))).toBe('\\#notes');
    expect(createPatternTarget('   ').ok).toBe(false);
    expect(createPatternTarget('a\nb').ok).toBe(false);
  });
});

describe('info/exclude block', () => {
  const external = '# comment from the user\nlocal-secret.txt\n';

  it('appends a managed block and keeps external lines untouched', () => {
    const rendered = renderExcludeFile(external, [ '/a.log' ]);
    expect(rendered).toBe(`${external}${EXCLUDE_BLOCK_START}\n/a.log\n${EXCLUDE_BLOCK_END}\n`);
    expect(readExternalLines(rendered)).toEqual([ 'local-secret.txt' ]);
    expect(readManagedLines(rendered)).toEqual([ '/a.log' ]);
  });

  it('is idempotent and replaces the previous block', () => {
    const first = renderExcludeFile(external, [ '/a.log' ]);
    const second = renderExcludeFile(first, [ '/b.log' ]);
    expect(renderExcludeFile(second, [ '/b.log' ])).toBe(second);
    expect(readManagedLines(second)).toEqual([ '/b.log' ]);
  });

  it('removes the block when there are no managed lines and keeps CRLF files consistent', () => {
    const crlf = 'keep-me\r\n';
    const withBlock = renderExcludeFile(crlf, [ '/x' ]);
    expect(withBlock.includes('\r\n')).toBe(true);
    expect(renderExcludeFile(withBlock, [])).toBe('keep-me\r\n');
  });
});

describe('filter status derivation', () => {
  const entry: FilterEntry = {
    id: '1',
    target: expectOk(createFileTarget('a.txt')),
    mechanism: 'skip-worktree',
    suspended: false,
    ownsRestriction: true,
    ownedPaths: [],
  };
  const present = { exists: true, tracked: true, applied: true };

  it('reports active when enabled and applied', () => {
    expect(deriveFilterStatus(entry, true, present)).toBe('active');
  });

  it('reports suspended when disabled and not applied', () => {
    expect(deriveFilterStatus(entry, false, { ...present, applied: false })).toBe('suspended');
  });

  it('reports divergence when the real state differs from the configuration', () => {
    expect(deriveFilterStatus(entry, true, { ...present, applied: false })).toBe('divergent');
    expect(deriveFilterStatus(entry, false, present)).toBe('divergent');
  });

  it('reports missing, untracked and failed states in priority order', () => {
    expect(deriveFilterStatus(entry, true, { ...present, exists: false })).toBe('missing');
    expect(deriveFilterStatus(entry, true, { ...present, tracked: false })).toBe('untracked');
    expect(deriveFilterStatus(entry, true, { ...present, failure: 'boom' })).toBe('failed');
  });
});

describe('repository filters aggregate', () => {
  const base = createRepositoryFilters('/repo', true);

  it('rejects duplicates and skip/assume on directories', () => {
    const file = expectOk(createFileTarget('a.txt'));
    const added = expectOk(addEntry(base, { id: '1', target: file, mechanism: 'exclude' }));
    expect(addEntry(added, { id: '2', target: file, mechanism: 'exclude' }).ok).toBe(false);
    const dir = expectOk(createDirectoryTarget('src'));
    expect(addEntry(base, { id: '3', target: dir, mechanism: 'assume-unchanged' }).ok).toBe(false);
  });

  it('changes mechanisms, suspends groups and removes entries immutably', () => {
    const file = expectOk(createFileTarget('a.txt'));
    const added = expectOk(addEntry(base, { id: '1', target: file, mechanism: 'exclude' }));
    const changed = expectOk(changeMechanism(added, '1', 'skip-worktree'));
    expect(changed.entries[0]?.mechanism).toBe('skip-worktree');
    expect(added.entries[0]?.mechanism).toBe('exclude');
    expect(setGroupSuspended(changed, 'skip-worktree', true).entries[0]?.suspended).toBe(true);
    expect(removeEntry(changed, '1').ok).toBe(true);
    expect(removeEntry(base, 'missing').ok).toBe(false);
    expect(updateEntry(added, '1', { lastError: 'x' }).ok).toBe(true);
  });
});

describe('protected operation transaction', () => {
  const operation = { kind: 'pull' } as const;

  it('follows the allowed stash path', () => {
    let transaction = createTransaction('tx-1', operation, '2026-01-01T00:00:00.000Z');
    for (const stage of [ 'flags-released', 'stashed', 'operation-running', 'operation-done' ] as const) {
      transaction = expectOk(advanceTransaction(transaction, stage));
    }
    expect(transaction.stage).toBe('operation-done');
    expect(advanceTransaction(transaction, 'stash-restored').ok).toBe(true);
  });

  it('refuses invalid transitions', () => {
    const transaction = createTransaction('tx-2', operation, '2026-01-01T00:00:00.000Z');
    expect(advanceTransaction(transaction, 'completed').ok).toBe(false);
    expect(advanceTransaction(transaction, 'stashed').ok).toBe(false);
  });

  it('lists recovery actions only for pending work', () => {
    const base = createTransaction('tx-3', operation, '2026-01-01T00:00:00.000Z');
    const withFlags = {
      ...base,
      stage: 'stashed' as const,
      releasedFlags: [ { path: expectOk(parseRelativePath('a.txt')), mechanism: 'skip-worktree' as const } ],
      stashCommit: 'abc',
    };
    expect(recoveryActions(withFlags)).toEqual([ 'restore-flags', 'reapply-stash', 'discard-journal' ]);
    expect(recoveryActions({ ...withFlags, stage: 'completed' })).toEqual([]);
    expect(stashMarkerFor('tx-3')).toBe('gitveil:tx-3');
  });
});
