import { join } from 'node:path';

import * as vscode from 'vscode';

import { type FilterEntry, type FilterMechanism } from '../../domain/filter-entry';
import { targetLabel } from '../../domain/filter-target';
import { operationTitle } from '../shared/messages';
import {
  isCaseInsensitivePlatform,
  pathBasename,
  repositoryIdentityKey,
} from '../shared/repository-identity';

import {
  countProblems,
  type EntryNode,
  type ExternalNode,
  type FolderNode,
  type MessageNode,
  type PlaceholderNode,
  type RecoveryActionNode,
  type RecoveryNode,
  type RepositoryNode,
  type TreeNode,
} from './tree-model';
import { entryStatusPresentation, statusDescription } from './tree-status';

export const HIDDEN_FILES_VIEW_ID = 'gitveil.hiddenFiles';

const repoScopedId = (
  root: string,
  kind: string,
  suffix: string,
  caseInsensitive: boolean,
): string => `${kind}:${repositoryIdentityKey(root, caseInsensitive)}:${suffix}`;

const recoveryActionId = (node: RecoveryActionNode, caseInsensitive: boolean): string => {
  const txId = node.repository.snapshot.recovery?.transactionId ?? 'pending';

  return repoScopedId(
    node.repository.context.root,
    'recovery-action',
    `${txId}:${node.action}`,
    caseInsensitive,
  );
};

const statusNodeId = (
  node: MessageNode | PlaceholderNode,
): string =>
  node.kind === 'placeholder'
    ? `placeholder:${node.id ?? node.text}`
    : `message:${node.id ?? `${node.tone}:${node.text}`}`;

export const treeItemId = (
  node: TreeNode,
  caseInsensitive: boolean = isCaseInsensitivePlatform(),
): string => {
  switch (node.kind) {
    case 'repository':
      return `repo:${repositoryIdentityKey(node.context.root, caseInsensitive)}`;
    case 'entry':
      return repoScopedId(node.context.root, 'entry', node.inspected.entry.id, caseInsensitive);
    case 'folder':
      return repoScopedId(node.context.root, 'folder', node.path, caseInsensitive);
    case 'external':
      return repoScopedId(
        node.context.root,
        'external',
        `${node.mechanism}:${node.rawValue}`,
        caseInsensitive,
      );
    case 'recovery':
      return repoScopedId(
        node.repository.context.root,
        'recovery',
        node.recovery.transactionId,
        caseInsensitive,
      );
    case 'recovery-action':
      return recoveryActionId(node, caseInsensitive);
    case 'placeholder':
    case 'message':
      return statusNodeId(node);
  }
};

export const mechanismTitle = (mechanism: FilterMechanism): string => {
  switch (mechanism) {
    case 'exclude':
      return vscode.l10n.t('Exclude');
    case 'skip-worktree':
      return vscode.l10n.t('Skip Worktree');
    case 'assume-unchanged':
      return vscode.l10n.t('Assume Unchanged');
  }
};

export const mechanismTooltip = (mechanism: FilterMechanism): string => {
  switch (mechanism) {
    case 'exclude':
      return vscode.l10n.t(
        'Local ignore rules in .git/info/exclude. Does not affect files already tracked by Git.',
      );
    case 'skip-worktree':
      return vscode.l10n.t(
        'git update-index --skip-worktree: Git ignores local changes to this tracked file.',
      );
    case 'assume-unchanged':
      return vscode.l10n.t(
        'git update-index --assume-unchanged: a performance hint for Git, not a reliable protection against overwrites.',
      );
  }
};

export const mechanismSummary = (entry: FilterEntry): string =>
  entry.target.kind === 'directory' && entry.ownedPaths.length > 0
    ? vscode.l10n.t('{0} + {1} ({2} tracked)', mechanismTitle(entry.mechanism), mechanismTitle('skip-worktree'), entry.ownedPaths.length)
    : mechanismTitle(entry.mechanism);

export const hiddenFilesDescription = (): string =>
  vscode.l10n.t(
    'Files kept out of version control on this machine. GitVeil chooses how to hide each one. Pull and checkout run protected.',
  );

const repositoryItem = (node: RepositoryNode): vscode.TreeItem => {
  const item = new vscode.TreeItem(
    node.displayLabel ?? pathBasename(node.context.root),
    vscode.TreeItemCollapsibleState.Expanded,
  );
  item.id = treeItemId(node);
  const enabled = node.snapshot.enabled;
  const problems = countProblems(node.snapshot);
  item.description = enabled ? vscode.l10n.t('filters active') : vscode.l10n.t('filters suspended');
  item.tooltip = new vscode.MarkdownString(
    `**${node.context.root}**\n\n${enabled ? vscode.l10n.t('Filters are active.') : vscode.l10n.t('Filters are suspended. The configuration was kept.')}${problems > 0 ? `\n\n${vscode.l10n.t('{0} item(s) need attention.', problems)}` : ''}`,
  );
  item.iconPath = new vscode.ThemeIcon(
    enabled ? 'eye-closed' : 'debug-pause',
    enabled
      ? new vscode.ThemeColor('testing.iconPassed')
      : new vscode.ThemeColor('disabledForeground'),
  );
  item.contextValue = enabled ? 'gitveil.repository.enabled' : 'gitveil.repository.suspended';

  return item;
};

