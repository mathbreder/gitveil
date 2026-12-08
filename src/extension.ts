import * as vscode from 'vscode';

import { createServices, type GitVeilServices } from './composition/container';
import { type CommandDeps } from './presentation/commands/command-context';
import { offerProtectedSwitch } from './presentation/commands/failed-switch';
import { registerFilterCommands } from './presentation/commands/filter-commands';
import { registerGitLensBranchCommand } from './presentation/commands/gitlens-branch';
import {
  recoverInterruptedOperation,
  registerProtectedCommands,
} from './presentation/commands/protected-commands';
import { registerRepositoryCommands } from './presentation/commands/repository-commands';
import { watchFailedCheckouts } from './presentation/shared/built-in-git';
import { errorText } from './presentation/shared/errors';
import { publishMenuContext } from './presentation/shared/hidden-paths-context';
import { createNativeGitRefresher } from './presentation/shared/native-git-refresh';
import { repositoryIdentityKey } from './presentation/shared/repository-identity';
import {
  createWorkspaceRepositoryManager,
  type RepositoryManager,
} from './presentation/shared/repository-manager';
import { readSettings } from './presentation/shared/settings';
import { OpenEditorsSnapshot } from './presentation/shared/unsaved-editors';
import { FiltersTreeProvider } from './presentation/tree/filters-tree-provider';
import { HIDDEN_FILES_VIEW_ID, hiddenFilesDescription } from './presentation/tree/tree-items';
import { type RepositoryNode, type TreeNode } from './presentation/tree/tree-model';

const REFRESH_DEBOUNCE_MS = 800;

export type GitVeilExtensionApi = {
  readonly getRepositories: () => readonly RepositoryNode[];
  readonly getTreeSnapshot: () => readonly TreeNode[];
  readonly refresh: () => Promise<void>;
  readonly waitForIdle: () => Promise<void>;
};

const offerRecoveryFor = async (deps: CommandDeps, node: RepositoryNode): Promise<void> => {
  try {
    const pending = await deps.services.journal.read(node.context);
    if (pending === undefined) {
      return;
    }
    const recover = vscode.l10n.t('Recover');
    const choice = await vscode.window.showWarningMessage(
      vscode.l10n.t(
        'A protected operation was interrupted in {0}. Recover it to restore your local changes.',
        node.context.root,
      ),
      recover,
    );
    if (choice === recover) {
      await recoverInterruptedOperation(deps, [ node ]);
    }
  } catch (error) {
    void vscode.window.showErrorMessage(
      vscode.l10n.t('GitVeil state could not be read: {0}', errorText(error)),
    );
  }
};

const offerPendingRecoveries = async (
  deps: CommandDeps,
  checkedKeys: Set<string>,
): Promise<void> => {
  for (const node of deps.tree.repositoryNodes()) {
    const key = repositoryIdentityKey(node.context.root);
    if (checkedKeys.has(key)) {
      continue;
    }
    checkedKeys.add(key);
    await offerRecoveryFor(deps, node);
  }
};

const createTreeProvider = (
  services: GitVeilServices,
  repositoryManager: RepositoryManager,
  log: (message: string) => void,
): FiltersTreeProvider =>
  new FiltersTreeProvider({
    inspection: services.inspection,
    inspect: services.inspect,
    reapplyDivergent: services.reapplyDivergent,
    publishContext: async (nodes) => {
      try {
        await publishMenuContext(services.inspection, nodes, {
          onError: (root, error) =>
            log(`Could not publish menu context for ${root}: ${errorText(error)}`),
        });
      } catch (error) {
        log(`Could not publish menu context: ${errorText(error)}`);
      }
    },
    settings: readSettings,
    discover: () => repositoryManager.discover(),
    onRefreshError: (error) => log(`Refresh failed: ${errorText(error)}`),
    noRepositoriesText: () => vscode.l10n.t('No Git repository was found in this workspace.'),
    disabledText: () => vscode.l10n.t('GitVeil is disabled (setting gitveil.enabled).'),
    noItemsText: () => vscode.l10n.t('No items in this mechanism.'),
    switchBlockedText: (branch, paths) =>
      vscode.l10n.t(
        'Switching to {0} would be blocked by local changes in: {1}.',
        branch,
        paths,
      ),
    readFailedText: (root, detail) => vscode.l10n.t('Could not read {0}: {1}', root, detail),
  });

