import { restrictedPathsOf } from '../../domain/filter-entry';
import { type UnmigratedRename } from '../../domain/rename-plan';
import {
  type ReleasedFlag,
  stashMarkerFor,
  type Transaction,
  transactionAt,
} from '../../domain/transaction';
import { type GitInspectionPort, type GitMutationPort } from '../ports/git';
import { type FileSystemPort, type JournalPort } from '../ports/storage';
import { type BackupRestorer } from '../services/backup-restorer';
import { fingerprintConflicts, hasConflictMarkers } from '../services/conflict-fingerprints';
import { type MechanismReconciler } from '../services/mechanism-reconciler';
import { type RenameMigrator } from '../services/rename-migrator';
import { type RepositoryLock } from '../services/repository-lock';
import { type RepositoryStore } from '../services/repository-store';
import { type StashApplication, type StashApplier } from '../services/stash-application';
import { findStashCollisions } from '../services/stash-collisions';
import { releaseFlags, restoreFlags } from '../services/temporary-flags';
import { type RepositoryContext } from '../types';

import { type BlockedReason, type RecoveryPending } from './protected-operation';

export type RecoveryOutcome =
  | { readonly kind: 'blocked'; readonly reason: BlockedReason; readonly detail: string }
  | { readonly kind: 'conflicts'; readonly conflictedPaths: readonly string[] }
  | { readonly kind: 'failed'; readonly detail: string }
  | { readonly kind: 'none' }
  | {
    readonly kind: 'recovered';
    readonly warning: string | undefined;
    readonly recoveryPending: RecoveryPending | undefined;
    readonly unmigratedRenames: readonly UnmigratedRename[];
    readonly localPrevailed: readonly string[];
  };

type StashStep =
  | Extract<RecoveryOutcome, { kind: 'conflicts' | 'failed' }>
  | {
    readonly kind: 'ready';
    readonly warning: string | undefined;
    readonly localPrevailed: readonly string[];
  };

export type RecoveryDeps = {
  readonly inspection: GitInspectionPort;
  readonly mutation: GitMutationPort;
  readonly journal: JournalPort;
  readonly lock: RepositoryLock;
  readonly store: RepositoryStore;
  readonly files: FileSystemPort;
  readonly reconciler: MechanismReconciler;
  readonly backups: BackupRestorer;
  readonly renames: RenameMigrator;
  readonly stashes: StashApplier;
};

export class RecoverTransactionUseCase {
  constructor(private readonly deps: RecoveryDeps) {}

  public execute(context: RepositoryContext): Promise<RecoveryOutcome> {
    return this.deps.lock.run(context.commonDir, () => this.run(context));
  }

  private async run(context: RepositoryContext): Promise<RecoveryOutcome> {
    const transaction = await this.deps.journal.read(context);
    if (transaction === undefined) {
      return { kind: 'none' };
    }
    const inProgress = await this.deps.inspection.readInProgressOperations(context);
    if (inProgress.length > 0) {
      return { kind: 'blocked', reason: 'operation-in-progress', detail: inProgress.join(', ') };
    }
    const conflicted = await this.deps.inspection.readConflictedPaths(context.root);
    if (conflicted.length > 0) {
      return { kind: 'conflicts', conflictedPaths: conflicted };
    }

    const stash = await this.restoreStash(context, transaction);
    if (stash.kind !== 'ready') {
      return stash;
    }
    const restored = await restoreFlags(
      this.deps.mutation,
      context,
      await this.stillTracked(context, transaction.releasedFlags),
    );
    if (!restored.ok) {
      return { kind: 'failed', detail: restored.error.message };
    }
    const pending = await this.deps.backups.restore(
      context,
      transaction.id,
      transaction.backupPaths,
    );
    const unmigratedRenames = await this.reconcileMechanisms(context, transaction.baseHead);
    if (pending.length > 0) {
      await this.deps.journal.write(context, transactionAt(transaction, 'flags-restored'));
    } else {
      await this.deps.journal.clear(context);
    }

    const recoveryPending: RecoveryPending | undefined = pending.length > 0
      ? {
        backupDirectory: this.deps.files.backupDirectory(context, transaction.id),
        paths: pending,
      }
      : undefined;

    return {
      kind: 'recovered',
      warning: stash.warning,
      recoveryPending,
      unmigratedRenames,
      localPrevailed: stash.localPrevailed,
    };
  }

