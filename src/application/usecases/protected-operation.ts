import { type ProtectedOperation, requiresDecision } from '../../domain/protection';
import {
  advanceTransaction,
  createTransaction,
  stashMarkerFor,
  type Transaction,
  type TransactionPatch,
  type TransactionStage,
} from '../../domain/transaction';
import { type GitInspectionPort, type GitMutationPort } from '../ports/git';
import {
  type ClockPort,
  type IdGeneratorPort,
  type ProtectionDecisionPort,
} from '../ports/interaction';
import { type FileSystemPort, type JournalPort } from '../ports/storage';
import { type ProtectionAssessor, type ProtectionPaths } from '../services/protection-assessor';
import { type RepositoryLock } from '../services/repository-lock';
import { type RepositoryStore } from '../services/repository-store';
import { flagsToRelease, releaseFlags, restoreFlags } from '../services/temporary-flags';
import { type RepositoryContext } from '../types';

export type BlockedReason = 'conflicts-present' | 'operation-in-progress' | 'transaction-pending';

export type FailureReason =
  'backup-failed' | 'git-failed' | 'operation-failed' | 'recovery-required' | 'stash-conflict';

export type ProtectedOutcome =
  | { readonly kind: 'blocked'; readonly reason: BlockedReason; readonly detail: string }
  | { readonly kind: 'cancelled' }
  | {
    readonly kind: 'completed';
    readonly stashRestored: boolean;
    readonly warning: string | undefined;
  }
  | {
    readonly kind: 'failed';
    readonly reason: FailureReason;
    readonly detail: string;
    readonly conflictedPaths: readonly string[];
  };

export type ProtectedOperationDeps = {
  readonly store: RepositoryStore;
  readonly inspection: GitInspectionPort;
  readonly mutation: GitMutationPort;
  readonly assessor: ProtectionAssessor;
  readonly files: FileSystemPort;
  readonly journal: JournalPort;
  readonly decisions: ProtectionDecisionPort;
  readonly ids: IdGeneratorPort;
  readonly clock: ClockPort;
  readonly lock: RepositoryLock;
};

type Failed = Extract<ProtectedOutcome, { kind: 'failed' }>;

const failure = (
  reason: FailureReason,
  detail: string,
  conflictedPaths: readonly string[] = [],
): Failed => ({ kind: 'failed', reason, detail, conflictedPaths });

export class ProtectedOperationUseCase {
  constructor(private readonly deps: ProtectedOperationDeps) {}

  public execute(
    context: RepositoryContext,
    operation: ProtectedOperation,
  ): Promise<ProtectedOutcome> {
    return this.deps.lock.run(context.commonDir, () => this.run(context, operation));
  }

  private async run(
    context: RepositoryContext,
    operation: ProtectedOperation,
  ): Promise<ProtectedOutcome> {
    const pending = await this.deps.journal.read(context);
    if (pending !== undefined) {
      return { kind: 'blocked', reason: 'transaction-pending', detail: pending.id };
    }
    const inProgress = await this.deps.inspection.readInProgressOperations(context);
    if (inProgress.length > 0) {
      return { kind: 'blocked', reason: 'operation-in-progress', detail: inProgress.join(', ') };
    }
    const conflicted = await this.deps.inspection.readConflictedPaths(context.root);
    if (conflicted.length > 0) {
      return { kind: 'blocked', reason: 'conflicts-present', detail: conflicted.join(', ') };
    }
    const document = await this.deps.store.loadDocument(context);
    const state = this.deps.store.stateFor(document, context.root);
    const report = await this.deps.assessor.assess(context, state, [], []);
    if (!requiresDecision(report.assessment)) {
      return this.runPlain(context, operation);
    }
    const decision = await this.deps.decisions.chooseStrategy(operation, report.assessment);
    if (decision === 'cancel') {
      return { kind: 'cancelled' };
    }
    if (decision === 'continue') {
      const confirmed = await this.deps.decisions.confirmContinueWithoutStash(
        operation,
        report.assessment,
      );

      return confirmed ? this.runPlain(context, operation) : { kind: 'cancelled' };
    }

    return this.runWithStash(context, operation, report.paths);
  }

  private async runPlain(
    context: RepositoryContext,
    operation: ProtectedOperation,
  ): Promise<ProtectedOutcome> {
    const result = await this.deps.mutation.runOperation(context.root, operation);
    if (!result.ok) {
      return failure('operation-failed', result.error.message);
    }

    return { kind: 'completed', stashRestored: false, warning: undefined };
  }

