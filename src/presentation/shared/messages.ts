import * as vscode from 'vscode';

import { type UseCaseFailure, type UseCaseFailureCode } from '../../application/usecases/failures';
import {
  type BlockedReason,
  type FailureReason,
} from '../../application/usecases/protected-operation';

type DetailFormatter = (detail: string) => string;

const USE_CASE_MESSAGES: Readonly<Record<UseCaseFailureCode, DetailFormatter>> = {
  'duplicate-entry': (detail) => vscode.l10n.t('This path or pattern is already registered: {0}', detail),
  'entry-not-found': () => vscode.l10n.t('The filter entry no longer exists.'),
  'not-tracked': (detail) =>
    vscode.l10n.t(
      '"{0}" is not tracked by Git. Skip Worktree and Assume Unchanged only apply to tracked files.',
      detail,
    ),
  'unsupported-mechanism': () => vscode.l10n.t('This mechanism only accepts tracked files.'),
  'invalid-path': () =>
    vscode.l10n.t('Invalid path. Use a path relative to the repository root, outside .git.'),
  'invalid-pattern': () => vscode.l10n.t('Invalid pattern. Enter a single line that is not empty.'),
  'invalid-transition': (detail) => vscode.l10n.t('Internal transaction error: {0}', detail),
  'git-failed': (detail) => vscode.l10n.t('Git reported an error: {0}', detail),
  'permission-denied': (detail) =>
    vscode.l10n.t('Permission denied while accessing the repository: {0}', detail),
  'not-a-repository': () => vscode.l10n.t('The folder is not a Git repository.'),
  'transaction-pending': () =>
    vscode.l10n.t('A protected operation was interrupted. Recover it before running another one.'),
  'operation-in-progress': (detail) =>
    vscode.l10n.t('A Git operation is in progress ({0}). Finish or abort it first.', detail),
  'conflicts-present': (detail) => vscode.l10n.t('There are unresolved conflicts in: {0}', detail),
  'backup-failed': (detail) =>
    vscode.l10n.t('Could not back up the protected files. Nothing was changed. {0}', detail),
  'nothing-to-do': () => vscode.l10n.t('Nothing to do.'),
  conflict: (detail) => vscode.l10n.t('Conflict: {0}', detail),
};

export const useCaseFailureMessage = (failure: UseCaseFailure): string =>
  USE_CASE_MESSAGES[failure.code](failure.detail);

const BLOCKED_MESSAGES: Readonly<Record<BlockedReason, DetailFormatter>> = {
  'transaction-pending': () =>
    vscode.l10n.t('A protected operation was interrupted. Recover it before running another one.'),
  'operation-in-progress': (detail) =>
    vscode.l10n.t('A Git operation is in progress ({0}). Finish or abort it first.', detail),
  'conflicts-present': (detail) => vscode.l10n.t('There are unresolved conflicts in: {0}', detail),
};

export const blockedMessage = (reason: BlockedReason, detail: string): string =>
  BLOCKED_MESSAGES[reason](detail);

const FAILURE_MESSAGES: Readonly<Record<FailureReason, DetailFormatter>> = {
  'backup-failed': (detail) =>
    vscode.l10n.t('Could not back up the protected files. Nothing was changed. {0}', detail),
  'git-failed': (detail) => vscode.l10n.t('Git reported an error: {0}', detail),
  'operation-failed': (detail) => vscode.l10n.t('The Git operation failed: {0}', detail),
  'stash-conflict': () =>
    vscode.l10n.t(
      'Your stashed changes conflict with the new state. The stash was kept; resolve the conflicts and run "Recover interrupted operation".',
    ),
  'recovery-required': (detail) =>
    vscode.l10n.t(
      'The operation stopped midway. Run "Recover interrupted operation" to restore your changes. {0}',
      detail,
    ),
};

export const failureReasonMessage = (reason: FailureReason, detail: string): string =>
  FAILURE_MESSAGES[reason](detail);
