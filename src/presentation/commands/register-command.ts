import * as vscode from 'vscode';

import { errorText } from '../shared/errors';

export const registerCommand = (
  context: vscode.ExtensionContext,
  commandId: string,
  handler: (...args: unknown[]) => Promise<void> | void,
): void => {
  const disposable = vscode.commands.registerCommand(commandId, async (...args: unknown[]) => {
    try {
      await handler(...args);
    } catch (error) {
      void vscode.window.showErrorMessage(
        vscode.l10n.t('GitVeil could not complete the action: {0}', errorText(error)),
      );
    }
  });
  context.subscriptions.push(disposable);
};
