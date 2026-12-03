import { type DomainFailure, domainFailure } from './errors';
import { type FilterMechanism } from './filter-entry';
import { type ProtectedOperation } from './protection';
import { type RelativePath } from './relative-path';
import { err, ok, type Result } from './result';

export const TRANSACTION_STAGES = [
  'started',
  'flags-released',
  'stashed',
  'operation-running',
  'operation-done',
  'stash-restored',
  'flags-restored',
  'completed',
  'needs-recovery',
] as const;

export type TransactionStage = (typeof TRANSACTION_STAGES)[number];

export type ReleasedFlag = {
  readonly path: RelativePath;
  readonly mechanism: Exclude<FilterMechanism, 'exclude'>;
};

export type Transaction = {
  readonly id: string;
  readonly operation: ProtectedOperation;
  readonly stage: TransactionStage;
  readonly startedAt: string;
  readonly releasedFlags: readonly ReleasedFlag[];
  readonly backupPaths: readonly string[];
  readonly baseHead?: string | undefined;
  readonly stashCommit?: string | undefined;
  readonly conflictedPaths: readonly string[];
  readonly conflictFingerprints?: Readonly<Record<string, string>> | undefined;
  readonly failure?: string | undefined;
};

export type TransactionPatch = Partial<
  Pick<
    Transaction,
    'conflictedPaths' | 'conflictFingerprints' | 'failure' | 'releasedFlags' | 'stashCommit'
  >
>;

const ALLOWED_TRANSITIONS: Readonly<Record<TransactionStage, readonly TransactionStage[]>> = {
  started: [ 'flags-released', 'operation-running', 'needs-recovery' ],
  'flags-released': [ 'stashed', 'flags-restored', 'operation-running', 'needs-recovery' ],
  stashed: [ 'operation-running', 'needs-recovery' ],
  'operation-running': [ 'operation-done', 'needs-recovery' ],
  'operation-done': [ 'stash-restored', 'flags-restored', 'completed', 'needs-recovery' ],
  'stash-restored': [ 'flags-restored', 'completed', 'needs-recovery' ],
  'flags-restored': [ 'operation-running', 'completed', 'needs-recovery' ],
  'needs-recovery': [ 'stash-restored', 'flags-restored', 'completed' ],
  completed: [],
};

export const stashMarkerFor = (transactionId: string): string => `gitveil:${transactionId}`;

export const createTransaction = (
  id: string,
  operation: ProtectedOperation,
  startedAt: string,
  backupPaths: readonly string[] = [],
  baseHead: string | undefined = undefined,
): Transaction => ({
  id,
  operation,
  stage: 'started',
  startedAt,
  releasedFlags: [],
  backupPaths,
  baseHead,
  conflictedPaths: [],
});

export const advanceTransaction = (
  transaction: Transaction,
  next: TransactionStage,
  patch: TransactionPatch = {},
): Result<Transaction, DomainFailure> => {
  if (!ALLOWED_TRANSITIONS[transaction.stage].includes(next)) {
    return err(domainFailure('invalid-transition', `${transaction.stage} -> ${next}`));
  }

  return ok({ ...transaction, ...patch, stage: next });
};

export const isRecoverable = (transaction: Transaction): boolean =>
  transaction.stage !== 'completed';

export const RECOVERY_ACTIONS = [ 'restore-flags', 'reapply-stash', 'discard-journal' ] as const;

export type RecoveryAction = (typeof RECOVERY_ACTIONS)[number];

export const recoveryActions = (transaction: Transaction): readonly RecoveryAction[] => {
  if (!isRecoverable(transaction)) {
    return [];
  }
  const actions: RecoveryAction[] = [];
  if (transaction.releasedFlags.length > 0 && transaction.stage !== 'flags-restored') {
    actions.push('restore-flags');
  }
  if (transaction.stashCommit !== undefined && transaction.stage !== 'stash-restored') {
    actions.push('reapply-stash');
  }
  actions.push('discard-journal');

  return actions;
};

export const transactionAt = (
  transaction: Transaction,
  target: TransactionStage,
  patch: TransactionPatch = {},
): Transaction => {
  if (transaction.stage === target) {
    return { ...transaction, ...patch };
  }
  const direct = advanceTransaction(transaction, target, patch);
  if (direct.ok) {
    return direct.value;
  }
  const parked = advanceTransaction(transaction, 'needs-recovery', patch);
  if (!parked.ok) {
    return { ...transaction, ...patch };
  }
  const next = advanceTransaction(parked.value, target, patch);

  return next.ok ? next.value : parked.value;
};
