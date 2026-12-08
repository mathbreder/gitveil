import { dirname, join } from 'node:path';

import * as vscode from 'vscode';

import { type RepositoryLocation } from '../../application/ports/git';
import { type RepositoryContext } from '../../application/types';
import { type GitVeilServices } from '../../composition/container';
import {
  createDirectoryTarget,
  createFileTarget,
  type FilterTarget,
} from '../../domain/filter-target';
import { type NativeGitRefresher } from '../shared/native-git-refresh';
import {
  isCaseInsensitivePlatform,
  isPathInsideOrEqual,
  normalizePathSeparators,
  pathBasename,
  repositoryDisplayNames,
  repositoryIdentityKey,
  sameRepositoryRoot,
} from '../shared/repository-identity';
import { type RepositoryInventory } from '../shared/repository-manager';
import { findOwningRepositories, relativeInsideRoot } from '../shared/repository-matching';
import { type GitVeilSettings } from '../shared/settings';
import { resolveFsPaths } from '../shared/target-resolver';
import { type FiltersTreeProvider } from '../tree/filters-tree-provider';
import { type EntryNode, type RepositoryNode } from '../tree/tree-model';

export type CommandDeps = {
  readonly services: GitVeilServices;
  readonly tree: FiltersTreeProvider;
  readonly repositories: RepositoryInventory;
  readonly nativeRefresh?: NativeGitRefresher;
  readonly settings: () => GitVeilSettings;
  readonly log: (message: string) => void;
  readonly caseInsensitive?: boolean;
};

export type ResolvedTarget = {
  readonly context: RepositoryContext;
  readonly target: FilterTarget;
  readonly fsPath: string;
};

export type RejectedTargetReason =
  | 'ambiguous-owner'
  | 'invalid-target'
  | 'outside-repository'
  | 'outside-workspace'
  | 'removed-repository';

export type RejectedTarget = {
  readonly fsPath: string;
  readonly reason: RejectedTargetReason;
};

export type ResolutionSummary = {
  readonly targets: readonly ResolvedTarget[];
  readonly rejected: readonly RejectedTarget[];
  readonly outsideRepositories: number;
  readonly invalid: number;
};

export const CASE_INSENSITIVE = isCaseInsensitivePlatform();

export const isEntryNode = (value: unknown): value is EntryNode =>
  typeof value === 'object' && value !== null && 'kind' in value && value.kind === 'entry';

const sortedKeys = (roots: readonly string[], caseInsensitive: boolean): string[] =>
  roots.map((root) => repositoryIdentityKey(root, caseInsensitive)).sort();

const sameInventory = (
  cached: readonly RepositoryNode[],
  live: readonly RepositoryLocation[],
  caseInsensitive: boolean,
): boolean => {
  const cachedKeys = sortedKeys(cached.map((node) => node.context.root), caseInsensitive);
  const liveKeys = sortedKeys(live.map((location) => location.root), caseInsensitive);

  return (
    cachedKeys.length === liveKeys.length
    && cachedKeys.every((key, index) => key === liveKeys[index])
  );
};

export const ensureRepositoriesLoaded = async (
  deps: CommandDeps,
): Promise<readonly RepositoryNode[]> => {
  const caseInsensitive = deps.caseInsensitive ?? CASE_INSENSITIVE;
  const live = await deps.repositories.discover();
  const cached = deps.tree.repositoryNodes();
  if (!deps.tree.hasLoaded() || !sameInventory(cached, live, caseInsensitive)) {
    await deps.tree.refresh();
  }

  return deps.tree.repositoryNodes();
};

const statPath = async (fsPath: string): Promise<vscode.FileStat | undefined> => {
  try {
    return await vscode.workspace.fs.stat(vscode.Uri.file(fsPath));
  } catch {
    return undefined;
  }
};

const isDirectoryPath = async (fsPath: string): Promise<boolean> => {
  const stat = await statPath(fsPath);

  return stat !== undefined && (stat.type & vscode.FileType.Directory) !== 0;
};

const isInsideAllowedBoundary = (
  fsPath: string,
  boundaries: readonly string[],
  caseInsensitive: boolean,
): boolean =>
  boundaries.some((boundary) => isPathInsideOrEqual(boundary, fsPath, caseInsensitive));

