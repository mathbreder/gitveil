import { restrictedPathsOf } from '../../domain/filter-entry';
import { type ProtectedOperation, requiresStash } from '../../domain/protection';
import { type UnmigratedRename } from '../../domain/rename-plan';
import { type Result } from '../../domain/result';
import {
  advanceTransaction,
  createTransaction,
  stashMarkerFor,
  type Transaction,
  transactionAt,
  type TransactionPatch,
  type TransactionStage,
} from '../../domain/transaction';
import { type GitInspectionPort, type GitMutationPort } from '../ports/git';
import { type ClockPort, type IdGeneratorPort } from '../ports/interaction';
import { type FileSystemPort, type JournalPort } from '../ports/storage';
import { type BackupRestorer } from '../services/backup-restorer';
import { fingerprintConflicts } from '../services/conflict-fingerprints';
import { type MechanismReconciler } from '../services/mechanism-reconciler';
import { type ProtectionAssessor, type ProtectionPaths } from '../services/protection-assessor';
import { type RenameMigrator } from '../services/rename-migrator';
import { type RepositoryLock } from '../services/repository-lock';
import { type RepositoryStore } from '../services/repository-store';
import { type StashApplier } from '../services/stash-application';
import { findStashCollisions } from '../services/stash-collisions';
import { flagsToRelease, releaseFlags, restoreFlags } from '../services/temporary-flags';
import { type GitFailure, type RepositoryContext } from '../types';

export type BlockedReason = 'conflicts-present' | 'operation-in-progress' | 'transaction-pending';

export type FailureReason =
  | 'backup-failed'
  | 'git-failed'
  | 'operation-failed'
  | 'path-collision'
  | 'recovery-required'
  | 'stash-conflict';

export type RecoveryPending = {
  readonly backupDirectory: string;
  readonly paths: readonly string[];
};

export type ProtectedOutcome =
  | { readonly kind: 'blocked'; readonly reason: BlockedReason; readonly detail: string }
  | {
    readonly kind: 'completed';
    readonly stashRestored: boolean;
    readonly warning: string | undefined;
    readonly recoveryPending: RecoveryPending | undefined;
    readonly unmigratedRenames: readonly UnmigratedRename[];
    readonly localPrevailed: readonly string[];
  }
  | {
    readonly kind: 'failed';
    readonly reason: FailureReason;
    readonly detail: string;
    readonly conflictedPaths: readonly string[];
  };

type StashStep =
  | {
    readonly kind: 'restored';
    readonly transaction: Transaction;
    readonly warning: string | undefined;
    readonly localPrevailed: readonly string[];
  }
  | { readonly kind: 'stopped'; readonly outcome: ProtectedOutcome };

