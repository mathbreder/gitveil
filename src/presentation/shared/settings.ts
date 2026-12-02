import * as vscode from 'vscode';

import { FILTER_MECHANISMS, type FilterMechanism } from '../../domain/filter-entry';

export type GitVeilSettings = {
  readonly enabled: boolean;
  readonly confirmProtectedOperations: boolean;
  readonly autoRefresh: boolean;
  readonly showNotifications: boolean;
  readonly defaultFilterType: FilterMechanism;
  readonly restoreFiltersAfterOperation: boolean;
  readonly showExternalFlags: boolean;
};

const DEFAULT_MECHANISM: FilterMechanism = 'exclude';

const isMechanism = (value: unknown): value is FilterMechanism =>
  typeof value === 'string' && (FILTER_MECHANISMS as readonly string[]).includes(value);

export const readSettings = (): GitVeilSettings => {
  const configuration = vscode.workspace.getConfiguration('gitveil');
  const defaultFilterType = configuration.get<unknown>('defaultFilterType');

  return {
    enabled: configuration.get<boolean>('enabled', true),
    confirmProtectedOperations: configuration.get<boolean>('confirmProtectedOperations', true),
    autoRefresh: configuration.get<boolean>('autoRefresh', true),
    showNotifications: configuration.get<boolean>('showNotifications', true),
    defaultFilterType: isMechanism(defaultFilterType) ? defaultFilterType : DEFAULT_MECHANISM,
    restoreFiltersAfterOperation: configuration.get<boolean>('restoreFiltersAfterOperation', true),
    showExternalFlags: configuration.get<boolean>('showExternalFlags', true),
  };
};
