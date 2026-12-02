import { type FilterEntry, type FilterMechanism } from '../../domain/filter-entry';
import { changeMechanism, findEntry, updateEntry } from '../../domain/repository-filters';
import { err, ok, type Result } from '../../domain/result';
import { type GitInspectionPort } from '../ports/git';
import { type FilterEnforcer } from '../services/filter-enforcer';
import { type RepositoryLock } from '../services/repository-lock';
import { type RepositoryStore } from '../services/repository-store';
import { type RepositoryContext } from '../types';

import { ensureEligible } from './eligibility';
import { fromDomain, type UseCaseFailure, useCaseFailure } from './failures';

export type ChangeFilterTypeInput = {
  readonly context: RepositoryContext;
  readonly entryId: string;
  readonly mechanism: FilterMechanism;
};

export class ChangeFilterTypeUseCase {
  constructor(
    private readonly store: RepositoryStore,
    private readonly enforcer: FilterEnforcer,
    private readonly inspection: GitInspectionPort,
    private readonly lock: RepositoryLock,
  ) {}

  public execute(input: ChangeFilterTypeInput): Promise<Result<FilterEntry, UseCaseFailure>> {
    return this.lock.run(input.context.commonDir, async () => {
      const document = await this.store.loadDocument(input.context);
      const state = this.store.stateFor(document, input.context.root);
      const current = findEntry(state, input.entryId);
      if (current === undefined) {
        return err(useCaseFailure('entry-not-found', input.entryId));
      }
      const eligible = await ensureEligible(
        this.inspection,
        input.context,
        current.target,
        input.mechanism,
      );
      if (!eligible.ok) {
        return err(eligible.error);
      }
      const released = await this.enforcer.release(input.context, current);
      if (released.failure !== undefined) {
        return err(useCaseFailure('git-failed', released.failure));
      }
      const changed = changeMechanism(state, current.id, input.mechanism);
      if (!changed.ok) {
        return err(fromDomain(changed.error));
      }
      const target = findEntry(changed.value, current.id);
      if (target === undefined) {
        return err(useCaseFailure('entry-not-found', current.id));
      }
      const shouldApply = state.enabled && !target.suspended;
      const outcome = shouldApply
        ? await this.enforcer.apply(input.context, target)
        : { entry: target, failure: undefined };
      const updated = updateEntry(changed.value, current.id, {
        ownsRestriction: outcome.entry.ownsRestriction,
        lastError: outcome.entry.lastError,
      });
      if (!updated.ok) {
        return err(fromDomain(updated.error));
      }
      await this.store.save(input.context, document, updated.value);
      if (outcome.failure !== undefined) {
        return err(useCaseFailure('git-failed', outcome.failure));
      }

      return ok(outcome.entry);
    });
  }
}
