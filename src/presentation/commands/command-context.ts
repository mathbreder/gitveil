import { join } from 'node:path';

import * as vscode from 'vscode';

import { type RepositoryContext } from '../../application/types';
import { type GitVeilServices } from '../../composition/container';
import {
  createDirectoryTarget,
  createFileTarget,
  type FilterTarget,
} from '../../domain/filter-target';
import { findOwningRepository, relativeInsideRoot } from '../shared/repository-matching';
import { type GitVeilSettings } from '../shared/settings';
import { resolveFsPaths } from '../shared/target-resolver';
import { type FiltersTreeProvider } from '../tree/filters-tree-provider';
import { type EntryNode, type RepositoryNode } from '../tree/tree-model';

export type CommandDeps = {
  readonly services: GitVeilServices;
  readonly tree: FiltersTreeProvider;
  readonly settings: () => GitVeilSettings;
  readonly log: (message: string) => void;
};

export type ResolvedTarget = {
  readonly context: RepositoryContext;
  readonly target: FilterTarget;
  readonly fsPath: string;
};

export type ResolutionSummary = {
  readonly targets: readonly ResolvedTarget[];
  readonly outsideRepositories: number;
  readonly invalid: number;
};

export const CASE_INSENSITIVE = process.platform === 'win32';

export const isEntryNode = (value: unknown): value is EntryNode =>
  typeof value === 'object' && value !== null && 'kind' in value && value.kind === 'entry';

export const ensureRepositoriesLoaded = async (
  deps: CommandDeps,
): Promise<readonly RepositoryNode[]> => {
  if (deps.tree.repositoryNodes().length === 0) {
    await deps.tree.refresh();
  }

  return deps.tree.repositoryNodes();
};

const isDirectoryPath = async (fsPath: string): Promise<boolean> => {
  try {
    const stat = await vscode.workspace.fs.stat(vscode.Uri.file(fsPath));

    return (stat.type & vscode.FileType.Directory) !== 0;
  } catch {
    return false;
  }
};

const classifyTarget = async (
  fsPath: string,
  relative: string,
): Promise<FilterTarget | undefined> => {
  const isDirectory = await isDirectoryPath(fsPath);
  const parsed = isDirectory ? createDirectoryTarget(relative) : createFileTarget(relative);

  return parsed.ok ? parsed.value : undefined;
};

export const resolveArguments = async (
  deps: CommandDeps,
  args: readonly unknown[],
): Promise<ResolutionSummary> => {
  const fsPaths = resolveFsPaths(args);
  const repositories = await ensureRepositoriesLoaded(deps);
  const roots = repositories.map((node) => ({ root: node.context.root, node }));
  const targets: ResolvedTarget[] = [];
  let outsideRepositories = 0;
  let invalid = 0;
  for (const fsPath of fsPaths) {
    const owner = findOwningRepository(fsPath, roots, CASE_INSENSITIVE);
    const relative =
      owner === undefined ? undefined : relativeInsideRoot(owner.root, fsPath, CASE_INSENSITIVE);
    if (owner === undefined || relative === undefined) {
      outsideRepositories += 1;
      continue;
    }
    const target = await classifyTarget(fsPath, relative);
    if (target === undefined) {
      invalid += 1;
      continue;
    }
    targets.push({ context: owner.node.context, target, fsPath });
  }

  return { targets, outsideRepositories, invalid };
};

export const pickRepository = async (
  deps: CommandDeps,
  placeholder: string,
): Promise<RepositoryContext | undefined> => {
  const repositories = await ensureRepositoriesLoaded(deps);
  if (repositories.length === 0) {
    return undefined;
  }
  if (repositories.length === 1) {
    return repositories[0]?.context;
  }
  const picked = await vscode.window.showQuickPick(
    repositories.map((node) => ({
      label: node.context.root.split('/').at(-1) ?? node.context.root,
      description: node.context.root,
      context: node.context,
    })),
    { placeHolder: placeholder },
  );

  return picked?.context;
};

export const refreshAfterChange = async (deps: CommandDeps): Promise<void> => {
  try {
    await vscode.commands.executeCommand('git.refresh');
  } catch {
    // Git extension unavailable: the GitVeil tree is still refreshed below.
  }
  await deps.tree.refresh();
};

export const notifyInfo = (deps: CommandDeps, message: string): void => {
  if (deps.settings().showNotifications) {
    void vscode.window.showInformationMessage(message);
  }
};

export const notifyError = (message: string): void => {
  void vscode.window.showErrorMessage(message);
};

export const absolutePathOf = (context: RepositoryContext, relativePath: string): string =>
  join(context.root, ...relativePath.split('/'));

export const withOperationProgress = async <T>(title: string, task: () => Promise<T>): Promise<T> =>
  vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title, cancellable: false },
    task,
  );
