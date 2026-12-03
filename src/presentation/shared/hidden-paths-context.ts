import * as vscode from 'vscode';

import { type GitInspectionPort } from '../../application/ports/git';
import { hiddenPathsFor } from '../tree/hidden-paths';
import { type RepositoryNode } from '../tree/tree-model';

export const HIDDEN_PATHS_CONTEXT = 'gitveil.hiddenPaths';

export const publishHiddenPaths = async (
  inspection: GitInspectionPort,
  nodes: readonly RepositoryNode[],
): Promise<void> => {
  const paths = new Set<string>();
  for (const node of nodes) {
    const tracked = [ ...(await inspection.readIndexFlags(node.context.root)).keys() ];
    for (const path of hiddenPathsFor(node, tracked)) {
      paths.add(vscode.Uri.file(path).fsPath);
    }
  }
  await vscode.commands.executeCommand('setContext', HIDDEN_PATHS_CONTEXT, [ ...paths ]);
};
