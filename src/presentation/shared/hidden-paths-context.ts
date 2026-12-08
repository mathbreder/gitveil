import { join } from 'node:path';

import * as vscode from 'vscode';

import { type GitInspectionPort } from '../../application/ports/git';
import { candidatePaths, withAncestorDirectories } from '../../domain/candidate-paths';
import { hiddenPathsFor } from '../tree/hidden-paths';
import { type RepositoryNode } from '../tree/tree-model';

import { mapWithConcurrency } from './concurrency';

export const HIDDEN_PATHS_CONTEXT = 'gitveil.hiddenPaths';
export const CANDIDATE_PATHS_CONTEXT = 'gitveil.candidatePaths';

export type PublishMenuContextOptions = {
  readonly onError?: (root: string, error: unknown) => void;
};

export type PublishMenuContextResult = {
  readonly hiddenPaths: readonly string[];
  readonly candidatePaths: readonly string[];
  readonly failedRoots: readonly string[];
};

type RepoContextOutcome =
  | {
    readonly candidates: readonly string[];
    readonly hidden: readonly string[];
    readonly ok: true;
  }
  | { readonly error: unknown; readonly ok: false; readonly root: string };

const CONTEXT_CONCURRENCY = 6;

const toUriPath = (path: string): string => vscode.Uri.file(path).fsPath;

const collectNodeContext = async (
  inspection: GitInspectionPort,
  node: RepositoryNode,
): Promise<RepoContextOutcome> => {
  const root = node.context.root;
  try {
    const flags = await inspection.readIndexFlags(root);
    const visiblePaths = await inspection.listVisiblePaths(root);
    const hidden = hiddenPathsFor(node, [ ...flags.keys() ]).map(toUriPath);
    const visible = candidatePaths(visiblePaths, flags);
    const candidates = withAncestorDirectories(visible).map((path) =>
      toUriPath(join(root, path)));

    return { ok: true, hidden, candidates };
  } catch (error) {
    return { ok: false, root, error };
  }
};

export const publishMenuContext = async (
  inspection: GitInspectionPort,
  nodes: readonly RepositoryNode[],
  options?: PublishMenuContextOptions,
): Promise<PublishMenuContextResult> => {
  const outcomes = await mapWithConcurrency(nodes, CONTEXT_CONCURRENCY, (node) =>
    collectNodeContext(inspection, node));

  const hidden = new Set<string>();
  const candidates = new Set<string>();
  const failedRoots: string[] = [];

  for (const outcome of outcomes) {
    if (!outcome.ok) {
      failedRoots.push(outcome.root);
      options?.onError?.(outcome.root, outcome.error);
      continue;
    }
    for (const item of outcome.hidden) {
      hidden.add(item);
    }
    for (const item of outcome.candidates) {
      candidates.add(item);
    }
  }

  const hiddenPaths = [ ...hidden ];
  const candidatePathList = [ ...candidates ];
  await vscode.commands.executeCommand('setContext', HIDDEN_PATHS_CONTEXT, hiddenPaths);
  await vscode.commands.executeCommand('setContext', CANDIDATE_PATHS_CONTEXT, candidatePathList);

  return {
    hiddenPaths,
    candidatePaths: candidatePathList,
    failedRoots,
  };
};
