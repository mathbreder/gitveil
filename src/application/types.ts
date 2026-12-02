import { type FilterMechanism } from '../domain/filter-entry';
import { type RelativePath } from '../domain/relative-path';
import { type RepositoryFilters } from '../domain/repository-filters';

export type RepositoryContext = {
  readonly root: string;
  readonly commonDir: string;
  readonly gitDir: string;
};

export type GitFailureCode =
  'conflict' | 'git-failed' | 'not-a-repository' | 'not-tracked' | 'permission-denied';

export type GitFailure = {
  readonly code: GitFailureCode;
  readonly message: string;
};

export type IndexFlagSnapshot = {
  readonly tracked: boolean;
  readonly skipWorktree: boolean;
  readonly assumeUnchanged: boolean;
};

export type StatusCode = '!' | '?' | ' ' | 'A' | 'C' | 'D' | 'M' | 'R' | 'U';

export type StatusEntry = {
  readonly path: string;
  readonly index: StatusCode;
  readonly worktree: StatusCode;
};

export type RegistryDocument = {
  readonly version: 1;
  readonly repositories: Readonly<Record<string, RepositoryFilters>>;
};

export type ObservedFilterState = {
  readonly mechanism: FilterMechanism;
  readonly exists: boolean;
  readonly tracked: boolean;
  readonly applied: boolean;
  readonly failure?: string;
};

export type ProtectedDecision = 'cancel' | 'continue' | 'stash';

export type ProtectedPathSet = {
  readonly tracked: readonly RelativePath[];
  readonly untracked: readonly RelativePath[];
};
