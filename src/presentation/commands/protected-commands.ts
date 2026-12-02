import * as vscode from 'vscode';

import { type RepositoryContext } from '../../application/types';
import { type ProtectedOutcome } from '../../application/usecases/protected-operation';
import { type ProtectedOperation } from '../../domain/protection';
import { blockedMessage, failureReasonMessage } from '../shared/messages';
import { operationTitle } from '../shared/protection-dialog';
import { readSettings } from '../shared/settings';
import { type RepositoryNode } from '../tree/tree-model';

import {
  type CommandDeps,
  notifyError,
  notifyInfo,
  pickRepository,
  refreshAfterChange,
  withOperationProgress,
} from './command-context';
import { registerCommand } from './register-command';

const isRepositoryNode = (value: unknown): value is RepositoryNode =>
  typeof value === 'object' && value !== null && 'kind' in value && value.kind === 'repository';

const contextFromArgs = async (
  deps: CommandDeps,
  args: readonly unknown[],
): Promise<RepositoryContext | undefined> => {
  const node = args.find(isRepositoryNode);

  return node === undefined
    ? pickRepository(deps, vscode.l10n.t('Choose the repository'))
    : node.context;
};

const reportOutcome = (deps: CommandDeps, outcome: ProtectedOutcome): void => {
  switch (outcome.kind) {
    case 'completed':
      notifyInfo(
        deps,
        outcome.stashRestored
          ? vscode.l10n.t('Operation completed. Your stashed changes were restored.')
          : vscode.l10n.t('Operation completed.'),
      );
      if (outcome.warning !== undefined) {
        void vscode.window.showWarningMessage(
          vscode.l10n.t('The stash was restored but could not be removed: {0}', outcome.warning),
        );
      }

      return;
    case 'cancelled':
      notifyInfo(deps, vscode.l10n.t('Cancelled. No file or flag was changed.'));

      return;
    case 'blocked':
      notifyError(blockedMessage(outcome.reason, outcome.detail));

      return;
    case 'failed': {
      const conflicts =
        outcome.conflictedPaths.length > 0 ? `\n${outcome.conflictedPaths.join(', ')}` : '';
      notifyError(`${failureReasonMessage(outcome.reason, outcome.detail)}${conflicts}`);
    }
  }
};

export const runProtectedOperation = async (
  deps: CommandDeps,
  context: RepositoryContext,
  operation: ProtectedOperation,
): Promise<void> => {
  const outcome = await withOperationProgress(operationTitle(operation), () =>
    deps.services.protectedOperation.execute(context, operation));
  reportOutcome(deps, outcome);
  if (outcome.kind === 'completed' && readSettings().restoreFiltersAfterOperation) {
    const enabled = deps.tree.findRepository(context)?.snapshot.enabled ?? true;
    await deps.services.setRepositoryFilters.execute(context, enabled);
  }
  await refreshAfterChange(deps);
};

export const protectedPull = async (deps: CommandDeps, args: readonly unknown[]): Promise<void> => {
  const context = await contextFromArgs(deps, args);
  if (context === undefined) {
    notifyError(vscode.l10n.t('No Git repository was found in this workspace.'));

    return;
  }
  await runProtectedOperation(deps, context, { kind: 'pull' });
};

const isValidReference = (value: string): boolean => {
  const trimmed = value.trim();

  return trimmed.length > 0 && !trimmed.startsWith('-') && !/\s/.test(trimmed);
};

export const protectedCheckout = async (
  deps: CommandDeps,
  args: readonly unknown[],
): Promise<void> => {
  const context = await contextFromArgs(deps, args);
  if (context === undefined) {
    notifyError(vscode.l10n.t('No Git repository was found in this workspace.'));

    return;
  }
  const ref = await vscode.window.showInputBox({
    prompt: vscode.l10n.t('Branch, tag or commit to check out'),
    validateInput: (value) =>
      isValidReference(value)
        ? undefined
        : vscode.l10n.t('Enter a valid reference that does not start with "-".'),
  });
  if (ref === undefined || !isValidReference(ref)) {
    return;
  }
  await runProtectedOperation(deps, context, { kind: 'checkout', ref: ref.trim() });
};

export const protectedSwitchBranch = async (
  deps: CommandDeps,
  args: readonly unknown[],
): Promise<void> => {
  const context = await contextFromArgs(deps, args);
  if (context === undefined) {
    notifyError(vscode.l10n.t('No Git repository was found in this workspace.'));

    return;
  }
  const branches = await deps.services.inspection.listLocalBranches(context.root);
  if (branches.length === 0) {
    notifyError(vscode.l10n.t('No local branch was found.'));

    return;
  }
  const picked = await vscode.window.showQuickPick(
    branches.map((branch) => ({ label: branch })),
    { placeHolder: vscode.l10n.t('Branch to switch to') },
  );
  if (picked === undefined) {
    return;
  }
  await runProtectedOperation(deps, context, { kind: 'switch-branch', branch: picked.label });
};

export const recoverInterruptedOperation = async (
  deps: CommandDeps,
  args: readonly unknown[],
): Promise<void> => {
  const context = await contextFromArgs(deps, args);
  if (context === undefined) {
    notifyError(vscode.l10n.t('No Git repository was found in this workspace.'));

    return;
  }
  const confirmed = await vscode.window.showWarningMessage(
    vscode.l10n.t(
      'Recover the interrupted operation? GitVeil will reapply your stashed changes and restore the flags it had removed. The stash is kept if it cannot be applied cleanly.',
    ),
    { modal: true },
    vscode.l10n.t('Recover'),
  );
  if (confirmed === undefined) {
    return;
  }
  const outcome = await deps.services.recoverTransaction.execute(context);
  switch (outcome.kind) {
    case 'none':
      notifyInfo(deps, vscode.l10n.t('There is no interrupted operation to recover.'));
      break;
    case 'blocked':
      notifyError(blockedMessage(outcome.reason, outcome.detail));
      break;
    case 'conflicts':
      notifyError(
        vscode.l10n.t(
          'Resolve the conflicts in {0} and run the recovery again. The stash was kept.',
          outcome.conflictedPaths.join(', '),
        ),
      );
      break;
    case 'failed':
      notifyError(
        vscode.l10n.t(
          'Recovery failed: {0}. The journal was kept for another attempt.',
          outcome.detail,
        ),
      );
      break;
    case 'recovered':
      notifyInfo(deps, vscode.l10n.t('Recovery completed.'));
      if (outcome.stashMarker !== undefined) {
        void vscode.window.showWarningMessage(
          vscode.l10n.t(
            'The stash was kept because it conflicted. Identifier: {0}. Drop it manually after resolving.',
            outcome.stashMarker,
          ),
        );
      }
      break;
  }
  await refreshAfterChange(deps);
};

export const registerProtectedCommands = (
  context: vscode.ExtensionContext,
  deps: CommandDeps,
): void => {
  registerCommand(context, 'gitveil.protectedPull', (...args) => protectedPull(deps, args));
  registerCommand(context, 'gitveil.protectedCheckout', (...args) => protectedCheckout(deps, args));
  registerCommand(context, 'gitveil.protectedSwitchBranch', (...args) =>
    protectedSwitchBranch(deps, args));
  registerCommand(context, 'gitveil.recoverTransaction', (...args) =>
    recoverInterruptedOperation(deps, args));
};
