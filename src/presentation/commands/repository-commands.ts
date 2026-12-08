import * as vscode from 'vscode';

import { type RepositoryContext } from '../../application/types';
import { useCaseFailureMessage } from '../shared/messages';
import { type RepositoryNode } from '../tree/tree-model';

import {
  type CommandDeps,
  notifyError,
  notifyInfo,
  pickRepository,
  refreshAfterChange,
} from './command-context';
import { registerCommand } from './register-command';

const isRepositoryNode = (value: unknown): value is RepositoryNode =>
  typeof value === 'object' && value !== null && 'kind' in value && value.kind === 'repository';

const contextFromArgs = async (
  deps: CommandDeps,
  args: readonly unknown[],
): Promise<RepositoryContext | undefined> => {
  const node = args.find(isRepositoryNode);
  if (node !== undefined) {
    return node.context;
  }

  return pickRepository(deps, vscode.l10n.t('Choose the repository'));
};

export const setRepositoryState = async (
  deps: CommandDeps,
  args: readonly unknown[],
  enabled: boolean,
): Promise<void> => {
  const context = await contextFromArgs(deps, args);
  if (context === undefined) {
    notifyError(vscode.l10n.t('No Git repository was found in this workspace.'));

    return;
  }
  const outcome = await deps.services.setRepositoryFilters.execute(context, enabled);
  if (!outcome.ok) {
    notifyError(useCaseFailureMessage(outcome.error));
  } else if (outcome.value.failures.length > 0) {
    notifyError(
      vscode.l10n.t(
        '{0} item(s) could not be synchronized with Git. Check the status of each item.',
        outcome.value.failures.length,
      ),
    );
  } else {
    notifyInfo(
      deps,
      enabled
        ? vscode.l10n.t('Git Local Filters are active for this repository.')
        : vscode.l10n.t('Git Local Filters are suspended. Your items were kept.'),
    );
  }
  await refreshAfterChange(deps, [ context.root ]);
};

export const registerRepositoryCommands = (
  context: vscode.ExtensionContext,
  deps: CommandDeps,
): void => {
  registerCommand(context, 'gitveil.refresh', () => refreshAfterChange(deps));
  registerCommand(context, 'gitveil.enableRepositoryFilters', (...args) =>
    setRepositoryState(deps, args, true));
  registerCommand(context, 'gitveil.disableRepositoryFilters', (...args) =>
    setRepositoryState(deps, args, false));
};
