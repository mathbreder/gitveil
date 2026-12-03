import { join } from 'node:path';

import * as vscode from 'vscode';

import { type GitInspectionPort } from '../../application/ports/git';
import { candidatePaths, withAncestorDirectories } from '../../domain/candidate-paths';
import { hiddenPathsFor } from '../tree/hidden-paths';
import { type RepositoryNode } from '../tree/tree-model';

export const HIDDEN_PATHS_CONTEXT = 'gitveil.hiddenPaths';
export const CANDIDATE_PATHS_CONTEXT = 'gitveil.candidatePaths';

const toUriPath = (path: string): string => vscode.Uri.file(path).fsPath;

export const publishMenuContext = async (
  inspection: GitInspectionPort,
  nodes: readonly RepositoryNode[],
): Promise<void> => {
  const hidden = new Set<string>();
  const candidates = new Set<string>();
  for (const node of nodes) {
    const root = node.context.root;
    const flags = await inspection.readIndexFlags(root);
    for (const path of hiddenPathsFor(node, [ ...flags.keys() ])) {
      hidden.add(toUriPath(path));
    }
    const visible = candidatePaths(await inspection.listVisiblePaths(root), flags);
    for (const path of withAncestorDirectories(visible)) {
      candidates.add(toUriPath(join(root, path)));
    }
  }
  await vscode.commands.executeCommand('setContext', HIDDEN_PATHS_CONTEXT, [ ...hidden ]);
  await vscode.commands.executeCommand('setContext', CANDIDATE_PATHS_CONTEXT, [ ...candidates ]);
};
