import * as vscode from 'vscode';

import { type RepositoryContext } from '../../application/types';
import { type ProtectedOutcome } from '../../application/usecases/protected-operation';
import { type ProtectedOperation } from '../../domain/protection';
import { type UnmigratedRename } from '../../domain/rename-plan';
import { blockedMessage, failureReasonMessage, operationTitle } from '../shared/messages';
import { readSettings } from '../shared/settings';
import { type RepositoryNode } from '../tree/tree-model';

import { offerBackupAccess } from './backup-notice';
import {
  type CommandDeps,
  notifyError,
  notifyInfo,
  pickRepository,
  refreshAfterChange,
  withOperationProgress,
} from './command-context';
import { registerCommand } from './register-command';
import { reportConflictOffer } from './stash-conflict';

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

const warnUnmigratedRenames = (renames: readonly UnmigratedRename[]): void => {
  if (renames.length === 0) {
    return;
  }
  const list = renames.map((rename) => `${rename.from} → ${rename.to}`).join(', ');
  void vscode.window.showWarningMessage(
    vscode.l10n.t(
      'Some hidden files were renamed by this operation and could not be hidden automatically at their new path: {0}. Hide them again if needed.',
      list,
    ),
  );
};

const informLocalPrevailed = (paths: readonly string[]): void => {
  if (paths.length === 0) {
    return;
  }
  void vscode.window.showInformationMessage(
    vscode.l10n.t(
      'Your local version was kept in {0} managed file(s) with content conflicts: {1}. The official version of the target branch is preserved in the index and HEAD.',
      paths.length,
      paths.join(', '),
    ),
  );
};

const reportOutcome = (
  deps: CommandDeps,
  context: RepositoryContext,
  outcome: ProtectedOutcome,
): void => {
  switch (outcome.kind) {
    case 'completed':
      if (outcome.warning !== undefined) {
        void vscode.window.showWarningMessage(
          vscode.l10n.t('The stash was restored but could not be removed: {0}', outcome.warning),
        );
      }
      if (outcome.recoveryPending !== undefined) {
        offerBackupAccess(outcome.recoveryPending);
      }
      warnUnmigratedRenames(outcome.unmigratedRenames);
      informLocalPrevailed(outcome.localPrevailed);

      return;
    case 'blocked':
      notifyError(blockedMessage(outcome.reason, outcome.detail));

      return;
    case 'failed':
      if (outcome.reason === 'stash-conflict') {
        reportConflictOffer(deps, context, outcome.conflictedPaths);

        return;
      }
      notifyError(failureReasonMessage(outcome.reason, outcome.detail));
  }
};

export const runProtectedOperation = async (
  deps: CommandDeps,
  context: RepositoryContext,
  operation: ProtectedOperation,
): Promise<void> => {
  const outcome = await withOperationProgress(operationTitle(operation), () =>
    deps.services.protectedOperation.execute(context, operation));
  reportOutcome(deps, context, outcome);
  if (outcome.kind === 'completed' && readSettings().restoreFiltersAfterOperation) {
    const enabled = deps.tree.findRepository(context)?.snapshot.enabled ?? true;
    await deps.services.setRepositoryFilters.execute(context, enabled);
  }
  await refreshAfterChange(deps, [ context.root ]);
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

export const revertConflictedStash = async (
  deps: CommandDeps,
  args: readonly unknown[],
): Promise<void> => {
  const context = await contextFromArgs(deps, args);
  if (context === undefined) {
    notifyError(vscode.l10n.t('No Git repository was found in this workspace.'));

    return;
  }
  const outcome = await deps.services.revertConflictedStash.execute(context);
  switch (outcome.kind) {
    case 'reverted':
      notifyInfo(
        deps,
        vscode.l10n.t(
          'The stash application was reverted. The stash {0} is kept and the recovery is still pending.',
          outcome.stashMarker,
        ),
      );
      break;
    case 'refused':
      notifyError(
        vscode.l10n.t(
          'These files changed after the conflict, so GitVeil did not revert them: {0}. Recover or resolve them manually.',
          outcome.paths.join(', '),
        ),
      );
      break;
    case 'failed':
      notifyError(
        vscode.l10n.t('Could not revert the stash: {0}. The journal was kept.', outcome.detail),
      );
      break;
    case 'none':
      notifyInfo(deps, vscode.l10n.t('There is no conflicted stash to revert.'));
      break;
  }
  await refreshAfterChange(deps, [ context.root ]);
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
      reportConflictOffer(deps, context, outcome.conflictedPaths);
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
      if (outcome.recoveryPending === undefined) {
        notifyInfo(deps, vscode.l10n.t('Recovery completed.'));
      } else {
        offerBackupAccess(outcome.recoveryPending);
      }
      if (outcome.warning !== undefined) {
        void vscode.window.showWarningMessage(
          vscode.l10n.t('The stash was restored but could not be removed: {0}', outcome.warning),
        );
      }
      warnUnmigratedRenames(outcome.unmigratedRenames);
      informLocalPrevailed(outcome.localPrevailed);
      break;
  }
  await refreshAfterChange(deps, [ context.root ]);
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
  registerCommand(context, 'gitveil.revertConflictedStash', (...args) =>
    revertConflictedStash(deps, args));
};
