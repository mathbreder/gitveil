import * as vscode from 'vscode';

import { type RepositoryContext } from '../../application/types';
import { errorText } from '../shared/errors';
import { blockedMessage, failureReasonMessage } from '../shared/messages';

import { offerBackupAccess } from './backup-notice';
import {
  type CommandDeps,
  notifyError,
  notifyInfo,
  refreshAfterChange,
} from './command-context';

const openConflictedFiles = async (root: string, paths: readonly string[]): Promise<void> => {
  for (const path of paths) {
    const document = await vscode.workspace.openTextDocument(
      vscode.Uri.joinPath(vscode.Uri.file(root), ...path.split('/')),
    );
    await vscode.window.showTextDocument(document, { preview: false });
  }
};

const recoverAndReport = async (
  deps: CommandDeps,
  context: RepositoryContext,
): Promise<readonly string[] | undefined> => {
  const outcome = await deps.services.recoverTransaction.execute(context);
  let stillConflicted: readonly string[] | undefined;
  switch (outcome.kind) {
    case 'conflicts':
      stillConflicted = outcome.conflictedPaths;
      break;
    case 'recovered':
      if (outcome.recoveryPending === undefined) {
        notifyInfo(deps, vscode.l10n.t('Your changes were restored and the stash was removed.'));
      } else {
        offerBackupAccess(outcome.recoveryPending);
      }
      if (outcome.warning !== undefined) {
        void vscode.window.showWarningMessage(
          vscode.l10n.t('The stash was restored but could not be removed: {0}', outcome.warning),
        );
      }
      break;
    case 'blocked':
      notifyError(blockedMessage(outcome.reason, outcome.detail));
      break;
    case 'failed':
      notifyError(
        vscode.l10n.t(
          'Recovery failed: {0}. The journal was kept for another attempt.',
          outcome.detail,
        ),
      );
      break;
    case 'none':
      notifyInfo(deps, vscode.l10n.t('There is no interrupted operation to recover.'));
      break;
  }
  await refreshAfterChange(deps, [ context.root ]);

  return stillConflicted;
};

const revertAndReport = async (
  deps: CommandDeps,
  context: RepositoryContext,
  reoffer: (paths: readonly string[]) => Promise<void>,
): Promise<void> => {
  const outcome = await deps.services.revertConflictedStash.execute(context);
  switch (outcome.kind) {
    case 'reverted': {
      const reapply = vscode.l10n.t('Reapply with GitVeil');
      const next = await vscode.window.showInformationMessage(
        vscode.l10n.t(
          'The stash was reverted and the veil is back on. The stash {0} is kept; protected operations stay blocked until you reapply it.',
          outcome.stashMarker,
        ),
        reapply,
      );
      if (next === reapply) {
        const stillConflicted = await recoverAndReport(deps, context);
        if (stillConflicted !== undefined) {
          await reoffer(stillConflicted);
        }
      } else {
        await refreshAfterChange(deps, [ context.root ]);
      }
      break;
    }
    case 'failed':
      notifyError(
        vscode.l10n.t('Could not revert the stash: {0}. The journal was kept.', outcome.detail),
      );
      await refreshAfterChange(deps, [ context.root ]);
      break;
    case 'none':
      notifyInfo(deps, vscode.l10n.t('There is no conflicted stash to revert.'));
      await refreshAfterChange(deps, [ context.root ]);
      break;
    case 'refused':
      notifyError(
        vscode.l10n.t(
          'These files changed after the conflict, so GitVeil did not revert them: {0}. Recover or resolve them manually.',
          outcome.paths.join(', '),
        ),
      );
      await refreshAfterChange(deps, [ context.root ]);
      break;
  }
};

export const offerConflictResolution = async (
  deps: CommandDeps,
  context: RepositoryContext,
  conflictedPaths: readonly string[],
): Promise<void> => {
  const resolve = vscode.l10n.t('Resolve conflicts');
  const revert = vscode.l10n.t('Revert stash');
  const choice = await vscode.window.showWarningMessage(
    failureReasonMessage('stash-conflict', conflictedPaths.join(', ')),
    resolve,
    revert,
  );
  if (choice === resolve) {
    await openConflictedFiles(context.root, conflictedPaths);
    const finish = vscode.l10n.t('Finish restore');
    const next = await vscode.window.showInformationMessage(
      vscode.l10n.t(
        'After resolving the conflicts, finish the restore. The stash is removed once its changes are applied.',
      ),
      finish,
    );
    if (next === finish) {
      const stillConflicted = await recoverAndReport(deps, context);
      if (stillConflicted !== undefined) {
        await offerConflictResolution(deps, context, stillConflicted);
      }
    }

    return;
  }
  if (choice !== revert) {
    return;
  }
  await revertAndReport(deps, context, (paths) => offerConflictResolution(deps, context, paths));
};

export const reportConflictOffer = (
  deps: CommandDeps,
  context: RepositoryContext,
  conflictedPaths: readonly string[],
): void => {
  offerConflictResolution(deps, context, conflictedPaths).catch((error: unknown) => {
    deps.log(`Stash conflict handler error: ${errorText(error)}`);
    notifyError(vscode.l10n.t('Could not handle the stash conflict: {0}', errorText(error)));
  });
};
