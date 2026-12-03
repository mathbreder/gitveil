import { type FilterEntry, type FilterMechanism } from '../../domain/filter-entry';
import { type FilterTarget, isInsideDirectory } from '../../domain/filter-target';
import {
  decideDirectoryHide,
  decideHide,
  type HideDecision,
  isStagedStatus,
  isUnmergedStatus,
} from '../../domain/hide-decision';
import { type RelativePath } from '../../domain/relative-path';
import { findEntryByTarget } from '../../domain/repository-filters';
import { type GitInspectionPort, type GitMutationPort } from '../ports/git';
import { type RepositoryStore } from '../services/repository-store';
import { unstagePaths } from '../services/unstage-paths';
import { type RepositoryContext } from '../types';

import { type AddFilterUseCase } from './add-filter';
import { type UseCaseFailure } from './failures';

export type HideTarget = Extract<FilterTarget, { readonly kind: 'directory' | 'file' }>;

export type HideOutcome =
  | { readonly kind: 'already-hidden' }
  | { readonly kind: 'covered'; readonly by: RelativePath }
  | { readonly kind: 'git-failed'; readonly detail: string }
  | { readonly kind: 'hidden'; readonly mechanism: FilterMechanism }
  | { readonly kind: 'needs-confirmation'; readonly paths: readonly string[] }
  | { readonly kind: 'not-applied'; readonly detail: string }
  | { readonly kind: 'refused'; readonly reason: 'conflict' | 'ignored'; readonly paths: readonly string[] }
  | { readonly kind: 'use-case-failed'; readonly failure: UseCaseFailure };

export type HideOptions = {
  readonly confirmUnstage: boolean;
};

export type HideFileDeps = {
  readonly inspection: GitInspectionPort;
  readonly mutation: GitMutationPort;
  readonly store: RepositoryStore;
  readonly addFilter: AddFilterUseCase;
};

type SettledDecision = Exclude<HideDecision, { readonly kind: 'confirm-unstage' }>;

const coveringDirectory = (
  entries: readonly FilterEntry[],
  target: HideTarget,
): RelativePath | undefined => {
  if (target.kind !== 'file') {
    return undefined;
  }
  const cover = entries.find(
    (entry) =>
      entry.target.kind === 'directory' && isInsideDirectory(entry.target.path, target.path),
  );

  return cover?.target.kind === 'directory' ? cover.target.path : undefined;
};

export class HideFileUseCase {
  constructor(private readonly deps: HideFileDeps) {}

  public async plan(context: RepositoryContext, target: HideTarget): Promise<HideDecision> {
    const statuses = await this.deps.inspection.readPathStatus(context.root, target.path);
    const staged = statuses.filter(isStagedStatus).map((status) => status.path);
    const conflicted = statuses.filter(isUnmergedStatus).map((status) => status.path);
    if (target.kind === 'directory') {
      return decideDirectoryHide({ conflictedPaths: conflicted, stagedPaths: staged });
    }
    const flags = await this.deps.inspection.readIndexFlags(context.root, [ target.path ]);

    return decideHide({
      tracked: flags.get(target.path)?.tracked === true,
      ignored: statuses.some((status) => status.path === target.path && status.index === '!'),
      conflicted: conflicted.includes(target.path),
      stagedPaths: staged.filter((path) => path === target.path),
    });
  }

  public async hide(
    context: RepositoryContext,
    target: HideTarget,
    options: HideOptions,
  ): Promise<HideOutcome> {
    const document = await this.deps.store.loadDocument(context);
    const state = this.deps.store.stateFor(document, context.root);
    if (findEntryByTarget(state, target) !== undefined) {
      return { kind: 'already-hidden' };
    }
    const cover = coveringDirectory(state.entries, target);
    if (cover !== undefined) {
      return { kind: 'covered', by: cover };
    }

    const planned = await this.plan(context, target);
    if (planned.kind !== 'confirm-unstage') {
      return this.apply(context, target, planned);
    }
    if (!options.confirmUnstage) {
      return { kind: 'needs-confirmation', paths: planned.paths };
    }

    const unstaged = await unstagePaths(this.deps.mutation, context, planned.paths);
    if (unstaged !== undefined) {
      return { kind: 'git-failed', detail: unstaged };
    }
    const replanned = await this.plan(context, target);
    if (replanned.kind === 'confirm-unstage') {
      return { kind: 'git-failed', detail: 'changes are still staged after unstaging' };
    }

    return this.apply(context, target, replanned);
  }

  private async apply(
    context: RepositoryContext,
    target: HideTarget,
    decision: SettledDecision,
  ): Promise<HideOutcome> {
    if (decision.kind === 'refuse') {
      return { kind: 'refused', reason: decision.reason, paths: decision.paths };
    }
    const added = await this.deps.addFilter.execute({
      context,
      target,
      mechanism: decision.mechanism,
    });
    if (!added.ok) {
      return { kind: 'use-case-failed', failure: added.error };
    }
    if (added.value.failure !== undefined) {
      return { kind: 'not-applied', detail: added.value.failure };
    }

    return { kind: 'hidden', mechanism: decision.mechanism };
  }
}