export type ProtectedOperationDeps = {
  readonly store: RepositoryStore;
  readonly inspection: GitInspectionPort;
  readonly mutation: GitMutationPort;
  readonly assessor: ProtectionAssessor;
  readonly files: FileSystemPort;
  readonly journal: JournalPort;
  readonly ids: IdGeneratorPort;
  readonly clock: ClockPort;
  readonly lock: RepositoryLock;
  readonly reconciler: MechanismReconciler;
  readonly backups: BackupRestorer;
  readonly renames: RenameMigrator;
  readonly stashes: StashApplier;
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
    if (!requiresStash(report.assessment)) {
      return this.runPlain(context, operation);
    }

    return this.runWithStash(context, operation, report.paths);
  }

  private async runPlain(
    context: RepositoryContext,
    operation: ProtectedOperation,
  ): Promise<ProtectedOutcome> {
    const baseHead = await this.deps.inspection.readHead(context.root);
    const result = await this.deps.mutation.runOperation(context.root, operation);
    const unmigratedRenames = await this.reconcileMechanisms(context, baseHead);
    if (!result.ok) {
      return failure('operation-failed', result.error.message);
    }

    return {
      kind: 'completed',
      stashRestored: false,
      warning: undefined,
      recoveryPending: undefined,
      unmigratedRenames,
      localPrevailed: [],
    };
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

    const baseHead = await this.deps.inspection.readHead(context.root);
    let transaction = createTransaction(
      transactionId,
      operation,
      this.deps.clock.nowIso(),
      paths.backupPaths,
      baseHead,
    );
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
    let localPrevailed: readonly string[] = [];
    const stashCommit = transaction.stashCommit;
    if (stashCommit !== undefined) {
      const step = await this.applyStashAfterOperation(context, transaction, stashCommit);
      if (step.kind === 'stopped') {
        return step.outcome;
      }
      transaction = step.transaction;
      warning = step.warning;
      localPrevailed = step.localPrevailed;
    }

    const pending = await this.deps.backups.restore(
      context,
      transaction.id,
      transaction.backupPaths,
    );

    if (transaction.stage !== 'flags-restored') {
      const restored = await this.restoreFlagsStillTracked(context, transaction);
      if (!restored.ok) {
        return this.stopForRecovery(context, transaction, restored.error.message, []);
      }
    }
    const unmigratedRenames = await this.reconcileMechanisms(context, transaction.baseHead);
    if (pending.length > 0) {
      await this.deps.journal.write(context, transactionAt(transaction, 'flags-restored'));
    } else {
      await this.deps.journal.clear(context);
    }
    if (operationFailure !== undefined) {
      return failure('operation-failed', operationFailure);
    }

    return {
      kind: 'completed',
      stashRestored: stashCommit !== undefined,
      warning,
      recoveryPending: this.pendingRecovery(context, transaction, pending),
      unmigratedRenames,
      localPrevailed,
    };
  }

  private async applyStashAfterOperation(
    context: RepositoryContext,
    transaction: Transaction,
    stashCommit: string,
  ): Promise<StashStep> {
    const collisions = await findStashCollisions(this.deps.inspection, context, stashCommit);
    if (collisions.length > 0) {
      const outcome = await this.stopForCollision(context, transaction, collisions);

      return { kind: 'stopped', outcome };
    }
    const managed = await this.managedPaths(context);
    const application = await this.deps.stashes.apply(context, stashCommit, managed);
    if (application.kind === 'failed') {
      const outcome = await this.stopForRecovery(context, transaction, application.detail, []);

      return { kind: 'stopped', outcome };
    }
    if (application.kind === 'conflicts') {
      const outcome = await this.stopForRecovery(
        context,
        transaction,
        'stash-conflict',
        application.conflictedPaths,
      );

      return { kind: 'stopped', outcome };
    }
    const restored = this.advance(transaction, 'stash-restored');
    await this.deps.journal.write(context, restored);
    const dropped = await this.deps.mutation.dropStash(context.root, stashCommit);

    return {
      kind: 'restored',
      transaction: restored,
      warning: dropped.ok ? undefined : dropped.error.message,
      localPrevailed: application.localPrevailed,
    };
  }

  private async managedPaths(context: RepositoryContext): Promise<ReadonlySet<string>> {
    const document = await this.deps.store.loadDocument(context);
    const state = this.deps.store.stateFor(document, context.root);

    return new Set<string>(restrictedPathsOf(state.entries));
  }

  private pendingRecovery(
    context: RepositoryContext,
    transaction: Transaction,
    pending: readonly string[],
  ): RecoveryPending | undefined {
    if (pending.length === 0) {
      return undefined;
    }

    return {
      backupDirectory: this.deps.files.backupDirectory(context, transaction.id),
      paths: pending,
    };
  }

  private async restoreFlagsStillTracked(
    context: RepositoryContext,
    transaction: Transaction,
  ): Promise<Result<void, GitFailure>> {
    const flags = await this.deps.inspection.readIndexFlags(
      context.root,
      transaction.releasedFlags.map((flag) => flag.path),
    );
    const stillTracked = transaction.releasedFlags.filter(
      (flag) => flags.get(flag.path)?.tracked === true,
    );

    return restoreFlags(this.deps.mutation, context, stillTracked);
  }

  private async reconcileMechanisms(
    context: RepositoryContext,
    baseHead: string | undefined,
  ): Promise<readonly UnmigratedRename[]> {
    const document = await this.deps.store.loadDocument(context);
    const state = this.deps.store.stateFor(document, context.root);
    const migrated = await this.deps.renames.migrate(context, state, baseHead);
    const next = await this.deps.reconciler.reconcile(context, migrated.state);
    if (next !== state) {
      await this.deps.store.save(context, document, next);
    }

    return migrated.unmigrated;
  }

  private async stopForCollision(
    context: RepositoryContext,
    transaction: Transaction,
    collisions: readonly string[],
  ): Promise<ProtectedOutcome> {
    const detail = collisions.join(', ');
    const stopped = this.advance(transaction, 'needs-recovery', { failure: detail });
    await this.deps.journal.write(context, stopped);

    return failure('path-collision', detail, collisions);
  }

  private async stopForRecovery(
    context: RepositoryContext,
    transaction: Transaction,
    detail: string,
    conflictedPaths: readonly string[],
  ): Promise<ProtectedOutcome> {
    const conflictFingerprints = await fingerprintConflicts(
      this.deps.inspection,
      context,
      conflictedPaths,
    );
    const stopped = this.advance(transaction, 'needs-recovery', {
      failure: detail,
      conflictedPaths,
      conflictFingerprints,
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
