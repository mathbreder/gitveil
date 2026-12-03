import { type FilterEntry, isDesiredApplied } from '../../domain/filter-entry';
import { ownershipPatch, type RepositoryFilters, updateEntry } from '../../domain/repository-filters';
import { type GitInspectionPort } from '../ports/git';
import { type JournalPort } from '../ports/storage';
import { type FilterEnforcer, isFlagSet } from '../services/filter-enforcer';
import { type RepositoryLock } from '../services/repository-lock';
import { type RepositoryStore } from '../services/repository-store';
import { type IndexFlagSnapshot, type RepositoryContext } from '../types';

export type ReapplyOutcome = {
  readonly reapplied: readonly string[];
  readonly skipped: boolean;
};

const NOTHING: ReapplyOutcome = { reapplied: [], skipped: true };

const isMissingHideFlag = (
  entry: FilterEntry,
  enabled: boolean,
  snapshot: IndexFlagSnapshot | undefined,
): boolean =>
  entry.mechanism !== 'exclude'
  && entry.target.kind === 'file'
  && isDesiredApplied(entry, enabled)
  && snapshot?.tracked === true
  && !isFlagSet(snapshot, entry.mechanism);

export class ReapplyDivergentUseCase {
  constructor(
    private readonly store: RepositoryStore,
    private readonly enforcer: FilterEnforcer,
    private readonly inspection: GitInspectionPort,
    private readonly journal: JournalPort,
    private readonly lock: RepositoryLock,
  ) {}

  public async execute(context: RepositoryContext): Promise<ReapplyOutcome> {
    if (this.lock.isBusy(context.commonDir)) {
      return NOTHING;
    }

    return this.lock.run(context.commonDir, () => this.reapplyAll(context));
  }

  private async reapplyAll(context: RepositoryContext): Promise<ReapplyOutcome> {
    if ((await this.journal.read(context)) !== undefined) {
      return NOTHING;
    }
    const document = await this.store.loadDocument(context);
    const initial = this.store.stateFor(document, context.root);
    if (!initial.enabled) {
      return NOTHING;
    }
    const flags = await this.inspection.readIndexFlags(context.root);
    const reapplied: string[] = [];
    let state = initial;
    for (const entry of initial.entries) {
      if (entry.target.kind !== 'file') {
        continue;
      }
      const path = entry.target.path;
      if (!isMissingHideFlag(entry, initial.enabled, flags.get(path))) {
        continue;
      }
      const next = await this.reapplyEntry(context, state, entry);
      state = next.state;
      if (next.reapplied) {
        reapplied.push(path);
      }
    }
    if (state !== initial) {
      await this.store.save(context, document, state);
    }

    return { reapplied, skipped: false };
  }

  private async reapplyEntry(
    context: RepositoryContext,
    state: RepositoryFilters,
    entry: FilterEntry,
  ): Promise<{ state: RepositoryFilters; reapplied: boolean }> {
    const outcome = await this.enforcer.apply(context, entry);
    if (outcome.staged !== undefined) {
      return { state, reapplied: false };
    }
    const patched = updateEntry(state, entry.id, ownershipPatch(outcome.entry));

    return {
      state: patched.ok ? patched.value : state,
      reapplied: outcome.failure === undefined,
    };
  }
}
