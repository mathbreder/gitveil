import { describe, expect, it } from 'vitest';

import { parseRelativePath } from '../../../src/domain/relative-path';
import { type Transaction } from '../../../src/domain/transaction';
import { chunk, literalPathspec } from '../../../src/infrastructure/git/git-inspection';
import { updateIndexFlagArgument } from '../../../src/infrastructure/git/git-mutation';
import {
  parseLsFilesStage,
  parseLsFilesVerbose,
  parseStashList,
  parseStatusPorcelain,
  parseWorktreeRoots,
} from '../../../src/infrastructure/git/git-parsers';
import { classifyGitFailure } from '../../../src/infrastructure/git/git-runner';
import { parseTransaction, serializeTransaction } from '../../../src/infrastructure/storage/journal-file';
import { CorruptStateError } from '../../../src/infrastructure/storage/json-files';
import { parseRegistryDocument, serializeRegistryDocument } from '../../../src/infrastructure/storage/registry-file';

const nul = (...tokens: string[]): string => tokens.map((token) => `${token}\0`).join('');

describe('ls-files -v flag decoding', () => {
  it('decodes H, S, h and s tags exactly as Git encodes them', () => {
    const flags = parseLsFilesVerbose(
      nul('H plain.txt', 'S skip.txt', 'h assume.txt', 's both.txt'),
    );
    expect(flags.get('plain.txt')).toEqual({ tracked: true, skipWorktree: false, assumeUnchanged: false });
    expect(flags.get('skip.txt')).toEqual({ tracked: true, skipWorktree: true, assumeUnchanged: false });
    expect(flags.get('assume.txt')).toEqual({ tracked: true, skipWorktree: false, assumeUnchanged: true });
    expect(flags.get('both.txt')).toEqual({ tracked: true, skipWorktree: true, assumeUnchanged: true });
  });

  it('keeps paths with spaces, accents and special characters intact', () => {
    const flags = parseLsFilesVerbose(nul('H pasta com espaço/ação [1].md'));
    expect(flags.has('pasta com espaço/ação [1].md')).toBe(true);
  });
});

describe('index stage and status parsing', () => {
  it('reads blob ids from ls-files -s output', () => {
    const blobs = parseLsFilesStage(nul('100644 abc123 0\tsrc/a b.ts'));
    expect(blobs.get('src/a b.ts')).toBe('abc123');
  });

  it('parses porcelain entries and skips the origin token of renames', () => {
    const entries = parseStatusPorcelain(nul('R  novo.txt', 'antigo.txt', ' M editado.txt', '?? nova.txt', '!! lixo/'));
    expect(entries.map((entry) => entry.path)).toEqual([ 'novo.txt', 'editado.txt', 'nova.txt', 'lixo/' ]);
    expect(entries[0]?.index).toBe('R');
    expect(entries[1]).toEqual({ path: 'editado.txt', index: ' ', worktree: 'M' });
    expect(entries[2]).toEqual({ path: 'nova.txt', index: '?', worktree: '?' });
    expect(entries[3]).toEqual({ path: 'lixo/', index: '!', worktree: '!' });
  });

  it('parses stash entries with their commit and subject', () => {
    const stashes = parseStashList('abc\tWIP on main: gitveil:tx-1\ndef\tOn main: other\n');
    expect(stashes[0]).toEqual({ commit: 'abc', subject: 'WIP on main: gitveil:tx-1' });
    expect(stashes).toHaveLength(2);
  });

  it('parses worktree roots from porcelain output', () => {
    expect(parseWorktreeRoots('worktree C:/repo\nHEAD 1\n\nworktree C:/repo-wt\n')).toEqual([
      'C:/repo',
      'C:/repo-wt',
    ]);
  });
});

describe('command construction', () => {
  it('maps flags to update-index arguments', () => {
    expect(updateIndexFlagArgument('skip-worktree', true)).toBe('--skip-worktree');
    expect(updateIndexFlagArgument('skip-worktree', false)).toBe('--no-skip-worktree');
    expect(updateIndexFlagArgument('assume-unchanged', true)).toBe('--assume-unchanged');
    expect(updateIndexFlagArgument('assume-unchanged', false)).toBe('--no-assume-unchanged');
  });

  it('prefixes pathspecs with literal magic and chunks long lists', () => {
    expect(literalPathspec('a*b.txt')).toBe(':(literal)a*b.txt');
    expect(chunk([ 1, 2, 3, 4, 5 ], 2)).toEqual([ [ 1, 2 ], [ 3, 4 ], [ 5 ] ]);
  });

  it('classifies permission and repository errors from stderr', () => {
    expect(classifyGitFailure('error: Permission denied')).toBe('permission-denied');
    expect(classifyGitFailure('fatal: not a git repository')).toBe('not-a-repository');
    expect(classifyGitFailure('something else')).toBe('git-failed');
  });
});

describe('persisted state validation', () => {
  const registry = {
    version: 1,
    repositories: {
      'C:/repo': {
        root: 'C:/repo',
        enabled: true,
        entries: [
          {
            id: 'e1',
            kind: 'file',
            value: 'a b.txt',
            mechanism: 'skip-worktree',
            suspended: false,
            ownsRestriction: true,
          },
        ],
      },
    },
  };

  it('round-trips a valid registry document', () => {
    const parsed = parseRegistryDocument(registry, 'registry.json');
    expect(parsed.repositories['C:/repo']?.entries[0]?.target).toEqual({
      kind: 'file',
      path: 'a b.txt',
    });
    expect(serializeRegistryDocument(parsed)).toMatchObject({ version: 1 });
  });

  it('refuses corrupt registries instead of silently discarding them', () => {
    expect(() => parseRegistryDocument({ version: 2, repositories: {} }, 'registry.json')).toThrow(CorruptStateError);
    const invalidPath = {
      version: 1,
      repositories: {
        'C:/repo': {
          root: 'C:/repo',
          enabled: true,
          entries: [ { ...registry.repositories['C:/repo']?.entries[0], value: '../escape' } ],
        },
      },
    };
    expect(() => parseRegistryDocument(invalidPath, 'registry.json')).toThrow(CorruptStateError);
  });

  it('round-trips a transaction journal and rejects malformed ones', () => {
    const path = parseRelativePath('a.txt');
    if (!path.ok) {
      throw new Error('fixture path must be valid');
    }
    const transaction: Transaction = {
      id: 'tx-9',
      operation: { kind: 'checkout', ref: 'feature/x' },
      stage: 'stashed',
      startedAt: '2026-01-01T00:00:00.000Z',
      releasedFlags: [ { path: path.value, mechanism: 'skip-worktree' } ],
      backupPaths: [],
      conflictedPaths: [],
      stashCommit: 'abc',
    };
    const reparsed = parseTransaction(serializeTransaction(transaction), 'journal.json');
    expect(reparsed.stage).toBe('stashed');
    expect(reparsed.stashCommit).toBe('abc');
    expect(reparsed.releasedFlags).toEqual(transaction.releasedFlags);
    expect(() => parseTransaction({ ...serializeTransaction(transaction), stage: 'bogus' }, 'journal.json')).toThrow(
      CorruptStateError,
    );
  });
});
