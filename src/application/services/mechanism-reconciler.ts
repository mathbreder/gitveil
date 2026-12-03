import { type FilterEntry } from '../../domain/filter-entry';
import { desiredFileMechanism } from '../../domain/managed-mechanism';
import { ownershipPatch, type RepositoryFilters, updateEntry } from '../../domain/repository-filters';
import { type GitInspectionPort } from '../ports/git';
import { type FileSystemPort } from '../ports/storage';
import { type RepositoryContext } from '../types';

import { type EnforcementOutcome, type FilterEnforcer } from './filter-enforcer';

const sameOwnership = (left: FilterEntry, right: EnforcementOutcome['entry']): boolean =>
  left.ownsRestriction === right.ownsRestriction
  && left.lastError === right.lastError
  && left.ownedPaths.length === right.ownedPaths.length
  && left.ownedPaths.every((path, index) => path === right.ownedPaths[index]);

export class MechanismReconciler {
  constructor(
    private readonly inspection: GitInspectionPort,
    private readonly files: FileSystemPort,
    private readonly enforcer: FilterEnforcer,
  ) {}

  public async reconcile(
    context: RepositoryContext,
    state: RepositoryFilters,
  ): Promise<RepositoryFilters> {
    if (!state.enabled) {
      return state;
    }
    const flags = await this.inspection.readIndexFlags(context.root);
    let next = state;
    for (const entry of state.entries) {
      if (entry.suspended) {
        continue;
      }
      if (entry.target.kind === 'directory') {
        next = await this.reconcileDirectory(context, next, entry);
        continue;
      }
      if (entry.target.kind === 'file') {
        next = await this.reconcileFile(context, next, entry, flags);
      }
    }

    return next;
  }

  private async reconcileDirectory(
    context: RepositoryContext,
    state: RepositoryFilters,
    entry: FilterEntry,
  ): Promise<RepositoryFilters> {
    const outcome = await this.enforcer.apply(context, entry);
    if (outcome.staged !== undefined || sameOwnership(entry, outcome.entry)) {
      return state;
    }
    const patched = updateEntry(state, entry.id, ownershipPatch(outcome.entry));

    return patched.ok ? patched.value : state;
  }

  private async reconcileFile(
    context: RepositoryContext,
    state: RepositoryFilters,
    entry: FilterEntry,
    flags: ReadonlyMap<string, { readonly tracked: boolean }>,
  ): Promise<RepositoryFilters> {
    if (entry.target.kind !== 'file') {
      return state;
    }
    if (entry.mechanism !== 'exclude' && entry.mechanism !== 'skip-worktree') {
      return state;
    }
    const path = entry.target.path;
    const desired = desiredFileMechanism({
      exists: await this.files.exists(context, path),
      tracked: flags.get(path)?.tracked === true,
      staged: (await this.enforcer.stagedWithin(context, path)).length > 0,
    });
    if (desired.kind !== 'mechanism' || desired.mechanism === entry.mechanism) {
      return state;
    }
    const outcome = await this.switchOutcome(context, entry, desired.mechanism);

    return this.switchMechanism(state, entry, desired.mechanism, outcome);
  }

  private async switchOutcome(
    context: RepositoryContext,
    entry: FilterEntry,
    mechanism: 'exclude' | 'skip-worktree',
  ): Promise<EnforcementOutcome> {
    const released = await this.enforcer.release(context, entry);
    if (released.failure !== undefined) {
      return released;
    }
    const switched: FilterEntry = {
      ...released.entry,
      mechanism,
      ownsRestriction: false,
      lastError: undefined,
    };

    return this.enforcer.apply(context, switched);
  }

  private switchMechanism(
    state: RepositoryFilters,
    entry: FilterEntry,
    mechanism: 'exclude' | 'skip-worktree',
    outcome: EnforcementOutcome,
  ): RepositoryFilters {
    if (outcome.failure !== undefined || outcome.staged !== undefined) {
      const kept = updateEntry(state, entry.id, ownershipPatch(outcome.entry));

      return kept.ok ? kept.value : state;
    }
    const changed = updateEntry(state, entry.id, {
      ...ownershipPatch(outcome.entry),
      mechanism,
    });

    return changed.ok ? changed.value : state;
  }
}
