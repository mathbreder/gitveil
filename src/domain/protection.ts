import { type RelativePath } from './relative-path';

export const PROTECTED_OPERATION_KINDS = [ 'pull', 'checkout', 'switch-branch' ] as const;

export type ProtectedOperation =
  | { readonly kind: 'checkout'; readonly ref: string }
  | { readonly kind: 'pull' }
  | { readonly kind: 'switch-branch'; readonly branch: string };

export const RISK_REASONS = [
  'hidden-modification',
  'unstaged-change',
  'staged-change',
  'untracked-file',
  'ignored-file',
  'unsaved-editor',
  'missing-file',
] as const;

export type RiskReason = (typeof RISK_REASONS)[number];

export type RiskItem = {
  readonly path: RelativePath;
  readonly reasons: readonly RiskReason[];
};

export const IN_PROGRESS_OPERATIONS = [ 'merge', 'rebase', 'cherry-pick', 'revert' ] as const;

export type InProgressOperation = (typeof IN_PROGRESS_OPERATIONS)[number];

export type ProtectionAssessment = {
  readonly inProgress: readonly InProgressOperation[];
  readonly conflictedPaths: readonly string[];
  readonly risks: readonly RiskItem[];
};

export const requiresDecision = (assessment: ProtectionAssessment): boolean =>
  assessment.risks.length > 0;

export const canProceed = (assessment: ProtectionAssessment): boolean =>
  assessment.inProgress.length === 0 && assessment.conflictedPaths.length === 0;
