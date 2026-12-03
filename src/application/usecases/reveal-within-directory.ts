import { chainBetween, type DirectoryChild, splitDirectory } from '../../domain/directory-split';
import { type FilterEntry, type FilterMechanism } from '../../domain/filter-entry';
import {
  createDirectoryTarget,
  createFileTarget,
  isInsideDirectory,
} from '../../domain/filter-target';
import {
  addEntry,
  findEntry,
  ownershipPatch,
  removeEntry,
  type RepositoryFilters,
  updateEntry,
} from '../../domain/repository-filters';
import { err, ok, type Result } from '../../domain/result';
import { type GitInspectionPort } from '../ports/git';
import { type IdGeneratorPort } from '../ports/interaction';
import { type FileSystemPort } from '../ports/storage';
import { type FilterEnforcer } from '../services/filter-enforcer';
import { type RepositoryLock } from '../services/repository-lock';
import { type RepositoryStore } from '../services/repository-store';
import { type IndexFlagSnapshot, type RegistryDocument, type RepositoryContext } from '../types';

import { fromDomain, type UseCaseFailure, useCaseFailure } from './failures';

export type RevealWithinDirectoryInput = {
  readonly context: RepositoryContext;
  readonly entryId: string;
  readonly path: string;
};

export type RevealWithinDirectoryOutput = {
  readonly created: number;
};

export type RevealWithinDirectoryDeps = {
  readonly store: RepositoryStore;
  readonly enforcer: FilterEnforcer;
  readonly inspection: GitInspectionPort;
  readonly files: FileSystemPort;
  readonly ids: IdGeneratorPort;
  readonly lock: RepositoryLock;
};

type Result2<T> = Result<T, UseCaseFailure>;

const mechanismFor = (
  isDirectory: boolean,
  flags: ReadonlyMap<string, IndexFlagSnapshot>,
  path: string,
): FilterMechanism =>
  !isDirectory && flags.get(path)?.tracked === true ? 'skip-worktree' : 'exclude';

export class RevealWithinDirectoryUseCase {
  constructor(private readonly deps: RevealWithinDirectoryDeps) {}

  public execute(
    input: RevealWithinDirectoryInput,
  ): Promise<Result<RevealWithinDirectoryOutput, UseCaseFailure>> {
    return this.deps.lock.run(input.context.commonDir, () => this.apply(input));
  }

  private async apply(
    input: RevealWithinDirectoryInput,
  ): Promise<Result<RevealWithinDirectoryOutput, UseCaseFailure>> {
    const document = await this.deps.store.loadDocument(input.context);
    const state = this.deps.store.stateFor(document, input.context.root);
    const entry = findEntry(state, input.entryId);
    if (entry?.target.kind !== 'directory') {
      return err(useCaseFailure('entry-not-found', input.entryId));
    }
    const directory = entry.target.path;
    if (!isInsideDirectory(directory, input.path)) {
      return err(useCaseFailure('not-covered', input.path));
    }
    const listings = await this.listLevels(input.context, directory, input.path);
    if (!listings.ok) {
      return err(listings.error);
    }
    const released = await this.deps.enforcer.release(input.context, entry);
    if (released.failure !== undefined) {
      await this.keepOwnership(input.context, document, state, entry.id, released);

      return err(useCaseFailure('git-failed', released.failure));
    }
    const removed = removeEntry(state, entry.id);
    if (!removed.ok) {
      return err(fromDomain(removed.error));
    }
    const children = await this.addChildren(
      input.context,
      removed.value,
      splitDirectory(directory, input.path, listings.value),
      state.enabled,
    );
    if (!children.ok) {
      return err(children.error);
    }
    await this.deps.store.save(input.context, document, children.value.state);

    return ok({ created: children.value.created });
  }

  private async listLevels(
    context: RepositoryContext,
    directory: string,
    revealed: string,
  ): Promise<Result2<Map<string, DirectoryChild[]>>> {
    const listings = new Map<string, DirectoryChild[]>();
    for (const level of chainBetween(directory, revealed)) {
      const listed = await this.deps.files.listDirectory(context, level);
      if (!listed.ok) {
        return err(useCaseFailure('listing-failed', listed.error));
      }
      listings.set(level, listed.value);
    }

    return ok(listings);
  }

  private async keepOwnership(
    context: RepositoryContext,
    document: RegistryDocument,
    state: RepositoryFilters,
    entryId: string,
    released: { readonly entry: FilterEntry },
  ): Promise<void> {
    const kept = updateEntry(state, entryId, ownershipPatch(released.entry));
    if (kept.ok) {
      await this.deps.store.save(context, document, kept.value);
    }
  }

  private async addChildren(
    context: RepositoryContext,
    base: RepositoryFilters,
    targets: ReturnType<typeof splitDirectory>,
    enabled: boolean,
  ): Promise<Result2<{ state: RepositoryFilters; created: number }>> {
    const flags = await this.deps.inspection.readIndexFlags(context.root);
    let next = base;
    let created = 0;
    for (const item of targets) {
      const target = item.isDirectory
        ? createDirectoryTarget(item.path)
        : createFileTarget(item.path);
      if (!target.ok) {
        continue;
      }
      const id = this.deps.ids.next();
      const added = addEntry(next, {
        id,
        target: target.value,
        mechanism: mechanismFor(item.isDirectory, flags, item.path),
      });
      if (!added.ok) {
        return err(fromDomain(added.error));
      }
      const candidate = findEntry(added.value, id);
      if (candidate === undefined) {
        return err(useCaseFailure('entry-not-found', id));
      }
      const outcome = enabled
        ? await this.deps.enforcer.apply(context, candidate)
        : { entry: candidate, failure: undefined };
      const updated = updateEntry(added.value, id, ownershipPatch(outcome.entry));
      if (!updated.ok) {
        return err(fromDomain(updated.error));
      }
      next = updated.value;
      created += 1;
    }

    return ok({ state: next, created });
  }
}
