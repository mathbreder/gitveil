import * as vscode from 'vscode';

import { type ProtectionDecisionPort } from '../../application/ports/interaction';
import { type ProtectedDecision } from '../../application/types';
import {
  type ProtectedOperation,
  type ProtectionAssessment,
  type RiskReason,
} from '../../domain/protection';

import { type GitVeilSettings } from './settings';

const MAX_LISTED_PATHS = 12;

export const riskReasonLabel = (reason: RiskReason): string => {
  switch (reason) {
    case 'hidden-modification':
      return vscode.l10n.t('hidden by a flag');
    case 'unstaged-change':
      return vscode.l10n.t('unstaged change');
    case 'staged-change':
      return vscode.l10n.t('staged change');
    case 'untracked-file':
      return vscode.l10n.t('untracked file');
    case 'ignored-file':
      return vscode.l10n.t('ignored file');
    case 'unsaved-editor':
      return vscode.l10n.t('unsaved in editor');
    case 'missing-file':
      return vscode.l10n.t('deleted locally');
  }
};

export const formatRiskDetails = (assessment: ProtectionAssessment): string => {
  const lines = assessment.risks.slice(0, MAX_LISTED_PATHS).map((risk) => {
    const reasons = risk.reasons.map(riskReasonLabel).join(', ');

    return `• ${risk.path} (${reasons})`;
  });
  const hidden = assessment.risks.length - MAX_LISTED_PATHS;
  if (hidden > 0) {
    lines.push(vscode.l10n.t('… and {0} more.', hidden));
  }

  return lines.join('\n');
};

export const operationTitle = (operation: ProtectedOperation): string => {
  switch (operation.kind) {
    case 'pull':
      return vscode.l10n.t('Pull');
    case 'checkout':
      return vscode.l10n.t('Checkout {0}', operation.ref);
    case 'switch-branch':
      return vscode.l10n.t('Switch to branch {0}', operation.branch);
  }
};

export class VsCodeProtectionDialog implements ProtectionDecisionPort {
  constructor(private readonly settings: () => GitVeilSettings) {}

  public async chooseStrategy(
    operation: ProtectedOperation,
    assessment: ProtectionAssessment,
  ): Promise<ProtectedDecision> {
    const stash = vscode.l10n.t('1. Save changes temporarily (Stash)');
    const withoutStash = vscode.l10n.t('2. Continue without Stash');
    const message = vscode.l10n.t(
      'There are protected files with local changes. How do you want to continue?',
    );
    const detail = `${operationTitle(operation)}\n\n${formatRiskDetails(assessment)}`;
    const choice = await vscode.window.showWarningMessage(
      message,
      { modal: true, detail },
      stash,
      withoutStash,
    );
    if (choice === stash) {
      return 'stash';
    }
    if (choice === withoutStash) {
      return 'continue';
    }

    return 'cancel';
  }

  public async confirmContinueWithoutStash(
    operation: ProtectedOperation,
    assessment: ProtectionAssessment,
  ): Promise<boolean> {
    if (!this.settings().confirmProtectedOperations) {
      return true;
    }
    const proceed = vscode.l10n.t('Continue');
    const message = vscode.l10n.t(
      'Without a stash, Git may refuse the operation, modify files or require conflict resolution. Your changes are not discarded. Continue?',
    );
    const detail = `${operationTitle(operation)}\n\n${formatRiskDetails(assessment)}`;
    const choice = await vscode.window.showWarningMessage(
      message,
      { modal: true, detail },
      proceed,
    );

    return choice === proceed;
  }
}
