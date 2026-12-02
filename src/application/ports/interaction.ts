import { type ProtectedOperation, type ProtectionAssessment } from '../../domain/protection';
import { type ProtectedDecision } from '../types';

export type UnsavedEditorPort = {
  listDirtyFiles(root: string): readonly string[];
};

export type ProtectionDecisionPort = {
  chooseStrategy(
    operation: ProtectedOperation,
    assessment: ProtectionAssessment,
  ): Promise<ProtectedDecision>;
  confirmContinueWithoutStash(
    operation: ProtectedOperation,
    assessment: ProtectionAssessment,
  ): Promise<boolean>;
};

export type ClockPort = {
  nowIso(): string;
};

export type IdGeneratorPort = {
  next(): string;
};
