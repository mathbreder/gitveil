import * as vscode from 'vscode';

import { type RecoveryPending } from '../../application/usecases/protected-operation';

export const offerBackupAccess = (pending: RecoveryPending): void => {
  const openFolder = vscode.l10n.t('Open backup folder');
  void vscode.window
    .showWarningMessage(
      vscode.l10n.t(
        'Some local content could not be restored automatically and was kept in a backup: {0}',
        pending.paths.slice(0, 5).join(', '),
      ),
      openFolder,
    )
    .then((choice) => {
      if (choice === openFolder) {
        void vscode.commands.executeCommand(
          'revealFileInOS',
          vscode.Uri.file(pending.backupDirectory),
        );
      }
    });
};
