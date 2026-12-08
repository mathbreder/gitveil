import { describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';

import { type GitInspectionPort, type RepositoryLocation } from '../../../src/application/ports/git';
import { type RepositoryContext } from '../../../src/application/types';
import { type InspectRepositoryUseCase } from '../../../src/application/usecases/inspect-repository';
import { type ReapplyDivergentUseCase } from '../../../src/application/usecases/reapply-divergent';
import { type GitVeilServices } from '../../../src/composition/container';
import { err, ok } from '../../../src/domain/result';
import {
  type CommandDeps,
  ensureRepositoriesLoaded,
  pickRepository,
  resolveArguments,
} from '../../../src/presentation/commands/command-context';
import { type RepositoryInventory } from '../../../src/presentation/shared/repository-manager';
import { type GitVeilSettings } from '../../../src/presentation/shared/settings';
import { FiltersTreeProvider } from '../../../src/presentation/tree/filters-tree-provider';

const loc = (root: string, gitDir = `${root}/.git`): RepositoryLocation => ({
  root,
  commonDir: `${root}/.git`,
  gitDir,
});

const defaultSettings = (): GitVeilSettings => ({
  enabled: true,
  autoRefresh: true,
  showNotifications: true,
  defaultFilterType: 'exclude',
  restoreFiltersAfterOperation: true,
  showExternalFlags: true,
});

const makeDeps = (options: {
  readonly initialLive: readonly RepositoryLocation[];
  readonly workspaceFolders: readonly string[];
  readonly resolveMap: ReadonlyMap<string, RepositoryLocation>;
  readonly directoryPaths?: ReadonlySet<string>;
}) => {
  let live = options.initialLive;
  let workspaceFolders = options.workspaceFolders;
  const directories = options.directoryPaths ?? new Set<string>();

  const inspection = {
    resolveRepository: (probePath: string) => {
      const normalized = probePath.replace(/\\/g, '/').replace(/\/+$/, '');
      const matched = [ ...options.resolveMap.entries() ]
        .sort(([ left ], [ right ]) => right.length - left.length)
        .find(([ prefix ]) => normalized === prefix || normalized.startsWith(`${prefix}/`));
      if (matched === undefined) {
        return Promise.resolve(err({ code: 'not-a-repository' as const, message: probePath }));
      }

      return Promise.resolve(ok(matched[1]));
    },
  } as unknown as GitInspectionPort;

  const repositories: RepositoryInventory = {
    discover: () => Promise.resolve(live),
    workspaceFolderPaths: () => workspaceFolders,
    liveRepositories: () => live,
    nativeRepositories: () => undefined,
  };

  const tree = new FiltersTreeProvider({
    inspection,
    inspect: {
      execute: (context: RepositoryContext) =>
        Promise.resolve({
          context,
          enabled: true,
          recovery: undefined,
          entries: [],
          externalFlags: [],
          externalExcludeLines: [],
          switchBlockers: [],
        }),
    } as unknown as InspectRepositoryUseCase,
    reapplyDivergent: {
      execute: () => Promise.resolve(ok({ applied: [], skipped: [] })),
    } as unknown as ReapplyDivergentUseCase,
    publishContext: () => Promise.resolve(),
    settings: defaultSettings,
    discover: () => repositories.discover(),
    noRepositoriesText: () => 'none',
    disabledText: () => 'disabled',
    noItemsText: () => 'empty',
    switchBlockedText: (b, p) => `${b}:${p}`,
    readFailedText: (r, d) => `${r}:${d}`,
    caseInsensitive: false,
  });

  const statSpy = vi.spyOn(vscode.workspace.fs, 'stat').mockImplementation((uri) => {
    const path = uri.fsPath.replace(/\\/g, '/').replace(/\/+$/, '');
    if (directories.has(path)) {
      return Promise.resolve({
        type: vscode.FileType.Directory,
        ctime: 0,
        mtime: 0,
        size: 0,
      });
    }

    return Promise.resolve({
      type: vscode.FileType.File,
      ctime: 0,
      mtime: 0,
      size: 10,
    });
  });

  const deps: CommandDeps = {
    services: { inspection } as unknown as GitVeilServices,
    tree,
    repositories,
    settings: defaultSettings,
    log: () => undefined,
    caseInsensitive: false,
  };

  return {
    deps,
    setLive: (next: readonly RepositoryLocation[]) => {
      live = next;
    },
    setWorkspaceFolders: (next: readonly string[]) => {
      workspaceFolders = next;
    },
    cleanup: () => {
      statSpy.mockRestore();
      tree.dispose();
    },
  };
};

describe('live repository target ownership resolution', () => {
  it('refreshes even when cache is non-empty if live inventory changed, and never falls through from nested repo to parent', async () => {
    const parent = loc('/ws/parent');
    const nested = loc('/ws/parent/nested');
    const lateRepo = loc('/ws/late');

    const harness = makeDeps({
      initialLive: [ parent ],
      workspaceFolders: [ '/ws/parent', '/ws/late' ],
      resolveMap: new Map([
        [ parent.root, parent ],
        [ nested.root, nested ],
        [ lateRepo.root, lateRepo ],
      ]),
      directoryPaths: new Set([ parent.root, nested.root, lateRepo.root ]),
    });

    // Populate initial non-empty cache with only parent.
    await harness.deps.tree.refresh();
    expect(harness.deps.tree.repositoryNodes().map((n) => n.context.root)).toEqual([ parent.root ]);

    // Nested and late repos become live while cache is non-empty.
    harness.setLive([ parent, nested, lateRepo ]);
    const loaded = await ensureRepositoriesLoaded(harness.deps);
    expect(loaded.map((n) => n.context.root)).toEqual([ parent.root, nested.root, lateRepo.root ]);

    const resolved = await resolveArguments(harness.deps, [
      { fsPath: '/ws/parent/nested/shared.txt' },
      { fsPath: '/ws/parent/shared.txt' },
      { fsPath: '/ws/late/config.json' },
    ]);

    expect(resolved.rejected).toEqual([]);
    expect(
      resolved.targets.map((item) => ({
        root: item.context.root,
        target: item.target,
      })),
    ).toEqual([
      { root: nested.root, target: { kind: 'file', path: 'shared.txt' } },
      { root: parent.root, target: { kind: 'file', path: 'shared.txt' } },
      { root: lateRepo.root, target: { kind: 'file', path: 'config.json' } },
    ]);

    // Targeting the nested repo root itself is rejected and must NOT fall through to parent.
    const nestedRootSelection = await resolveArguments(
      harness.deps,
      [ { fsPath: nested.root } ],
    );
    expect(nestedRootSelection.targets).toEqual([]);
    const rejectedNested = { fsPath: nested.root, reason: 'invalid-target' };
    expect(nestedRootSelection.rejected).toEqual([ rejectedNested ]);

    harness.cleanup();
  });

  it('rejects removed repositories, outside-workspace git repos, non-git folders, and owner conflicts', async () => {
    const repoA = loc('/ws/repo-a');
    const repoRemoved = loc('/ws/removed');
    const outsideRepo = loc('/outside/secret-repo');

    const harness = makeDeps({
      initialLive: [ repoA, repoRemoved ],
      workspaceFolders: [ '/ws/repo-a', '/ws/removed', '/ws/plain' ],
      resolveMap: new Map([
        [ repoA.root, repoA ],
        [ repoRemoved.root, repoRemoved ],
        [ outsideRepo.root, outsideRepo ],
      ]),
      directoryPaths: new Set([ repoA.root, repoRemoved.root, outsideRepo.root, '/ws/plain' ]),
    });

    await harness.deps.tree.refresh();

    // Remove /ws/removed from workspace and live inventory.
    harness.setLive([ repoA ]);
    harness.setWorkspaceFolders([ '/ws/repo-a', '/ws/plain' ]);

    const summary = await resolveArguments(harness.deps, [
      { fsPath: '/ws/repo-a/app.ts' },
      { fsPath: '/ws/removed/file.ts' },
      { fsPath: '/outside/secret-repo/file.ts' },
      { fsPath: '/ws/plain/note.txt' },
      { fsPath: '/ws/repo-a/.git/config' },
    ]);

    expect(summary.targets).toHaveLength(1);
    expect(summary.targets[0]?.context.root).toBe(repoA.root);
    expect(summary.rejected).toEqual([
      { fsPath: '/ws/removed/file.ts', reason: 'removed-repository' },
      { fsPath: '/outside/secret-repo/file.ts', reason: 'outside-workspace' },
      { fsPath: '/ws/plain/note.txt', reason: 'outside-repository' },
      { fsPath: '/ws/repo-a/.git/config', reason: 'invalid-target' },
    ]);

    harness.cleanup();
  });

  it('shows disambiguated repository labels when picking among duplicate-named repositories', async () => {
    const appA = loc('/ws/team-a/app');
    const appB = loc('/ws/team-b/app');
    const harness = makeDeps({
      initialLive: [ appA, appB ],
      workspaceFolders: [ '/ws/team-a/app', '/ws/team-b/app' ],
      resolveMap: new Map([
        [ appA.root, appA ],
        [ appB.root, appB ],
      ]),
    });

    const quickPickSpy = vi
      .spyOn(vscode.window, 'showQuickPick')
      .mockImplementation((items) => {
        const list = Array.isArray(items) ? items : [];

        return Promise.resolve(list[1] as never);
      });

    const picked = await pickRepository(harness.deps, 'Pick repo');
    expect(picked?.root).toBe(appB.root);
    expect(quickPickSpy).toHaveBeenCalledWith(
      [
        expect.objectContaining({ label: 'team-a/app', description: '/ws/team-a/app' }),
        expect.objectContaining({ label: 'team-b/app', description: '/ws/team-b/app' }),
      ],
      { placeHolder: 'Pick repo' },
    );

    quickPickSpy.mockRestore();
    harness.cleanup();
  });
});
