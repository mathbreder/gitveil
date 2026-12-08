import { describe, expect, it } from 'vitest';

import { type GitInspectionPort, type RepositoryLocation } from '../../../src/application/ports/git';
import { type RepositoryContext } from '../../../src/application/types';
import {
  type InspectRepositoryUseCase,
  type RepositorySnapshot,
} from '../../../src/application/usecases/inspect-repository';
import { type ReapplyDivergentUseCase } from '../../../src/application/usecases/reapply-divergent';
import { ok } from '../../../src/domain/result';
import { type GitVeilSettings } from '../../../src/presentation/shared/settings';
import { FiltersTreeProvider } from '../../../src/presentation/tree/filters-tree-provider';
import { toTreeItem } from '../../../src/presentation/tree/tree-items';

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });

  return { promise, resolve };
};

const locationOf = (root: string): RepositoryLocation => ({
  root,
  commonDir: `${root}/.git`,
  gitDir: `${root}/.git`,
});

const snapshotOf = (context: RepositoryContext): RepositorySnapshot => ({
  context,
  enabled: true,
  recovery: undefined,
  entries: [],
  externalFlags: [],
  externalExcludeLines: [],
  switchBlockers: [],
});

const defaultSettings = (): GitVeilSettings => ({
  enabled: true,
  autoRefresh: true,
  showNotifications: true,
  defaultFilterType: 'exclude',
  restoreFiltersAfterOperation: true,
  showExternalFlags: true,
});

describe('FiltersTreeProvider serialization and fault isolation', () => {
  it('prevents an older slow refresh from overwriting a newer snapshot when a repository is removed', async () => {
    const repoA = locationOf('/ws/team-a/app');
    const repoB = locationOf('/ws/team-b/app');

    const firstDiscover = deferred<readonly RepositoryLocation[]>();
    let discoverCount = 0;
    const publishedContexts: string[][] = [];

    const provider = new FiltersTreeProvider({
      inspection: {} as GitInspectionPort,
      inspect: {
        execute: (context: RepositoryContext) => Promise.resolve(snapshotOf(context)),
      } as unknown as InspectRepositoryUseCase,
      reapplyDivergent: {
        execute: () => Promise.resolve(ok({ applied: [], skipped: [] })),
      } as unknown as ReapplyDivergentUseCase,
      publishContext: (nodes) => {
        publishedContexts.push(nodes.map((node) => node.context.root));

        return Promise.resolve();
      },
      settings: defaultSettings,
      discover: () => {
        discoverCount += 1;
        if (discoverCount === 1) {
          return firstDiscover.promise;
        }

        // Repo B was removed before the second refresh ran.
        return Promise.resolve([ repoA ]);
      },
      noRepositoriesText: () => 'none',
      disabledText: () => 'disabled',
      noItemsText: () => 'empty',
      switchBlockedText: (branch, paths) => `${branch}:${paths}`,
      readFailedText: (root, detail) => `${root}:${detail}`,
      caseInsensitive: false,
    });

    const firstRefresh = provider.refresh();
    const coalescedRefresh = provider.refresh();

    // Even while first refresh is blocked, second refresh waits instead of racing.
    firstDiscover.resolve([ repoA, repoB ]);
    await Promise.all([ firstRefresh, coalescedRefresh ]);

    expect(discoverCount).toBe(2);
    expect(provider.repositoryNodes().map((node) => node.context.root)).toEqual([ repoA.root ]);
    expect(publishedContexts).toEqual([
      [ repoA.root, repoB.root ],
      [ repoA.root ],
    ]);

    provider.dispose();
  });

  it('isolates per-repository read errors, disambiguates duplicate names, and recovers on retry', async () => {
    const dupA = locationOf('/ws/team-a/service');
    const badRepo = locationOf('/ws/faulty');
    const dupB = locationOf('/ws/team-b/service');
    let badShouldFail = true;

    const provider = new FiltersTreeProvider({
      inspection: {} as GitInspectionPort,
      inspect: {
        execute: (context: RepositoryContext) => {
          if (context.root === badRepo.root && badShouldFail) {
            return Promise.reject(new Error('corrupt registry'));
          }

          return Promise.resolve(snapshotOf(context));
        },
      } as unknown as InspectRepositoryUseCase,
      reapplyDivergent: {
        execute: () => Promise.resolve(ok({ applied: [], skipped: [] })),
      } as unknown as ReapplyDivergentUseCase,
      publishContext: () => Promise.resolve(),
      settings: defaultSettings,
      discover: () => Promise.resolve([ dupA, badRepo, dupB ]),
      noRepositoriesText: () => 'none',
      disabledText: () => 'disabled',
      noItemsText: () => 'empty',
      switchBlockedText: (branch, paths) => `${branch}:${paths}`,
      readFailedText: (root, detail) => `error:${root}:${detail}`,
      caseInsensitive: false,
    });

    await provider.refresh();

    const roots = provider.rootChildren();
    const repoItems = roots.filter((node) => node.kind === 'repository');
    const messages = roots.filter((node) => node.kind === 'message');

    expect(repoItems.map((node) => toTreeItem(node).label)).toEqual([
      'team-a/service',
      'team-b/service',
    ]);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.text).toBe('error:/ws/faulty:corrupt registry');

    // Retry succeeds once the repository state is healthy again.
    badShouldFail = false;
    await provider.refresh();
    expect(provider.repositoryNodes().map((node) => node.context.root)).toEqual([
      dupA.root,
      badRepo.root,
      dupB.root,
    ]);
    expect(provider.rootChildren().filter((node) => node.kind === 'message')).toEqual([]);

    provider.dispose();
  });
});
