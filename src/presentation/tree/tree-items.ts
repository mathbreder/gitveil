import { basename, join } from 'node:path';

import * as vscode from 'vscode';

import { type FilterMechanism } from '../../domain/filter-entry';
import { targetLabel } from '../../domain/filter-target';

import {
  countProblems,
  type EntryNode,
  type ExternalNode,
  type MessageNode,
  type RepositoryNode,
  type TreeNode,
} from './tree-model';
import { entryStatusPresentation, statusDescription } from './tree-status';

export const VIEW_IDS: Readonly<Record<FilterMechanism, string>> = {
  exclude: 'gitveil.exclude',
  'skip-worktree': 'gitveil.skipWorktree',
  'assume-unchanged': 'gitveil.assumeUnchanged',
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

export const mechanismDescription = (mechanism: FilterMechanism): string => {
  switch (mechanism) {
    case 'exclude':
      return vscode.l10n.t(
        'Local ignore rules in .git/info/exclude, like a .gitignore that stays on this machine. They do not affect files already tracked by Git.',
      );
    case 'skip-worktree':
      return vscode.l10n.t(
        'Git ignores local changes to tracked files. Use it for local settings you never commit. If the same file changes upstream, pull or checkout can fail.',
      );
    case 'assume-unchanged':
      return vscode.l10n.t(
        'Optimization hint for Git only. It is not protection: pull or checkout may overwrite the file without warning.',
      );
  }
};

const repositoryItem = (node: RepositoryNode): vscode.TreeItem => {
  const item = new vscode.TreeItem(
    basename(node.context.root),
    vscode.TreeItemCollapsibleState.Expanded,
  );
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
  const label = targetLabel(inspected.entry.target);
  const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
  item.description = `${statusDescription(inspected.status)} · ${mechanismTitle(inspected.entry.mechanism)}`;
  const lines = [ `**${label}**`, presentation.label, mechanismTooltip(inspected.entry.mechanism) ];
  if (inspected.entry.lastError !== undefined) {
    lines.push(vscode.l10n.t('Last error: {0}', inspected.entry.lastError));
  }
  item.tooltip = new vscode.MarkdownString(lines.join('\n\n'));
  item.iconPath = new vscode.ThemeIcon(
    presentation.icon,
    presentation.color === undefined ? undefined : new vscode.ThemeColor(presentation.color),
  );
  if (inspected.entry.target.kind === 'file') {
    item.resourceUri = vscode.Uri.file(join(context.root, inspected.entry.target.path));
  }
  item.contextValue = `gitveil.entry.${inspected.status}`;

  return item;
};

const externalItem = (node: ExternalNode): vscode.TreeItem => {
  const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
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
  item.iconPath = new vscode.ThemeIcon(MESSAGE_ICONS[node.tone]);
  item.contextValue = 'gitveil.message';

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
    case 'message':
      return messageItem(node);
  }
};