const registerLifecycleWatchers = (
  context: vscode.ExtensionContext,
  repositoryManager: RepositoryManager,
  runRefreshAndRecovery: () => Promise<void>,
): void => {
  const watcher = vscode.workspace.createFileSystemWatcher(
    '**/{.git/index,.git/info/exclude,.gitignore}',
  );
  let debounce: ReturnType<typeof setTimeout> | undefined;
  const scheduleRefresh = (): void => {
    if (!readSettings().autoRefresh) {
      return;
    }
    if (debounce !== undefined) {
      clearTimeout(debounce);
    }
    debounce = setTimeout(() => void runRefreshAndRecovery(), REFRESH_DEBOUNCE_MS);
  };
  watcher.onDidChange(scheduleRefresh);
  watcher.onDidCreate(scheduleRefresh);
  watcher.onDidDelete(scheduleRefresh);

  context.subscriptions.push(
    repositoryManager.onDidChangeRepositories(() => {
      void runRefreshAndRecovery();
    }),
    vscode.window.onDidChangeWindowState((state) => {
      if (state.focused && readSettings().autoRefresh) {
        void runRefreshAndRecovery();
      }
    }),
    watcher,
    {
      dispose: () => debounce !== undefined && clearTimeout(debounce),
    },
  );
};

export const activate = (context: vscode.ExtensionContext): GitVeilExtensionApi => {
  const output = vscode.window.createOutputChannel('GitVeil');
  context.subscriptions.push(output);
  const log = (message: string): void => {
    output.appendLine(`[${new Date().toLocaleTimeString()}] ${message}`);
  };
  log('GitVeil activated.');
  const services = createServices({ editor: new OpenEditorsSnapshot() });
  const repositoryManager = createWorkspaceRepositoryManager(services.inspection, log);
  const tree = createTreeProvider(services, repositoryManager, log);
  const hiddenFilesView = vscode.window.createTreeView(HIDDEN_FILES_VIEW_ID, {
    treeDataProvider: tree.viewProvider(),
    showCollapseAll: true,
  });
  hiddenFilesView.message = hiddenFilesDescription();
  context.subscriptions.push(repositoryManager, tree, hiddenFilesView);

  const nativeRefresh = createNativeGitRefresher({
    getRepositories: () => repositoryManager.nativeRepositories(),
    executeFallback: async () => {
      await vscode.commands.executeCommand('git.refresh');
    },
    log,
  });

  const deps: CommandDeps = {
    services,
    tree,
    repositories: repositoryManager,
    nativeRefresh,
    settings: readSettings,
    log,
  };
  registerRepositoryCommands(context, deps);
  registerFilterCommands(context, deps);
  registerProtectedCommands(context, deps);
  registerGitLensBranchCommand(context, deps);
  watchFailedCheckouts(log, (root) => {
    offerProtectedSwitch(deps, root).catch((error: unknown) =>
      log(`Failed-checkout handler error: ${errorText(error)}`));
  })
    .then((disposables) => context.subscriptions.push(...disposables))
    .catch((error: unknown) => log(`Could not watch Git checkouts: ${errorText(error)}`));

  const checkedRecoveryKeys = new Set<string>();
  const runRefreshAndRecovery = async (): Promise<void> => {
    await tree.refresh();
    await offerPendingRecoveries(deps, checkedRecoveryKeys);
  };
  registerLifecycleWatchers(context, repositoryManager, runRefreshAndRecovery);

  void repositoryManager
    .start()
    .catch((error: unknown) => log(`Repository lifecycle listener error: ${errorText(error)}`))
    .then(runRefreshAndRecovery);

  return {
    getRepositories: () => tree.repositoryNodes(),
    getTreeSnapshot: () => tree.rootChildren(),
    refresh: () => tree.refresh(),
    waitForIdle: () => tree.waitForIdle(),
  };
};

export const deactivate = (): void => undefined;
