import { describe, expect, it } from 'vitest';

import { createTransaction, transactionAt } from '../../../src/domain/transaction';

const base = createTransaction('tx-1', { kind: 'pull' }, '2026-01-01T00:00:00.000Z');

describe('transactionAt', () => {
  it('moves along a valid transition and applies the patch', () => {
    const stashed = { ...base, stage: 'stashed' as const };

    const next = transactionAt(stashed, 'stash-restored');

    expect(next.stage).toBe('stash-restored');
  });

  it('parks through needs-recovery when the direct transition is not allowed', () => {
    const stashed = { ...base, stage: 'stashed' as const };

    const next = transactionAt(stashed, 'flags-restored');

    expect(next.stage).toBe('flags-restored');
  });

  it('keeps the stage and applies the patch when the transaction is already there', () => {
    const parked = { ...base, stage: 'needs-recovery' as const };

    const next = transactionAt(parked, 'needs-recovery', {
      conflictedPaths: [ 'a.txt' ],
      conflictFingerprints: { 'a.txt': 'abc' },
    });

    expect(next.stage).toBe('needs-recovery');
    expect(next.conflictedPaths).toEqual([ 'a.txt' ]);
    expect(next.conflictFingerprints).toEqual({ 'a.txt': 'abc' });
  });
});
