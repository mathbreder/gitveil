import { describe, expect, it } from 'vitest';

import {
  createNativeGitRefresher,
  type NativeGitRepositoryLike,
} from '../../../src/presentation/shared/native-git-refresh';

describe('native Git repository refresh adapter', () => {
  it('refreshes only the affected repositories without invoking global fallback or touching healthy siblings', async () => {
    const calls: string[] = [];
    let fallbackCalls = 0;

    const repos: NativeGitRepositoryLike[] = [
      {
        rootUri: { fsPath: '/ws/repo-a' },
        status: () => {
          calls.push('/ws/repo-a');

          return Promise.resolve();
        },
      },
      {
        rootUri: { fsPath: '/ws/repo-b' },
        status: () => {
          calls.push('/ws/repo-b');

          return Promise.resolve();
        },
      },
      {
        rootUri: { fsPath: '/ws/repo-c' },
        status: () => {
          calls.push('/ws/repo-c');

          return Promise.resolve();
        },
      },
    ];

    const refresher = createNativeGitRefresher({
      getRepositories: () => repos,
      executeFallback: () => {
        fallbackCalls += 1;

        return Promise.resolve();
      },
      log: () => undefined,
      caseInsensitive: false,
    });

    const result = await refresher.refreshRepositories([
      '/ws/repo-a',
      '/ws/repo-b',
      '/ws/repo-a/',
    ]);

    expect(calls).toEqual([ '/ws/repo-a', '/ws/repo-b' ]);
    expect(fallbackCalls).toBe(0);
    expect(result.refreshedRoots).toEqual([ '/ws/repo-a', '/ws/repo-b' ]);
    expect(result.failedRoots).toEqual([]);
    expect(result.usedFallback).toBe(false);
  });

  it('isolates per-repository status errors so healthy affected roots still refresh', async () => {
    const logs: string[] = [];
    const calls: string[] = [];

    const repos: NativeGitRepositoryLike[] = [
      {
        rootUri: { fsPath: '/ws/bad' },
        status: () => Promise.reject(new Error('status failed')),
      },
      {
        rootUri: { fsPath: '/ws/good' },
        status: () => {
          calls.push('/ws/good');

          return Promise.resolve();
        },
      },
    ];

    const refresher = createNativeGitRefresher({
      getRepositories: () => repos,
      executeFallback: () => Promise.resolve(),
      log: (msg) => logs.push(msg),
      caseInsensitive: false,
    });

    const result = await refresher.refreshRepositories([ '/ws/bad', '/ws/good' ]);

    expect(calls).toEqual([ '/ws/good' ]);
    expect(result.refreshedRoots).toEqual([ '/ws/good' ]);
    expect(result.failedRoots.map((f) => f.root)).toEqual([ '/ws/bad' ]);
    expect(result.usedFallback).toBe(false);
    expect(logs.some((line) => line.includes('/ws/bad'))).toBe(true);
  });

  it('falls back safely when native API is unavailable or an affected root is missing, and catches fallback errors', async () => {
    let fallbackCalls = 0;
    const logs: string[] = [];

    const unavailable = createNativeGitRefresher({
      getRepositories: () => undefined,
      executeFallback: () => {
        fallbackCalls += 1;

        return Promise.reject(new Error('git.refresh missing'));
      },
      log: (msg) => logs.push(msg),
      caseInsensitive: false,
    });

    const res1 = await unavailable.refreshRepositories([ '/ws/repo-a' ]);
    expect(fallbackCalls).toBe(1);
    expect(res1.usedFallback).toBe(false);
    expect(logs.some((line) => line.includes('git.refresh missing'))).toBe(true);

    const repoA: NativeGitRepositoryLike = {
      rootUri: { fsPath: '/ws/repo-a' },
      status: () => Promise.resolve(),
    };
    const partial = createNativeGitRefresher({
      getRepositories: () => [ repoA ],
      executeFallback: () => {
        fallbackCalls += 1;

        return Promise.resolve();
      },
      log: () => undefined,
      caseInsensitive: false,
    });

    const res2 = await partial.refreshRepositories([ '/ws/repo-a', '/ws/unmapped' ]);
    expect(fallbackCalls).toBe(2);
    expect(res2.refreshedRoots).toEqual([ '/ws/repo-a' ]);
    expect(res2.usedFallback).toBe(true);
  });

  it('refreshes all native repositories on global refresh with fault isolation', async () => {
    const refreshed: string[] = [];
    const refresher = createNativeGitRefresher({
      getRepositories: () => [
        { rootUri: { fsPath: '/ws/one' }, status: () => Promise.reject(new Error('boom')) },
        {
          rootUri: { fsPath: '/ws/two' },
          status: () => {
            refreshed.push('/ws/two');

            return Promise.resolve();
          },
        },
      ],
      executeFallback: () => Promise.resolve(),
      log: () => undefined,
      caseInsensitive: false,
    });

    const res = await refresher.refreshRepositories([]);
    expect(refreshed).toEqual([ '/ws/two' ]);
    expect(res.refreshedRoots).toEqual([ '/ws/two' ]);
    expect(res.failedRoots.map((f) => f.root)).toEqual([ '/ws/one' ]);
    expect(res.usedFallback).toBe(false);
  });

  it('times out a stalled native status() call without blocking healthy repositories', async () => {
    const logs: string[] = [];
    const refreshed: string[] = [];
    const stalled = new Promise<void>(() => undefined);

    const refresher = createNativeGitRefresher({
      getRepositories: () => [
        { rootUri: { fsPath: '/ws/stalled' }, status: () => stalled },
        {
          rootUri: { fsPath: '/ws/healthy' },
          status: () => {
            refreshed.push('/ws/healthy');

            return Promise.resolve();
          },
        },
      ],
      executeFallback: () => Promise.resolve(),
      log: (msg) => logs.push(msg),
      caseInsensitive: false,
      statusTimeoutMs: 25,
    });

    const result = await refresher.refreshRepositories([ '/ws/stalled', '/ws/healthy' ]);
    expect(refreshed).toEqual([ '/ws/healthy' ]);
    expect(result.refreshedRoots).toEqual([ '/ws/healthy' ]);
    expect(result.failedRoots.map((f) => f.root)).toEqual([ '/ws/stalled' ]);
    expect(logs.some((line) => line.includes('timed out'))).toBe(true);
  });
});
