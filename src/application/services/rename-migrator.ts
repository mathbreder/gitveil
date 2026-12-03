import { type FilterEntry } from '../../domain/filter-entry';
import { createFileTarget } from '../../domain/filter-target';
import {
  planRenameMigrations,
  type RenameMigration,
  type UnmigratedRename,
} from '../../domain/rename-plan';
import {
  findEntry,
  ownershipPatch,
  type RepositoryFilters,
  retargetEntry,
  updateEntry,
} from '../../domain/repository-filters';
import { type GitInspectionPort } from '../ports/git';
import { type RepositoryContext } from '../types';

import { type FilterEnforcer } from './filter-enforcer';

export type RenameMigrationResult = {
  readonly state: RepositoryFilters;
  readonly unmigrated: readonly UnmigratedRename[];
};

export class RenameMigrator {
  constructor(
    private readonly inspection: GitInspectionPort,
    private readonly enforcer: FilterEnforcer,
  ) {}

  public async migrate(
    context: RepositoryContext,
    state: RepositoryFilters,
    baseHead: string | undefined,
  ): Promise<RenameMigrationResult> {
    const head = await this.inspection.readHead(context.root);
    if (baseHead === undefined || head === undefined || head === baseHead) {
      return { state, unmigrated: [] };
    }
    const candidates = await this.inspection.listRenameCandidates(context.root, baseHead, head);
    const plan = planRenameMigrations(state.entries, candidates);
    let next = state;
    for (const migration of plan.migrations) {
      next = await this.move(context, next, migration);
    }

    return { state: next, unmigrated: plan.unmigrated };
  }

  private async move(
    context: RepositoryContext,
    state: RepositoryFilters,
    migration: RenameMigration,
  ): Promise<RepositoryFilters> {
    const target = createFileTarget(migration.to);
    if (!target.ok) {
      return state;
    }
    const retargeted = retargetEntry(state, migration.entryId, target.value);
    if (!retargeted.ok) {
      return state;
    }
    const moved = findEntry(retargeted.value, migration.entryId);
    if (moved === undefined || moved.suspended) {
      return retargeted.value;
    }

    return this.applyMechanism(context, retargeted.value, moved);
  }

  private async applyMechanism(
    context: RepositoryContext,
    state: RepositoryFilters,
    entry: FilterEntry,
  ): Promise<RepositoryFilters> {
    const outcome = await this.enforcer.apply(context, entry);
    const patched = updateEntry(state, entry.id, ownershipPatch(outcome.entry));

    return patched.ok ? patched.value : state;
  }
}
