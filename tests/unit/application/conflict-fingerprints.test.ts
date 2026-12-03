import { describe, expect, it } from 'vitest';

import { hasConflictMarkers } from '../../../src/application/services/conflict-fingerprints';
import { parseTransaction } from '../../../src/infrastructure/storage/journal-file';

describe('hasConflictMarkers', () => {
  it('detects git conflict markers at the start of a line', () => {
    expect(hasConflictMarkers('a\n<<<<<<< HEAD\nb\n=======\nc\n>>>>>>> stash\n')).toBe(true);
  });

  it('ignores text that only mentions markers inside a line', () => {
    expect(hasConflictMarkers('use <<<<<<< only in docs\n')).toBe(false);
    expect(hasConflictMarkers('plain\ntext\n')).toBe(false);
  });
});

describe('journal conflict fingerprints', () => {
  const journal = (fingerprints: unknown): unknown => ({
    id: 'tx-1',
    operation: { kind: 'pull' },
    stage: 'needs-recovery',
    startedAt: '2026-01-01T00:00:00.000Z',
    releasedFlags: [],
    conflictedPaths: [ 'a.txt' ],
    backupPaths: [],
    conflictFingerprints: fingerprints,
  });

  it('round-trips the fingerprints written by a conflict', () => {
    const parsed = parseTransaction(journal({ 'a.txt': 'abc123' }), 'journal.json');

    expect(parsed.conflictFingerprints).toEqual({ 'a.txt': 'abc123' });
  });

  it('rejects a fingerprint map whose values are not strings', () => {
    expect(() => parseTransaction(journal({ 'a.txt': 7 }), 'journal.json')).toThrow(
      /conflictFingerprints/,
    );
  });
});
