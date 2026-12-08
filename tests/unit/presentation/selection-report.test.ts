import { afterEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';

import { type GitInspectionPort, type RepositoryLocation } from '../../../src/application/ports/git';
import { type RepositoryContext } from '../../../src/application/types';
import { type HideFileUseCase, type HideTarget } from '../../../src/application/usecases/hide-file';
import {
  type InspectRepositoryUseCase,
  type RepositorySnapshot,
} from '../../../src/application/usecases/inspect-repository';
import { type ReapplyDivergentUseCase } from '../../../src/application/usecases/reapply-divergent';
import { type RemoveFilterUseCase } from '../../../src/application/usecases/remove-filter';
import { type GitVeilServices } from '../../../src/composition/container';
import { createFileTarget } from '../../../src/domain/filter-target';
import { err, ok } from '../../../src/domain/result';
import { type CommandDeps } from '../../../src/presentation/commands/command-context';
import { hideFiles, revealFile, toggleItem } from '../../../src/presentation/commands/filter-commands';
import { type NativeGitRefresher } from '../../../src/presentation/shared/native-git-refresh';
import { type RepositoryInventory } from '../../../src/presentation/shared/repository-manager';
import { type GitVeilSettings } from '../../../src/presentation/shared/settings';
import { FiltersTreeProvider } from '../../../src/presentation/tree/filters-tree-provider';

const loc = (root: string): RepositoryLocation => ({
  root,
  commonDir: `${root}/.git`,
  gitDir: `${root}/.git`,
});

const fileTarget = (path: string) => {
  const target = createFileTarget(path);
  if (!target.ok) {
    throw new Error(path);
  }

  return target.value;
};

const defaultSettings = (): GitVeilSettings => ({
  enabled: true,
  autoRefresh: true,
  showNotifications: true,
  defaultFilterType: 'exclude',
  restoreFiltersAfterOperation: true,
  showExternalFlags: true,
});

const createScenario = (options: {
  readonly repos: readonly RepositoryLocation[];
  readonly workspaceFolders: readonly string[];
  readonly directoryPaths?: ReadonlySet<string>;
  readonly entriesByRoot?: ReadonlyMap<string, readonly string[]>;
  readonly hideBehavior?: (
    context: RepositoryContext,
    target: HideTarget,
    opts: { readonly confirmUnstage: boolean },
  ) => ReturnType<HideFileUseCase['hide']>;
  readonly removeBehavior?: (req: {
    readonly context: RepositoryContext;
    readonly entryId: string;
  }) => ReturnType<RemoveFilterUseCase['execute']>;
  readonly toggleBehavior?: (
    context: RepositoryContext,
    entryId: string,
    suspended: boolean,
  ) => Promise<ReturnType<typeof ok>>;
}) => {
  const infoMessages: string[] = [];
  const errorMessages: string[] = [];
  const warningPrompts: string[] = [];
  const refreshedRootsCalls: Array<readonly string[]> = [];

  const infoSpy = vi
    .spyOn(vscode.window, 'showInformationMessage')
    .mockImplementation((message: string) => {
      infoMessages.push(message);

      return Promise.resolve(undefined);
    });
  const errSpy = vi
    .spyOn(vscode.window, 'showErrorMessage')
    .mockImplementation((message: string) => {
      errorMessages.push(message);

      return Promise.resolve(undefined);
    });
  const warnSpy = vi
    .spyOn(vscode.window, 'showWarningMessage')
    .mockImplementation((message: string) => {
      warningPrompts.push(message);

      return Promise.resolve(undefined);
    });
  const statSpy = vi.spyOn(vscode.workspace.fs, 'stat').mockImplementation((uri) => {
    const path = uri.fsPath.replace(/\\/g, '/').replace(/\/+$/, '');
    const isDir = options.directoryPaths?.has(path) === true;

    return Promise.resolve({
      type: isDir ? vscode.FileType.Directory : vscode.FileType.File,
      ctime: 0,
      mtime: 0,
      size: isDir ? 0 : 10,
    });
  });

  const inspection = {
    resolveRepository: (probe: string) => {
      const normalized = probe.replace(/\\/g, '/').replace(/\/+$/, '');
      const owner = [ ...options.repos ]
        .sort((left, right) => right.root.length - left.root.length)
        .find((repo) => normalized === repo.root || normalized.startsWith(`${repo.root}/`));
      if (owner === undefined) {
        return Promise.resolve(err({ code: 'not-a-repository' as const, message: probe }));
      }

      return Promise.resolve(ok(owner));
    },
  } as unknown as GitInspectionPort;

  const repositories: RepositoryInventory = {
    discover: () => Promise.resolve(options.repos),
    workspaceFolderPaths: () => options.workspaceFolders,
    liveRepositories: () => options.repos,
    nativeRepositories: () => undefined,
  };

  const tree = new FiltersTreeProvider({
    inspection,
    inspect: {
      execute: (context: RepositoryContext): Promise<RepositorySnapshot> => {
        const paths = options.entriesByRoot?.get(context.root) ?? [];

        return Promise.resolve({
          context,
          enabled: true,
          recovery: undefined,
          entries: paths.map((path, index) => ({
            entry: {
              id: `entry-${index}`,
              target: fileTarget(path),
              mechanism: 'skip-worktree',
              suspended: false,
              ownsRestriction: true,
              ownedPaths: [],
            },
            status: 'active',
            observed: { exists: true, tracked: true, applied: true },
            managedByExtension: true,
          })),
          externalFlags: [],
          externalExcludeLines: [],
          switchBlockers: [],
        });
      },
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

  const nativeRefresh: NativeGitRefresher = {
    refreshRepositories: (roots) => {
      refreshedRootsCalls.push(roots);

      return Promise.resolve({ refreshedRoots: roots, failedRoots: [], usedFallback: false });
    },
  };

  const services = {
    inspection,
    hideFile: {
      hide:
        options.hideBehavior
        ?? (() => Promise.resolve({ kind: 'hidden' as const, mechanism: 'skip-worktree' as const })),
    },
    removeFilter: {
      execute:
        options.removeBehavior
        ?? ((req: { readonly context: RepositoryContext; readonly entryId: string }) =>
          Promise.resolve(ok(req))),
    },
    setEntrySuspended: {
      execute:
        options.toggleBehavior
        ?? (() => Promise.resolve(ok({ kind: 'changed' as const }))),
    },
  } as unknown as GitVeilServices;

  const deps: CommandDeps = {
    services,
    tree,
    repositories,
    nativeRefresh,
    settings: defaultSettings,
    log: () => undefined,
    caseInsensitive: false,
  };

  return {
    deps,
    infoMessages,
    errorMessages,
    warningPrompts,
    refreshedRootsCalls,
    cleanup: () => {
      infoSpy.mockRestore();
      errSpy.mockRestore();
      warnSpy.mockRestore();
      statSpy.mockRestore();
      tree.dispose();
    },
  };
};

describe('multi-repository partial selection reporting', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reports qualified successes and outside-workspace rejections explicitly without mutating outside paths', async () => {
    const repoA = loc('/ws/team-a/app');
    const repoB = loc('/ws/team-b/app');
    const mutated: string[] = [];

    const scenario = createScenario({
      repos: [ repoA, repoB ],
      workspaceFolders: [ repoA.root, repoB.root ],
      hideBehavior: (context, target) => {
        mutated.push(`${context.root}:${target.path}`);

        return Promise.resolve({ kind: 'hidden', mechanism: 'skip-worktree' });
      },
    });

    await hideFiles(scenario.deps, [
      [
        { fsPath: '/ws/team-a/app/config.json' },
        { fsPath: '/ws/team-b/app/config.json' },
        { fsPath: '/outside/other/config.json' },
      ],
    ]);

    expect(mutated).toEqual([
      '/ws/team-a/app:config.json',
      '/ws/team-b/app:config.json',
    ]);
    expect(scenario.refreshedRootsCalls).toEqual([ [ repoA.root, repoB.root ] ]);
    const summaryMessage =
      '2 item(s) hidden (team-a/app: config.json, team-b/app: config.json). Files were not changed.';
    expect(scenario.infoMessages).toEqual([ summaryMessage ]);
    const rejectedMessage = '"/outside/other/config.json" is outside the current workspace.';
    expect(scenario.errorMessages).toEqual([ rejectedMessage ]);

    scenario.cleanup();
  });

  it('distinguishes cancellations and partial failures by repository without mutating unintended repositories', async () => {
    const repoA = loc('/ws/team-a/app');
    const repoB = loc('/ws/team-b/app');
    const mutated: string[] = [];

    const scenario = createScenario({
      repos: [ repoA, repoB ],
      workspaceFolders: [ repoA.root, repoB.root ],
      hideBehavior: (context, target, opts) => {
        if (context.root === repoA.root && !opts.confirmUnstage) {
          return Promise.resolve({ kind: 'needs-confirmation', paths: [ 'config.json' ] });
        }
        mutated.push(`${context.root}:${target.path}`);

        return Promise.resolve({
          kind: 'not-applied',
          detail: 'git update-index refused',
        });
      },
    });

    await hideFiles(scenario.deps, [
      [
        { fsPath: '/ws/team-a/app/config.json' },
        { fsPath: '/ws/team-b/app/config.json' },
      ],
    ]);

    expect(mutated).toEqual([ '/ws/team-b/app:config.json' ]);
    const promptMessage =
      '"team-a/app: config.json" has staged changes (1 file(s): config.json). Remove them from the staging area and hide it? File contents stay unchanged.';
    expect(scenario.warningPrompts).toEqual([ promptMessage ]);
    expect(scenario.infoMessages).toEqual([ '"team-a/app: config.json" was not changed.' ]);
    const applyError =
      '"team-b/app: config.json" was registered but could not be applied: git update-index refused';
    expect(scenario.errorMessages).toEqual([ applyError ]);
    expect(scenario.refreshedRootsCalls).toEqual([]);

    scenario.cleanup();
  });

  it('reports mixed reveal selection across hidden, non-hidden and outside-workspace files', async () => {
    const repoA = loc('/ws/repo-a');
    const repoB = loc('/ws/repo-b');
    const removed: string[] = [];

    const scenario = createScenario({
      repos: [ repoA, repoB ],
      workspaceFolders: [ repoA.root, repoB.root ],
      entriesByRoot: new Map([
        [ repoA.root, [ 'config.json' ] ],
        [ repoB.root, [] ],
      ]),
      removeBehavior: ({ context, entryId }) => {
        removed.push(`${context.root}:${entryId}`);

        return Promise.resolve(ok(undefined));
      },
    });

    await revealFile(scenario.deps, [
      [
        { fsPath: '/ws/repo-a/config.json' },
        { fsPath: '/ws/repo-b/config.json' },
        { fsPath: '/outside/config.json' },
      ],
    ]);

    expect(removed).toEqual([ '/ws/repo-a:entry-0' ]);
    expect(scenario.refreshedRootsCalls).toEqual([ [ repoA.root ] ]);
    const revealMessage =
      '1 item(s) revealed (repo-a: config.json). Files were not changed.';
    expect(scenario.infoMessages).toEqual([ revealMessage ]);
    expect(scenario.errorMessages).toEqual([
      '"/outside/config.json" is outside the current workspace.',
      '"repo-b: config.json" is not hidden by GitVeil.',
    ]);

    scenario.cleanup();
  });

  it('rejects typed relative path that crosses into a nested repository without mutating either repo', async () => {
    const parent = loc('/ws/parent');
    const nested = loc('/ws/parent/nested');
    const mutated: string[] = [];

    const scenario = createScenario({
      repos: [ parent, nested ],
      workspaceFolders: [ parent.root ],
      hideBehavior: (context, target) => {
        mutated.push(`${context.root}:${target.path}`);

        return Promise.resolve({ kind: 'hidden', mechanism: 'exclude' });
      },
    });

    const quickPickSpy = vi
      .spyOn(vscode.window, 'showQuickPick')
      .mockResolvedValueOnce({ label: 'type', id: 'type' } as never)
      .mockResolvedValueOnce({ label: 'parent', context: parent } as never);
    const inputSpy = vi
      .spyOn(vscode.window, 'showInputBox')
      .mockResolvedValueOnce('nested/local.env');

    await hideFiles(scenario.deps, []);

    expect(mutated).toEqual([]);
    const expected = '"nested/local.env" belongs to another repository (nested), not parent.';
    expect(scenario.errorMessages).toEqual([ expected ]);
    expect(scenario.refreshedRootsCalls).toEqual([]);

    quickPickSpy.mockRestore();
    inputSpy.mockRestore();
    scenario.cleanup();
  });

  it('preserves directory intent for typed folder paths owned by the selected repository', async () => {
    const repo = loc('/ws/app');
    const mutated: Array<{ readonly root: string; readonly target: HideTarget }> = [];

    const scenario = createScenario({
      repos: [ repo ],
      workspaceFolders: [ repo.root ],
      hideBehavior: (context, target) => {
        mutated.push({ root: context.root, target });

        return Promise.resolve({ kind: 'hidden', mechanism: 'exclude' });
      },
    });

    const quickPickSpy = vi
      .spyOn(vscode.window, 'showQuickPick')
      .mockResolvedValueOnce({ label: 'type', id: 'type' } as never);
    const inputSpy = vi.spyOn(vscode.window, 'showInputBox').mockResolvedValueOnce('logs/');

    await hideFiles(scenario.deps, []);

    const expectedDir = { root: repo.root, target: { kind: 'directory', path: 'logs' } };
    expect(mutated).toEqual([ expectedDir ]);
    expect(scenario.errorMessages).toEqual([]);

    quickPickSpy.mockRestore();
    inputSpy.mockRestore();
    scenario.cleanup();
  });

  it('reports rejected and unmatched targets in mixed toggleItem batches while toggling valid entries', async () => {
    const repoA = loc('/ws/repo-a');
    const repoB = loc('/ws/repo-b');
    const toggled: string[] = [];

    const scenario = createScenario({
      repos: [ repoA, repoB ],
      workspaceFolders: [ repoA.root, repoB.root ],
      entriesByRoot: new Map([
        [ repoA.root, [ 'config.json' ] ],
        [ repoB.root, [] ],
      ]),
      toggleBehavior: (context, entryId, suspended) => {
        toggled.push(`${context.root}:${entryId}:${String(suspended)}`);

        return Promise.resolve(ok({ kind: 'changed' }));
      },
    });

    await toggleItem(scenario.deps, [
      [
        { fsPath: '/ws/repo-a/config.json' },
        { fsPath: '/ws/repo-b/unmanaged.json' },
        { fsPath: '/outside/secret.json' },
      ],
    ]);

    expect(toggled).toEqual([ '/ws/repo-a:entry-0:true' ]);
    expect(scenario.refreshedRootsCalls).toEqual([ [ repoA.root ] ]);
    expect(scenario.errorMessages).toEqual([
      '"/outside/secret.json" is outside the current workspace.',
      '"repo-b: unmanaged.json" is not hidden by GitVeil.',
    ]);

    scenario.cleanup();
  });

  it('rejects typed folder path without trailing slash instead of broadening to recursive directory hide', async () => {
    const repo = loc('/ws/app');
    const mutated: Array<{ readonly root: string; readonly target: HideTarget }> = [];

    const scenario = createScenario({
      repos: [ repo ],
      workspaceFolders: [ repo.root ],
      directoryPaths: new Set([ '/ws/app/src' ]),
      hideBehavior: (context, target) => {
        mutated.push({ root: context.root, target });

        return Promise.resolve({ kind: 'hidden', mechanism: 'skip-worktree' });
      },
    });

    const quickPickSpy = vi
      .spyOn(vscode.window, 'showQuickPick')
      .mockResolvedValueOnce({ label: 'type', id: 'type' } as never)
      .mockResolvedValueOnce({ label: 'type', id: 'type' } as never);
    const inputSpy = vi
      .spyOn(vscode.window, 'showInputBox')
      .mockResolvedValueOnce('src')
      .mockResolvedValueOnce('src/');

    await hideFiles(scenario.deps, []);
    expect(mutated).toEqual([]);
    const expectedMismatch = '"src" is a folder. End the path with / to hide a directory.';
    expect(scenario.errorMessages).toEqual([ expectedMismatch ]);

    await hideFiles(scenario.deps, []);
    const expectedDir = { root: repo.root, target: { kind: 'directory', path: 'src' } };
    expect(mutated).toEqual([ expectedDir ]);

    quickPickSpy.mockRestore();
    inputSpy.mockRestore();
    scenario.cleanup();
  });
});
