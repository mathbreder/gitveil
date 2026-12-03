import { type FilterMechanism } from '../../domain/filter-entry';
import { type InProgressOperation, type ProtectedOperation } from '../../domain/protection';
import { type RelativePath } from '../../domain/relative-path';
import { type RenameCandidate } from '../../domain/rename-plan';
import { type Result } from '../../domain/result';
import { type GitFailure, type IndexFlagSnapshot, type StatusEntry } from '../types';

export type RepositoryLocation = {
  readonly root: string;
  readonly commonDir: string;
  readonly gitDir: string;
};

export type StashApplyOutcome =
  | { readonly status: 'applied' }
  | { readonly status: 'conflict'; readonly conflictedPaths: readonly string[] };

export type GitInspectionPort = {
  resolveRepository(path: string): Promise<Result<RepositoryLocation, GitFailure>>;
  listVisiblePaths(root: string): Promise<readonly string[]>;
  readIndexFlags(
    root: string,
    paths?: readonly RelativePath[],
  ): Promise<ReadonlyMap<string, IndexFlagSnapshot>>;
  findWorktreeChanges(
    root: string,
    paths: readonly RelativePath[],
  ): Promise<readonly RelativePath[]>;
  readStatus(root: string, pathspecs: readonly string[]): Promise<readonly StatusEntry[]>;
  readPathStatus(root: string, path: RelativePath): Promise<readonly StatusEntry[]>;
  listIndexPathsUnder(root: string, path: RelativePath): Promise<readonly string[]>;
  listChangedPaths(root: string, from: string, to: string): Promise<readonly string[]>;
  listRenameCandidates(root: string, from: string, to: string): Promise<readonly RenameCandidate[]>;
  readHead(root: string): Promise<string | undefined>;
  readIndexBlob(root: string, path: RelativePath): Promise<string | undefined>;
  readBlobAt(root: string, revision: string, path: RelativePath): Promise<string | undefined>;
  hashWorktreeFile(root: string, path: RelativePath): Promise<string | undefined>;
  resolveObject(root: string, spec: string): Promise<string | undefined>;
  readConflictedPaths(root: string): Promise<readonly string[]>;
  readInProgressOperations(location: RepositoryLocation): Promise<readonly InProgressOperation[]>;
  listLocalBranches(root: string): Promise<readonly string[]>;
  listWorktreeRoots(root: string): Promise<readonly string[]>;
  readSwitchBlockers(
    root: string,
    paths: readonly RelativePath[],
  ): Promise<ReadonlyMap<string, readonly RelativePath[]>>;
};

export type GitMutationPort = {
  setIndexFlag(
    root: string,
    path: RelativePath,
    mechanism: Exclude<FilterMechanism, 'exclude'>,
    enabled: boolean,
  ): Promise<Result<void, GitFailure>>;
  createStash(
    root: string,
    paths: readonly RelativePath[],
    marker: string,
  ): Promise<Result<string | undefined, GitFailure>>;
  findStashCommit(root: string, marker: string): Promise<string | undefined>;
  applyStash(
    root: string,
    commit: string,
    withIndex: boolean,
  ): Promise<Result<StashApplyOutcome, GitFailure>>;
  restoreStashWorktree(
    root: string,
    commit: string,
    path: RelativePath,
  ): Promise<Result<void, GitFailure>>;
  restoreFromHead(root: string, path: RelativePath): Promise<Result<void, GitFailure>>;
  dropStash(root: string, commit: string): Promise<Result<void, GitFailure>>;
  resetMerge(root: string): Promise<Result<void, GitFailure>>;
  unstagePath(root: string, path: RelativePath): Promise<Result<void, GitFailure>>;
  removeFromIndex(root: string, path: RelativePath): Promise<Result<void, GitFailure>>;
  runOperation(root: string, operation: ProtectedOperation): Promise<Result<void, GitFailure>>;
};
