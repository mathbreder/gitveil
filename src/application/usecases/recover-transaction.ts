import { advanceTransaction, stashMarkerFor, type Transaction } from '../../domain/transaction';
import { type GitInspectionPort, type GitMutationPort } from '../ports/git';
import { type JournalPort } from '../ports/storage';
import { type RepositoryLock } from '../services/repository-lock';
import { restoreFlags } from '../services/temporary-flags';
import { type RepositoryContext } from '../types';

import { type BlockedReason } from './protected-operation';

export type RecoveryOutcome =
  | { readonly kind: 'blocked'; readonly reason: BlockedReason; readonly detail: string }
  | { readonly kind: 'conflicts'; readonly conflictedPaths: readonly string[] }
  | { readonly kind: 'failed'; readonly detail: string }
  | { readonly kind: 'none' }
  | {
    readonly kind: 'recovered';
    readonly stashMarker: string | undefined;
    readonly warning: string | undefined;
  };

type StashStep =
  | Extract<RecoveryOutcome, { kind: 'conflicts' | 'failed' }>
  | {
    readonly kind: 'ready';
    readonly stashMarker: string | undefined;
    readonly warning: string | undefined;
  };

export type RecoveryDeps = {
  readonly inspection: GitInspectionPort;
  readonly mutation: GitMutationPort;
  readonly journal: JournalPort;
  readonly lock: RepositoryLock;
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
    const restored = await restoreFlags(this.deps.mutation, context, transaction.releasedFlags);
    if (!restored.ok) {
      return { kind: 'failed', detail: restored.error.message };
    }
    await this.deps.journal.clear(context);

    return { kind: 'recovered', stashMarker: stash.stashMarker, warning: stash.warning };
  }

  private async restoreStash(
    context: RepositoryContext,
    transaction: Transaction,
  ): Promise<StashStep> {
    const marker = stashMarkerFor(transaction.id);
    if (transaction.stashCommit === undefined) {
      return { kind: 'ready', stashMarker: undefined, warning: undefined };
    }
    if (transaction.conflictedPaths.length > 0) {
      return { kind: 'ready', stashMarker: marker, warning: undefined };
    }
    if (transaction.stage === 'stash-restored' || transaction.stage === 'flags-restored') {
      return { kind: 'ready', stashMarker: undefined, warning: undefined };
    }
    const commit = await this.deps.mutation.findStashCommit(context.root, marker);
    if (commit === undefined) {
      return { kind: 'failed', detail: marker };
    }
    const applied = await this.deps.mutation.applyStash(context.root, commit);
    if (!applied.ok) {
      return { kind: 'failed', detail: applied.error.message };
    }
    if (applied.value.status === 'conflict') {
      await this.markConflict(context, transaction, applied.value.conflictedPaths);

      return { kind: 'conflicts', conflictedPaths: applied.value.conflictedPaths };
    }
    const dropped = await this.deps.mutation.dropStash(context.root, commit);

    return {
      kind: 'ready',
      stashMarker: undefined,
      warning: dropped.ok ? undefined : dropped.error.message,
    };
  }

  private async markConflict(
    context: RepositoryContext,
    transaction: Transaction,
    conflictedPaths: readonly string[],
  ): Promise<void> {
    const result = advanceTransaction(transaction, 'needs-recovery', { conflictedPaths });
    if (result.ok) {
      await this.deps.journal.write(context, result.value);
    }
  }
}
