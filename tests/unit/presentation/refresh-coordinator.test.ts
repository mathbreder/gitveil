import { describe, expect, it } from 'vitest';

import { RefreshCoordinator } from '../../../src/presentation/tree/refresh-coordinator';

const deferred = <T = void>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
};

const flushMicrotasks = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};

describe('RefreshCoordinator', () => {
  it('serializes overlapping requests and coalesces bursts into one trailing run', async () => {
    const gates = [ deferred(), deferred() ];
    const started: number[] = [];
    const finished: number[] = [];

    const coordinator = new RefreshCoordinator(async () => {
      const index = started.length;
      started.push(index);
      await gates[index]?.promise;
      finished.push(index);
    });

    const first = coordinator.request();
    expect(started).toEqual([ 0 ]);

    // Burst of 3 concurrent requests during run 0 should coalesce into a single trailing run (1).
    const second = coordinator.request();
    const third = coordinator.request();
    const fourth = coordinator.request();
    expect(started).toEqual([ 0 ]);

    gates[0]?.resolve();
    await first;
    await flushMicrotasks();

    expect(finished).toEqual([ 0 ]);
    expect(started).toEqual([ 0, 1 ]);

    let idleResolved = false;
    const idle = coordinator.waitForIdle().then(() => {
      idleResolved = true;
    });
    await flushMicrotasks();
    expect(idleResolved).toBe(false);

    gates[1]?.resolve();
    await Promise.all([ second, third, fourth, idle ]);

    expect(started).toEqual([ 0, 1 ]);
    expect(finished).toEqual([ 0, 1 ]);
    expect(idleResolved).toBe(true);

    coordinator.dispose();
  });

  it('isolates task errors without unhandled rejections and allows subsequent retries', async () => {
    let attempt = 0;
    const errors: unknown[] = [];

    const coordinator = new RefreshCoordinator(
      () => {
        attempt += 1;
        if (attempt === 1) {
          return Promise.reject(new Error('transient refresh error'));
        }

        return Promise.resolve();
      },
      (error) => errors.push(error),
    );

    await coordinator.request();
    expect(errors).toHaveLength(1);
    expect(attempt).toBe(1);

    await coordinator.request();
    expect(errors).toHaveLength(1);
    expect(attempt).toBe(2);

    coordinator.dispose();
  });

  it('ignores requests after disposal and resolves pending waiters safely', async () => {
    const gate = deferred();
    let runs = 0;
    const coordinator = new RefreshCoordinator(async () => {
      runs += 1;
      await gate.promise;
    });

    const first = coordinator.request();
    const queued = coordinator.request();
    coordinator.dispose();

    await queued;
    gate.resolve();
    await first;

    await coordinator.request();
    expect(runs).toBe(1);
  });
});