const findProbeDirectory = async (
  fsPath: string,
  boundaries: readonly string[],
  caseInsensitive: boolean,
): Promise<string> => {
  if (await isDirectoryPath(fsPath)) {
    return fsPath;
  }
  const fallback = dirname(fsPath);
  let current = fallback;
  while (isInsideAllowedBoundary(current, boundaries, caseInsensitive)) {
    if (await isDirectoryPath(current)) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  return fallback;
};

const classifyTarget = async (
  fsPath: string,
  relative: string,
): Promise<FilterTarget | undefined> => {
  const isDirectory = await isDirectoryPath(fsPath);
  const parsed = isDirectory ? createDirectoryTarget(relative) : createFileTarget(relative);

  return parsed.ok ? parsed.value : undefined;
};

const hasOwnerConflict = (
  fsPath: string,
  verified: RepositoryLocation,
  live: readonly RepositoryLocation[],
  caseInsensitive: boolean,
): boolean => {
  const verifiedLength = normalizePathSeparators(verified.root).length;
  const owners = findOwningRepositories(fsPath, live, caseInsensitive);
  if (owners.some((owner) => normalizePathSeparators(owner.root).length > verifiedLength)) {
    return true;
  }
  const sameRoot = live.filter((repo) =>
    sameRepositoryRoot(repo.root, verified.root, caseInsensitive));

  return sameRoot.some(
    (repo) =>
      !sameRepositoryRoot(repo.gitDir, verified.gitDir, caseInsensitive),
  );
};

type SingleResolution =
  | { readonly ok: false; readonly rejected: RejectedTarget }
  | { readonly ok: true; readonly target: ResolvedTarget };

type ResolutionScope = {
  readonly live: readonly RepositoryLocation[];
  readonly workspaceFolders: readonly string[];
  readonly cachedRoots: readonly string[];
  readonly caseInsensitive: boolean;
};

const verifyResolvedTarget = async (
  fsPath: string,
  verified: RepositoryLocation,
  scope: ResolutionScope,
): Promise<SingleResolution> => {
  const verifiedAllowed =
    scope.live.some((repo) => sameRepositoryRoot(repo.root, verified.root, scope.caseInsensitive))
    || scope.workspaceFolders.some((folder) =>
      isPathInsideOrEqual(folder, verified.root, scope.caseInsensitive));
  if (!verifiedAllowed) {
    return { ok: false, rejected: { fsPath, reason: 'outside-workspace' } };
  }
  if (hasOwnerConflict(fsPath, verified, scope.live, scope.caseInsensitive)) {
    return { ok: false, rejected: { fsPath, reason: 'ambiguous-owner' } };
  }

  const relative = relativeInsideRoot(verified.root, fsPath, scope.caseInsensitive);
  if (relative === undefined) {
    const atRoot = sameRepositoryRoot(verified.root, fsPath, scope.caseInsensitive);
    const reason: RejectedTargetReason = atRoot ? 'invalid-target' : 'ambiguous-owner';

    return { ok: false, rejected: { fsPath, reason } };
  }
  const target = await classifyTarget(fsPath, relative);

  return target === undefined
    ? { ok: false, rejected: { fsPath, reason: 'invalid-target' } }
    : { ok: true, target: { context: verified, target, fsPath } };
};

const resolveSingleTarget = async (
  deps: CommandDeps,
  fsPath: string,
  scope: ResolutionScope,
): Promise<SingleResolution> => {
  const boundaries = [ ...scope.workspaceFolders, ...scope.live.map((location) => location.root) ];
  if (!isInsideAllowedBoundary(fsPath, boundaries, scope.caseInsensitive)) {
    const wasCached = isInsideAllowedBoundary(fsPath, scope.cachedRoots, scope.caseInsensitive);

    return {
      ok: false,
      rejected: { fsPath, reason: wasCached ? 'removed-repository' : 'outside-workspace' },
    };
  }

  const probeDir = await findProbeDirectory(fsPath, boundaries, scope.caseInsensitive);
  const resolved = await deps.services.inspection.resolveRepository(probeDir);
  if (!resolved.ok) {
    const reason: RejectedTargetReason =
      resolved.error.code === 'not-a-repository' ? 'outside-repository' : 'ambiguous-owner';

    return { ok: false, rejected: { fsPath, reason } };
  }

  return verifyResolvedTarget(fsPath, resolved.value, scope);
};

export const resolveArguments = async (
  deps: CommandDeps,
  args: readonly unknown[],
): Promise<ResolutionSummary> => {
  const caseInsensitive = deps.caseInsensitive ?? CASE_INSENSITIVE;
  const fsPaths = resolveFsPaths(args);
  const cachedRoots = deps.tree.repositoryNodes().map((node) => node.context.root);
  const live = await deps.repositories.discover();
  const workspaceFolders = deps.repositories.workspaceFolderPaths();

  const targets: ResolvedTarget[] = [];
  const rejected: RejectedTarget[] = [];

  for (const fsPath of fsPaths) {
    const outcome = await resolveSingleTarget(deps, fsPath, {
      live,
      workspaceFolders,
      cachedRoots,
      caseInsensitive,
    });
    if (outcome.ok) {
      targets.push(outcome.target);
    } else {
      rejected.push(outcome.rejected);
    }
  }

  const outsideRepositories = rejected.filter(
    (item) =>
      item.reason === 'outside-workspace'
      || item.reason === 'outside-repository'
      || item.reason === 'removed-repository',
  ).length;
  const invalid = rejected.filter(
    (item) => item.reason === 'invalid-target' || item.reason === 'ambiguous-owner',
  ).length;

  return { targets, rejected, outsideRepositories, invalid };
};

export const pickRepository = async (
  deps: CommandDeps,
  placeholder: string,
): Promise<RepositoryContext | undefined> => {
  const caseInsensitive = deps.caseInsensitive ?? CASE_INSENSITIVE;
  const repositories = await ensureRepositoriesLoaded(deps);
  if (repositories.length === 0) {
    return undefined;
  }
  if (repositories.length === 1) {
    return repositories[0]?.context;
  }
  const names = repositoryDisplayNames(
    repositories.map((node) => node.context.root),
    caseInsensitive,
  );
  const picked = await vscode.window.showQuickPick(
    repositories.map((node) => {
      const key = repositoryIdentityKey(node.context.root, caseInsensitive);

      return {
        label: node.displayLabel ?? names.get(key) ?? pathBasename(node.context.root),
        description: normalizePathSeparators(node.context.root),
        context: node.context,
      };
    }),
    { placeHolder: placeholder },
  );

  return picked?.context;
};

export const refreshAfterChange = async (
  deps: CommandDeps,
  affectedRoots: readonly string[] = [],
): Promise<void> => {
  if (deps.nativeRefresh !== undefined) {
    await deps.nativeRefresh.refreshRepositories(affectedRoots);
  } else {
    try {
      await vscode.commands.executeCommand('git.refresh');
    } catch {
      // Git extension unavailable: the GitVeil tree is still refreshed below.
    }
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
