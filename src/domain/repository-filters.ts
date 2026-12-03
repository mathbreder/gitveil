import { type DomainFailure, domainFailure } from './errors';
import { canUseMechanism, type FilterEntry, type FilterMechanism } from './filter-entry';
import { type FilterTarget, targetKey } from './filter-target';
import { err, ok, type Result } from './result';

export type RepositoryFilters = {
  readonly root: string;
  readonly enabled: boolean;
  readonly entries: readonly FilterEntry[];
};

export const createRepositoryFilters = (root: string, enabled = true): RepositoryFilters => ({
  root,
  enabled,
  entries: [],
});

export const findEntry = (state: RepositoryFilters, id: string): FilterEntry | undefined =>
  state.entries.find((entry) => entry.id === id);

export const findEntryByTarget = (
  state: RepositoryFilters,
  target: FilterTarget,
): FilterEntry | undefined => {
  const key = targetKey(target);

  return state.entries.find((entry) => targetKey(entry.target) === key);
};

export const addEntry = (
  state: RepositoryFilters,
  entry: Pick<FilterEntry, 'id' | 'mechanism' | 'target'>,
): Result<RepositoryFilters, DomainFailure> => {
  if (!canUseMechanism(entry.target, entry.mechanism)) {
    return err(
      domainFailure('unsupported-mechanism', `${entry.mechanism} requires a tracked file`),
    );
  }
  if (findEntryByTarget(state, entry.target) !== undefined) {
    return err(domainFailure('duplicate-entry', targetKey(entry.target)));
  }
  const created: FilterEntry = {
    ...entry,
    suspended: false,
    ownsRestriction: false,
    ownedPaths: [],
  };

  return ok({ ...state, entries: [ ...state.entries, created ] });
};

export const removeEntry = (
  state: RepositoryFilters,
  id: string,
): Result<RepositoryFilters, DomainFailure> => {
  if (findEntry(state, id) === undefined) {
    return err(domainFailure('entry-not-found', id));
  }

  return ok({ ...state, entries: state.entries.filter((entry) => entry.id !== id) });
};

export const updateEntry = (
  state: RepositoryFilters,
  id: string,
  patch: Partial<
    Pick<FilterEntry, 'lastError' | 'mechanism' | 'ownedPaths' | 'ownsRestriction' | 'suspended'>
  >,
): Result<RepositoryFilters, DomainFailure> => {
  if (findEntry(state, id) === undefined) {
    return err(domainFailure('entry-not-found', id));
  }

  return ok({
    ...state,
    entries: state.entries.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)),
  });
};

export const retargetEntry = (
  state: RepositoryFilters,
  id: string,
  target: FilterTarget,
): Result<RepositoryFilters, DomainFailure> => {
  if (findEntry(state, id) === undefined) {
    return err(domainFailure('entry-not-found', id));
  }
  const existing = findEntryByTarget(state, target);
  if (existing !== undefined && existing.id !== id) {
    return err(domainFailure('duplicate-entry', targetKey(target)));
  }

  return ok({
    ...state,
    entries: state.entries.map((entry) => (entry.id === id
      ? { ...entry, target, ownsRestriction: false, ownedPaths: [], lastError: undefined }
      : entry)),
  });
};

export const changeMechanism = (
  state: RepositoryFilters,
  id: string,
  mechanism: FilterMechanism,
): Result<RepositoryFilters, DomainFailure> => {
  const current = findEntry(state, id);
  if (current === undefined) {
    return err(domainFailure('entry-not-found', id));
  }
  if (!canUseMechanism(current.target, mechanism)) {
    return err(domainFailure('unsupported-mechanism', `${mechanism} requires a tracked file`));
  }

  return ok({
    ...state,
    entries: state.entries.map((entry) =>
      entry.id === id ? { ...entry, mechanism, ownsRestriction: false, ownedPaths: [] } : entry),
  });
};

export const ownershipPatch = (
  entry: FilterEntry,
): Pick<FilterEntry, 'lastError' | 'ownedPaths' | 'ownsRestriction'> => ({
  ownsRestriction: entry.ownsRestriction,
  ownedPaths: entry.ownedPaths,
  lastError: entry.lastError,
});

export const setGroupSuspended = (
  state: RepositoryFilters,
  mechanism: FilterMechanism,
  suspended: boolean,
): RepositoryFilters => ({
  ...state,
  entries: state.entries.map((entry) =>
    entry.mechanism === mechanism ? { ...entry, suspended } : entry),
});

export const setRepositoryEnabled = (
  state: RepositoryFilters,
  enabled: boolean,
): RepositoryFilters => ({ ...state, enabled });