const entryItem = (node: EntryNode): vscode.TreeItem => {
  const { inspected, context } = node;
  const presentation = entryStatusPresentation(inspected.status, inspected.managedByExtension);
  const label = node.label;
  const fullPath = targetLabel(inspected.entry.target);
  const isFolder = inspected.entry.target.kind === 'directory';
  const item = new vscode.TreeItem(
    label,
    isFolder ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
  );
  item.id = treeItemId(node);
  item.description = `${statusDescription(inspected.status)} · ${mechanismSummary(inspected.entry)}`;
  const lines = [ `**${fullPath}**`, presentation.label, mechanismTooltip(inspected.entry.mechanism) ];
  if (inspected.entry.lastError !== undefined) {
    lines.push(vscode.l10n.t('Last error: {0}', inspected.entry.lastError));
  }
  item.tooltip = new vscode.MarkdownString(lines.join('\n\n'));
  item.iconPath = new vscode.ThemeIcon(
    isFolder ? 'folder' : presentation.icon,
    presentation.color === undefined ? undefined : new vscode.ThemeColor(presentation.color),
  );
  if (inspected.entry.target.kind === 'file') {
    item.resourceUri = vscode.Uri.file(join(context.root, inspected.entry.target.path));
  }
  item.contextValue = isFolder
    ? `gitveil.entry.folder.${inspected.status}`
    : `gitveil.entry.${inspected.status}`;

  return item;
};

const folderItem = (node: FolderNode): vscode.TreeItem => {
  const item = new vscode.TreeItem(node.name, vscode.TreeItemCollapsibleState.Expanded);
  item.id = treeItemId(node);
  item.tooltip = node.path;
  item.iconPath = new vscode.ThemeIcon('folder');
  item.contextValue = 'gitveil.folder';

  return item;
};

const externalItem = (node: ExternalNode): vscode.TreeItem => {
  const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
  item.id = treeItemId(node);
  item.description = vscode.l10n.t('external');
  item.tooltip = vscode.l10n.t(
    'Created outside GitVeil. It is shown for information only and is never removed by GitVeil.',
  );
  item.iconPath = new vscode.ThemeIcon('plug', new vscode.ThemeColor('charts.purple'));
  item.contextValue = 'gitveil.external';

  return item;
};

const MESSAGE_ICONS: Readonly<Record<MessageNode['tone'], string>> = {
  error: 'error',
  info: 'info',
  warning: 'warning',
};

const messageItem = (node: MessageNode): vscode.TreeItem => {
  const item = new vscode.TreeItem(node.text, vscode.TreeItemCollapsibleState.None);
  item.id = treeItemId(node);
  item.iconPath = new vscode.ThemeIcon(MESSAGE_ICONS[node.tone]);
  item.contextValue = 'gitveil.message';

  return item;
};

const recoveryItem = (node: RecoveryNode): vscode.TreeItem => {
  const { recovery } = node;
  const count = recovery.affectedPaths.length;
  const item = new vscode.TreeItem(
    vscode.l10n.t('Pending recovery'),
    vscode.TreeItemCollapsibleState.Expanded,
  );
  item.id = treeItemId(node);
  item.description = `${operationTitle(recovery.operation)} · ${vscode.l10n.t('{0} file(s)', count)}`;
  item.tooltip = [
    `${vscode.l10n.t('Transaction')}: ${recovery.transactionId}`,
    `${vscode.l10n.t('Affected paths')}: ${recovery.affectedPaths.join(', ')}`,
  ].join('\n');
  item.iconPath = new vscode.ThemeIcon('history', new vscode.ThemeColor('editorWarning.foreground'));
  item.contextValue = 'gitveil.recovery';

  return item;
};

const actionItem = (
  label: string,
  icon: string,
  command: vscode.Command,
): vscode.TreeItem => {
  const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
  item.iconPath = new vscode.ThemeIcon(icon);
  item.command = { ...command, title: label };
  item.contextValue = 'gitveil.recovery.action';

  return item;
};

const recoveryActionItem = (node: RecoveryActionNode): vscode.TreeItem => {
  const item = (() => {
    switch (node.action) {
      case 'recover':
        return actionItem(
          vscode.l10n.t('Recover local content'),
          'history',
          { command: 'gitveil.recoverTransaction', title: '', arguments: [ node.repository ] },
        );
      case 'revert':
        return actionItem(
          vscode.l10n.t('Revert stash application'),
          'discard',
          { command: 'gitveil.revertConflictedStash', title: '', arguments: [ node.repository ] },
        );
      case 'backup':
        return actionItem(
          vscode.l10n.t('Open backup folder'),
          'folder-opened',
          {
            command: 'revealFileInOS',
            title: '',
            arguments: [ vscode.Uri.file(node.backupDirectory ?? '') ],
          },
        );
    }
  })();
  item.id = treeItemId(node);

  return item;
};

const placeholderItem = (node: PlaceholderNode): vscode.TreeItem => {
  const item = new vscode.TreeItem(node.text, vscode.TreeItemCollapsibleState.None);
  item.id = treeItemId(node);
  item.iconPath = new vscode.ThemeIcon('file');

  return item;
};

export const toTreeItem = (node: TreeNode): vscode.TreeItem => {
  switch (node.kind) {
    case 'repository':
      return repositoryItem(node);
    case 'entry':
      return entryItem(node);
    case 'external':
      return externalItem(node);
    case 'folder':
      return folderItem(node);
    case 'message':
      return messageItem(node);
    case 'placeholder':
      return placeholderItem(node);
    case 'recovery':
      return recoveryItem(node);
    case 'recovery-action':
      return recoveryActionItem(node);
  }
};
