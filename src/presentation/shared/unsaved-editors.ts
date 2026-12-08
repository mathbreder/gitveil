import * as vscode from 'vscode';

import { type UnsavedEditorPort } from '../../application/ports/interaction';

import { isCaseInsensitivePlatform } from './repository-identity';
import { relativeInsideRoot } from './repository-matching';

export class OpenEditorsSnapshot implements UnsavedEditorPort {
  public listDirtyFiles(root: string): readonly string[] {
    const relatives: string[] = [];
    const caseInsensitive = isCaseInsensitivePlatform();
    for (const document of vscode.workspace.textDocuments) {
      if (!document.isDirty || document.uri.scheme !== 'file') {
        continue;
      }
      const relative = relativeInsideRoot(root, document.uri.fsPath, caseInsensitive);
      if (relative !== undefined) {
        relatives.push(relative);
      }
    }

    return relatives;
  }
}
