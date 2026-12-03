import * as vscode from 'vscode';

import { type FilterStatus } from '../../domain/filter-entry';

export type StatusPresentation = {
  readonly icon: string;
  readonly color: string | undefined;
  readonly label: string;
};

export const entryStatusPresentation = (
  status: FilterStatus,
  managedByExtension: boolean,
): StatusPresentation => {
  if (!managedByExtension && status === 'active') {
    return {
      icon: 'plug',
      color: 'charts.purple',
      label: vscode.l10n.t('Applied in Git but not managed by GitVeil'),
    };
  }
  switch (status) {
    case 'active':
      return { icon: 'eye-closed', color: 'testing.iconPassed', label: vscode.l10n.t('Active') };
    case 'suspended':
      return {
        icon: 'debug-pause',
        color: 'disabledForeground',
        label: vscode.l10n.t('Suspended'),
      };
    case 'divergent':
      return {
        icon: 'warning',
        color: 'editorWarning.foreground',
        label: vscode.l10n.t(
          'Differs from the real Git state. GitVeil reapplies it automatically when it can.',
        ),
      };
    case 'missing':
      return {
        icon: 'file-x',
        color: 'errorForeground',
        label: vscode.l10n.t('File does not exist'),
      };
    case 'untracked':
      return {
        icon: 'question',
        color: 'errorForeground',
        label: vscode.l10n.t('File is not tracked by Git'),
      };
    case 'failed':
      return {
        icon: 'error',
        color: 'errorForeground',
        label: vscode.l10n.t('Failed to apply to Git'),
      };
    case 'recovery-pending':
      return {
        icon: 'history',
        color: 'editorWarning.foreground',
        label: vscode.l10n.t(
          'Local content is waiting for recovery. Use the pending recovery entry of this repository.',
        ),
      };
  }
};

export const statusDescription = (status: FilterStatus): string => {
  switch (status) {
    case 'active':
      return vscode.l10n.t('active');
    case 'suspended':
      return vscode.l10n.t('suspended');
    case 'divergent':
      return vscode.l10n.t('divergent');
    case 'missing':
      return vscode.l10n.t('missing');
    case 'untracked':
      return vscode.l10n.t('untracked');
    case 'failed':
      return vscode.l10n.t('error');
    case 'recovery-pending':
      return vscode.l10n.t('recovery pending');
  }
};
