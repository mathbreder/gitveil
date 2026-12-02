import * as vscode from 'vscode';

import { createServices } from './composition/container';
import { FILTER_MECHANISMS } from './domain/filter-entry';
import { type CommandDeps } from './presentation/commands/command-context';
import { registerFilterCommands } from './presentation/commands/filter-commands';
import {
  recoverInterruptedOperation,
  registerProtectedCommands,
} from './presentation/commands/protected-commands';
import { registerRepositoryCommands } from './presentation/commands/repository-commands';
import { errorText } from './presentation/shared/errors';
import { VsCodeProtectionDialog } from './presentation/shared/protection-dialog';
import { candidateFolderPaths } from './presentation/shared/repository-discovery';
import { readSettings } from './presentation/shared/settings';
import { OpenEditorsSnapshot } from './presentation/shared/unsaved-editors';
import { FiltersTreeProvider } from './presentation/tree/filters-tree-provider';
import { mechanismDescription, VIEW_IDS } from './presentation/tree/tree-items';
import { type RepositoryNode } from './presentation/tree/tree-model';

const REFRESH_DEBOUNCE_MS = 800;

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

const offerPendingRecoveries = async (deps: CommandDeps): Promise<void> => {
  for (const node of deps.tree.repositoryNodes()) {
    await offerRecoveryFor(deps, node);
  }
};

export const activate = (context: vscode.ExtensionContext): void => {
  const services = createServices({
    editor: new OpenEditorsSnapshot(),
    decisions: new VsCodeProtectionDialog(readSettings),
  });
  const tree = new FiltersTreeProvider({
    inspection: services.inspection,
    inspect: services.inspect,
    settings: readSettings,
    candidates: candidateFolderPaths,
    noRepositoriesText: () => vscode.l10n.t('No Git repository was found in this workspace.'),
    disabledText: () => vscode.l10n.t('GitVeil is disabled (setting gitveil.enabled).'),
    noItemsText: () => vscode.l10n.t('No items in this mechanism.'),
    switchBlockedText: (branch, paths) =>
      vscode.l10n.t(
        'Switching to {0} would be blocked by local changes in: {1}.',
        branch,
        paths,
      ),
    notifySwitchBlocked: (message) => {
      if (readSettings().showNotifications) {
        void vscode.window.showWarningMessage(message);
      }
    },
    readFailedText: (root, detail) => vscode.l10n.t('Could not read {0}: {1}', root, detail),
  });
  for (const mechanism of FILTER_MECHANISMS) {
    const view = vscode.window.createTreeView(VIEW_IDS[mechanism], {
      treeDataProvider: tree.viewFor(mechanism),
      showCollapseAll: true,
    });
    view.message = mechanismDescription(mechanism);
    context.subscriptions.push(view);
  }

  const deps: CommandDeps = { services, tree, settings: readSettings };
  registerRepositoryCommands(context, deps);
  registerFilterCommands(context, deps);
  registerProtectedCommands(context, deps);

  context.subscriptions.push(
    vscode.window.onDidChangeWindowState((state) => {
      if (state.focused && readSettings().autoRefresh) {
        void tree.refresh();
      }
    }),
  );

  const watcher = vscode.workspace.createFileSystemWatcher('**/.git/{index,info/exclude}');
  let debounce: ReturnType<typeof setTimeout> | undefined;
  const scheduleRefresh = (): void => {
    if (!readSettings().autoRefresh) {
      return;
    }
    if (debounce !== undefined) {
      clearTimeout(debounce);
    }
    debounce = setTimeout(() => void tree.refresh(), REFRESH_DEBOUNCE_MS);
  };
  watcher.onDidChange(scheduleRefresh);
  watcher.onDidCreate(scheduleRefresh);
  context.subscriptions.push(watcher, {
    dispose: () => debounce !== undefined && clearTimeout(debounce),
  });

  void tree.refresh().then(() => offerPendingRecoveries(deps));
};

export const deactivate = (): void => undefined;
