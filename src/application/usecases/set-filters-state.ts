import { type FilterEntry } from '../../domain/filter-entry';
import {
  findEntry,
  type RepositoryFilters,
  setRepositoryEnabled,
  updateEntry,
} from '../../domain/repository-filters';
import { err, ok, type Result } from '../../domain/result';
import { type EnforcementOutcome, type FilterEnforcer } from '../services/filter-enforcer';
import { type RepositoryLock } from '../services/repository-lock';
import { type RepositoryStore } from '../services/repository-store';
import { type RepositoryContext } from '../types';

import { type UseCaseFailure, useCaseFailure } from './failures';

export type EntryFailure = {
  readonly entryId: string;
  readonly detail: string;
};

export type FiltersStateOutput = {
  readonly enabled: boolean;
  readonly failures: readonly EntryFailure[];
};

const applyOrRelease = async (
  enforcer: FilterEnforcer,
  context: RepositoryContext,
  state: RepositoryFilters,
  entry: FilterEntry,
): Promise<EnforcementOutcome> => {
  if (state.enabled && !entry.suspended) {
    return enforcer.apply(context, entry);
  }

  return enforcer.release(context, entry);
};

const patchEntry = (state: RepositoryFilters, outcome: EnforcementOutcome): RepositoryFilters => {
  const patched = updateEntry(state, outcome.entry.id, {
    ownsRestriction: outcome.entry.ownsRestriction,
    lastError: outcome.entry.lastError,
  });

  return patched.ok ? patched.value : state;
};

export class SetRepositoryFiltersUseCase {
  constructor(
    private readonly store: RepositoryStore,
    private readonly enforcer: FilterEnforcer,
    private readonly lock: RepositoryLock,
  ) {}

  public execute(
    context: RepositoryContext,
    enabled: boolean,
  ): Promise<Result<FiltersStateOutput, UseCaseFailure>> {
    return this.lock.run(context.commonDir, async () => {
      const document = await this.store.loadDocument(context);
      let state = setRepositoryEnabled(this.store.stateFor(document, context.root), enabled);
      const failures: EntryFailure[] = [];
      for (const entry of state.entries) {
        const outcome = await applyOrRelease(this.enforcer, context, state, entry);
        state = patchEntry(state, outcome);
        if (outcome.failure !== undefined) {
          failures.push({ entryId: entry.id, detail: outcome.failure });
        }
      }
      await this.store.save(context, document, state);

      return ok({ enabled, failures });
    });
  }
}

export class SetEntrySuspendedUseCase {
  constructor(
    private readonly store: RepositoryStore,
    private readonly enforcer: FilterEnforcer,
    private readonly lock: RepositoryLock,
  ) {}

  public execute(
    context: RepositoryContext,
    entryId: string,
    suspended: boolean,
  ): Promise<Result<FilterEntry, UseCaseFailure>> {
    return this.lock.run(context.commonDir, async () => {
      const document = await this.store.loadDocument(context);
      const state = this.store.stateFor(document, context.root);
      const current = findEntry(state, entryId);
      if (current === undefined) {
        return err(useCaseFailure('entry-not-found', entryId));
      }
      const suspendedState = updateEntry(state, entryId, { suspended });
      if (!suspendedState.ok) {
        return err(useCaseFailure('entry-not-found', entryId));
      }
      const target = findEntry(suspendedState.value, entryId);
      if (target === undefined) {
        return err(useCaseFailure('entry-not-found', entryId));
      }
      const outcome = await applyOrRelease(this.enforcer, context, suspendedState.value, target);
      const next = patchEntry(suspendedState.value, outcome);
      await this.store.save(context, document, next);
      if (outcome.failure !== undefined) {
        return err(useCaseFailure('git-failed', outcome.failure));
      }

      return ok(outcome.entry);
    });
  }
}
