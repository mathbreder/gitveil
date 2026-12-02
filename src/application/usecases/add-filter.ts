import { type FilterEntry, type FilterMechanism } from '../../domain/filter-entry';
import { type FilterTarget } from '../../domain/filter-target';
import { addEntry, findEntry, updateEntry } from '../../domain/repository-filters';
import { err, ok, type Result } from '../../domain/result';
import { type GitInspectionPort } from '../ports/git';
import { type IdGeneratorPort } from '../ports/interaction';
import { type FilterEnforcer } from '../services/filter-enforcer';
import { type RepositoryLock } from '../services/repository-lock';
import { type RepositoryStore } from '../services/repository-store';
import { type RepositoryContext } from '../types';

import { ensureEligible } from './eligibility';
import { fromDomain, type UseCaseFailure, useCaseFailure } from './failures';

export type AddFilterInput = {
  readonly context: RepositoryContext;
  readonly target: FilterTarget;
  readonly mechanism: FilterMechanism;
};

export type AddFilterOutput = {
  readonly entry: FilterEntry;
  readonly applied: boolean;
  readonly failure: string | undefined;
};

export class AddFilterUseCase {
  constructor(
    private readonly store: RepositoryStore,
    private readonly enforcer: FilterEnforcer,
    private readonly inspection: GitInspectionPort,
    private readonly ids: IdGeneratorPort,
    private readonly lock: RepositoryLock,
  ) {}

  public execute(input: AddFilterInput): Promise<Result<AddFilterOutput, UseCaseFailure>> {
    return this.lock.run(input.context.commonDir, async () => {
      const eligible = await ensureEligible(
        this.inspection,
        input.context,
        input.target,
        input.mechanism,
      );
      if (!eligible.ok) {
        return err(eligible.error);
      }
      const id = this.ids.next();
      const document = await this.store.loadDocument(input.context);
      const state = this.store.stateFor(document, input.context.root);
      const added = addEntry(state, { id, target: input.target, mechanism: input.mechanism });
      if (!added.ok) {
        return err(fromDomain(added.error));
      }
      const candidate = findEntry(added.value, id);
      if (candidate === undefined) {
        return err(useCaseFailure('entry-not-found', id));
      }
      const outcome = state.enabled
        ? await this.enforcer.apply(input.context, candidate)
        : { entry: candidate, failure: undefined };
      const updated = updateEntry(added.value, id, {
        ownsRestriction: outcome.entry.ownsRestriction,
        lastError: outcome.entry.lastError,
      });
      if (!updated.ok) {
        return err(fromDomain(updated.error));
      }
      await this.store.save(input.context, document, updated.value);

      return ok({
        entry: outcome.entry,
        applied: state.enabled && outcome.failure === undefined,
        failure: outcome.failure,
      });
    });
  }
}