  private async restoreStash(
    context: RepositoryContext,
    transaction: Transaction,
  ): Promise<StashStep> {
    if (transaction.stashCommit === undefined) {
      return { kind: 'ready', warning: undefined, localPrevailed: [] };
    }
    if (transaction.conflictedPaths.length > 0) {
      return this.dropResolvedStash(context, transaction);
    }
    if (transaction.stage === 'stash-restored' || transaction.stage === 'flags-restored') {
      return { kind: 'ready', warning: undefined, localPrevailed: [] };
    }
    const marker = stashMarkerFor(transaction.id);
    const commit = await this.deps.mutation.findStashCommit(context.root, marker);
    if (commit === undefined) {
      return { kind: 'failed', detail: marker };
    }
    const collisions = await findStashCollisions(this.deps.inspection, context, commit);
    if (collisions.length > 0) {
      return { kind: 'failed', detail: `path-collision: ${collisions.join(', ')}` };
    }
    const released = await releaseFlags(
      this.deps.mutation,
      context,
      await this.stillTracked(context, transaction.releasedFlags),
    );
    if (released.failure !== undefined) {
      return { kind: 'failed', detail: released.failure.message };
    }
    const managed = await this.managedPaths(context);
    const application = await this.deps.stashes.apply(context, commit, managed);

    return this.finishStashApply(context, transaction, commit, application);
  }

  private async managedPaths(context: RepositoryContext): Promise<ReadonlySet<string>> {
    const document = await this.deps.store.loadDocument(context);
    const state = this.deps.store.stateFor(document, context.root);

    return new Set<string>(restrictedPathsOf(state.entries));
  }

  private async finishStashApply(
    context: RepositoryContext,
    transaction: Transaction,
    commit: string,
    application: StashApplication,
  ): Promise<StashStep> {
    if (application.kind === 'failed') {
      return { kind: 'failed', detail: application.detail };
    }
    if (application.kind === 'conflicts') {
      await this.markConflict(context, transaction, application.conflictedPaths);

      return { kind: 'conflicts', conflictedPaths: application.conflictedPaths };
    }
    await this.deps.journal.write(context, transactionAt(transaction, 'stash-restored'));

    return this.dropApplied(context, commit, application.localPrevailed);
  }

  private async dropResolvedStash(
    context: RepositoryContext,
    transaction: Transaction,
  ): Promise<StashStep> {
    const unverified: string[] = [];
    for (const path of transaction.conflictedPaths) {
      const text = await this.deps.files.readText(context, path);
      if (text === undefined || hasConflictMarkers(text)) {
        unverified.push(path);
      }
    }
    if (unverified.length > 0) {
      return { kind: 'conflicts', conflictedPaths: unverified };
    }
    const marker = stashMarkerFor(transaction.id);
    const commit = await this.deps.mutation.findStashCommit(context.root, marker);
    if (commit === undefined) {
      return { kind: 'ready', warning: undefined, localPrevailed: [] };
    }

    return this.dropApplied(context, commit, []);
  }

  private async dropApplied(
    context: RepositoryContext,
    commit: string,
    localPrevailed: readonly string[],
  ): Promise<StashStep> {
    const dropped = await this.deps.mutation.dropStash(context.root, commit);

    return {
      kind: 'ready',
      warning: dropped.ok ? undefined : dropped.error.message,
      localPrevailed,
    };
  }

  private async markConflict(
    context: RepositoryContext,
    transaction: Transaction,
    conflictedPaths: readonly string[],
  ): Promise<void> {
    const conflictFingerprints = await fingerprintConflicts(
      this.deps.inspection,
      context,
      conflictedPaths,
    );
    const next = transactionAt(transaction, 'needs-recovery', { conflictedPaths, conflictFingerprints });
    await this.deps.journal.write(context, next);
  }

  private async stillTracked(
    context: RepositoryContext,
    flags: readonly ReleasedFlag[],
  ): Promise<readonly ReleasedFlag[]> {
    const snapshot = await this.deps.inspection.readIndexFlags(
      context.root,
      flags.map((flag) => flag.path),
    );

    return flags.filter((flag) => snapshot.get(flag.path)?.tracked === true);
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
}