  private async runWithStash(
    context: RepositoryContext,
    operation: ProtectedOperation,
    paths: ProtectionPaths,
  ): Promise<ProtectedOutcome> {
    const transactionId = this.deps.ids.next();
    if (paths.backupPaths.length > 0) {
      const backup = await this.deps.files.backupFiles(context, transactionId, paths.backupPaths);
      if (!backup.ok) {
        return failure('backup-failed', backup.error.message);
      }
    }

    let transaction = createTransaction(transactionId, operation, this.deps.clock.nowIso());
    await this.deps.journal.write(context, transaction);

    const released = await releaseFlags(
      this.deps.mutation,
      context,
      flagsToRelease(paths.stashPaths, paths.flagged),
    );
    if (released.failure !== undefined) {
      await this.deps.journal.clear(context);

      return failure('git-failed', released.failure.message);
    }
    transaction = this.advance(transaction, 'flags-released', { releasedFlags: released.released });
    await this.deps.journal.write(context, transaction);

    if (paths.stashPaths.length > 0) {
      const stash = await this.deps.mutation.createStash(
        context.root,
        paths.stashPaths,
        stashMarkerFor(transactionId),
      );
      if (!stash.ok) {
        await restoreFlags(this.deps.mutation, context, released.released);
        await this.deps.journal.clear(context);

        return failure('git-failed', stash.error.message);
      }
      if (stash.value !== undefined) {
        transaction = this.advance(transaction, 'stashed', { stashCommit: stash.value });
        await this.deps.journal.write(context, transaction);
      }
    }

    if (transaction.stashCommit === undefined) {
      const restored = await restoreFlags(this.deps.mutation, context, transaction.releasedFlags);
      if (!restored.ok) {
        return this.stopForRecovery(context, transaction, restored.error.message, []);
      }
      transaction = this.advance(transaction, 'flags-restored');
      await this.deps.journal.write(context, transaction);
    }

    transaction = this.advance(transaction, 'operation-running');
    await this.deps.journal.write(context, transaction);
    const operationResult = await this.deps.mutation.runOperation(context.root, operation);
    const operationFailure = operationResult.ok ? undefined : operationResult.error.message;
    transaction = this.advance(transaction, 'operation-done', { failure: operationFailure });
    await this.deps.journal.write(context, transaction);

    return this.restoreAfterOperation(context, transaction, operationFailure);
  }

  private async restoreAfterOperation(
    context: RepositoryContext,
    initial: Transaction,
    operationFailure: string | undefined,
  ): Promise<ProtectedOutcome> {
    let transaction = initial;
    let warning: string | undefined;
    const stashCommit = transaction.stashCommit;
    if (stashCommit !== undefined) {
      const applied = await this.deps.mutation.applyStash(context.root, stashCommit);
      if (!applied.ok) {
        return this.stopForRecovery(context, transaction, applied.error.message, []);
      }
      if (applied.value.status === 'conflict') {
        return this.stopForRecovery(
          context,
          transaction,
          'stash-conflict',
          applied.value.conflictedPaths,
        );
      }
      transaction = this.advance(transaction, 'stash-restored');
      await this.deps.journal.write(context, transaction);
      const dropped = await this.deps.mutation.dropStash(context.root, stashCommit);
      if (!dropped.ok) {
        warning = dropped.error.message;
      }
    }

    if (transaction.stage !== 'flags-restored') {
      const restored = await restoreFlags(this.deps.mutation, context, transaction.releasedFlags);
      if (!restored.ok) {
        return this.stopForRecovery(context, transaction, restored.error.message, []);
      }
    }
    await this.deps.journal.clear(context);
    if (operationFailure !== undefined) {
      return failure('operation-failed', operationFailure);
    }

    return { kind: 'completed', stashRestored: stashCommit !== undefined, warning };
  }

  private async stopForRecovery(
    context: RepositoryContext,
    transaction: Transaction,
    detail: string,
    conflictedPaths: readonly string[],
  ): Promise<ProtectedOutcome> {
    const stopped = this.advance(transaction, 'needs-recovery', {
      failure: detail,
      conflictedPaths,
    });
    await this.deps.journal.write(context, stopped);
    const reason: FailureReason =
      conflictedPaths.length > 0 ? 'stash-conflict' : 'recovery-required';

    return failure(reason, detail, conflictedPaths);
  }

  private advance(
    transaction: Transaction,
    stage: TransactionStage,
    patch: TransactionPatch = {},
  ): Transaction {
    const result = advanceTransaction(transaction, stage, patch);
    if (!result.ok) {
      throw new Error(`invalid transaction transition: ${result.error.detail}`);
    }

    return result.value;
  }
}
