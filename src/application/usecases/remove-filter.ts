import { findEntry, removeEntry, updateEntry } from '../../domain/repository-filters';
import { err, ok, type Result } from '../../domain/result';
import { type FilterEnforcer } from '../services/filter-enforcer';
import { type RepositoryLock } from '../services/repository-lock';
import { type RepositoryStore } from '../services/repository-store';
import { type RepositoryContext } from '../types';

import { fromDomain, type UseCaseFailure, useCaseFailure } from './failures';

export type RemoveFilterInput = {
  readonly context: RepositoryContext;
  readonly entryId: string;
};

export class RemoveFilterUseCase {
  constructor(
    private readonly store: RepositoryStore,
    private readonly enforcer: FilterEnforcer,
    private readonly lock: RepositoryLock,
  ) {}

  public execute(input: RemoveFilterInput): Promise<Result<void, UseCaseFailure>> {
    return this.lock.run(input.context.commonDir, async () => {
      const document = await this.store.loadDocument(input.context);
      const state = this.store.stateFor(document, input.context.root);
      const entry = findEntry(state, input.entryId);
      if (entry === undefined) {
        return err(useCaseFailure('entry-not-found', input.entryId));
      }
      const released = await this.enforcer.release(input.context, entry);
      if (released.failure !== undefined) {
        const kept = updateEntry(state, entry.id, {
          lastError: released.failure,
          ownsRestriction: released.entry.ownsRestriction,
        });
        if (kept.ok) {
          await this.store.save(input.context, document, kept.value);
        }

        return err(useCaseFailure('git-failed', released.failure));
      }
      const removed = removeEntry(state, entry.id);
      if (!removed.ok) {
        return err(fromDomain(removed.error));
      }
      await this.store.save(input.context, document, removed.value);

      return ok(undefined);
    });
  }
}
