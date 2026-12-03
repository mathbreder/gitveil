import { describe, expect, it } from 'vitest';

import { HeadTracker } from '../../../src/presentation/shared/head-tracker';

describe('HeadTracker', () => {
  it('reports a checkout as successful when HEAD moved to another branch', () => {
    const tracker = new HeadTracker('main');
    expect(tracker.finishCheckout('alvo')).toBe(true);
  });

  it('reports a checkout as failed when HEAD stayed on the same branch', () => {
    const tracker = new HeadTracker('main');
    expect(tracker.finishCheckout('main')).toBe(false);
  });

  it('sees the new HEAD even when the state change arrived before the checkout event', () => {
    const tracker = new HeadTracker('main');
    tracker.recordHead('alvo');
    expect(tracker.finishCheckout('alvo')).toBe(true);
  });

  it('compares each checkout against the HEAD left by the previous one', () => {
    const tracker = new HeadTracker('main');
    expect(tracker.finishCheckout('alvo')).toBe(true);
    expect(tracker.finishCheckout('alvo')).toBe(false);
    expect(tracker.finishCheckout('main')).toBe(true);
  });

  it('treats a detached HEAD as a branch change', () => {
    const tracker = new HeadTracker('main');
    expect(tracker.finishCheckout(undefined)).toBe(true);
  });
});
