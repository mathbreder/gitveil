import * as vscode from 'vscode';

import { type UnsavedEditorPort } from '../../application/ports/interaction';

import { relativeInsideRoot } from './repository-matching';

const CASE_INSENSITIVE_FILE_SYSTEM = process.platform === 'win32';

export class OpenEditorsSnapshot implements UnsavedEditorPort {
  public listDirtyFiles(root: string): readonly string[] {
    const relatives: string[] = [];
    for (const document of vscode.workspace.textDocuments) {
      if (!document.isDirty || document.uri.scheme !== 'file') {
        continue;
      }
      const relative = relativeInsideRoot(root, document.uri.fsPath, CASE_INSENSITIVE_FILE_SYSTEM);
      if (relative !== undefined) {
        relatives.push(relative);
      }
    }

    return relatives;
  }
}
