import { type FilterEntry, type ObservedEntry } from '../../domain/filter-entry';
import { isInsideDirectory, toExcludeLine } from '../../domain/filter-target';
import { isStagedStatus } from '../../domain/hide-decision';
import { parseRelativePath, type RelativePath } from '../../domain/relative-path';
import { type GitInspectionPort, type GitMutationPort } from '../ports/git';
import { type FileSystemPort } from '../ports/storage';
import { type GitFailure, type IndexFlagSnapshot, type RepositoryContext } from '../types';

export type EnforcementOutcome = {
  readonly entry: FilterEntry;
  readonly failure: string | undefined;
  readonly staged?: readonly string[];
};

type FlagMap = ReadonlyMap<string, IndexFlagSnapshot>;

const targetPath = (entry: FilterEntry): string =>
  entry.target.kind === 'pattern' ? entry.target.pattern : entry.target.path;

export const isFlagSet = (
  snapshot: IndexFlagSnapshot,
  mechanism: FilterEntry['mechanism'],
): boolean =>
  mechanism === 'skip-worktree'
    ? snapshot.skipWorktree
    : mechanism === 'assume-unchanged' && snapshot.assumeUnchanged;

const isCovered = (snapshot: IndexFlagSnapshot | undefined): boolean =>
  snapshot !== undefined && (snapshot.skipWorktree || snapshot.assumeUnchanged);

const trackedInside = (directory: string, flags: FlagMap): string[] =>
  [ ...flags.keys() ].filter((path) => isInsideDirectory(directory, path));

const toRelative = (path: string): RelativePath | undefined => {
  const parsed = parseRelativePath(path);

  return parsed.ok ? parsed.value : undefined;
};

const withError = (
  entry: FilterEntry,
  lastError: string | undefined,
  ownsRestriction: boolean,
): FilterEntry => ({ ...entry, ownsRestriction, lastError });

const failed = (
  entry: FilterEntry,
  code: GitFailure['code'],
  message: string,
): EnforcementOutcome => {
  const detail = `${code}: ${message}`;

  return { entry: withError(entry, detail, entry.ownsRestriction), failure: detail };
};

const failureDetail = (failure: GitFailure | undefined): string | undefined =>
  failure === undefined ? undefined : `${failure.code}: ${failure.message}`;

export class FilterEnforcer {
  constructor(
    private readonly inspection: GitInspectionPort,
    private readonly mutation: GitMutationPort,
    private readonly files: FileSystemPort,
  ) {}

  public async observe(
    context: RepositoryContext,
    entries: readonly FilterEntry[],
    excludeLines: ReadonlySet<string>,
    flags: FlagMap,
  ): Promise<Map<string, ObservedEntry>> {
    const observed = new Map<string, ObservedEntry>();
    for (const entry of entries) {
      observed.set(entry.id, await this.observeOne(context, entry, flags, excludeLines));
    }

    return observed;
  }

  public async stagedWithin(
    context: RepositoryContext,
    path: RelativePath,
  ): Promise<readonly string[]> {
    const statuses = await this.inspection.readPathStatus(context.root, path);

    return statuses.filter(isStagedStatus).map((status) => status.path);
  }

  public async apply(context: RepositoryContext, entry: FilterEntry): Promise<EnforcementOutcome> {
    if (entry.target.kind === 'directory') {
      return this.applyDirectory(context, entry, entry.target.path);
    }
    if (entry.mechanism === 'exclude') {
      return { entry: withError(entry, undefined, false), failure: undefined };
    }
    const path = entry.target.kind === 'file' ? entry.target.path : undefined;
    if (path === undefined) {
      return failed(entry, 'not-tracked', 'path target required');
    }
    const snapshot = (await this.inspection.readIndexFlags(context.root, [ path ])).get(path);
    if (!snapshot?.tracked) {
      return failed(entry, 'not-tracked', path);
    }
    if (isFlagSet(snapshot, entry.mechanism)) {
      return { entry: withError(entry, undefined, entry.ownsRestriction), failure: undefined };
    }
    const staged = await this.stagedWithin(context, path);
    if (staged.length > 0) {
      return {
        entry: withError(entry, undefined, entry.ownsRestriction),
        failure: undefined,
        staged,
      };
    }
    const result = await this.mutation.setIndexFlag(context.root, path, entry.mechanism, true);
    if (!result.ok) {
      return failed(entry, result.error.code, result.error.message);
    }

    return { entry: withError(entry, undefined, true), failure: undefined };
  }

  public async release(
    context: RepositoryContext,
    entry: FilterEntry,
  ): Promise<EnforcementOutcome> {
    if (entry.target.kind === 'directory') {
      return this.releaseDirectory(context, entry);
    }
    if (entry.mechanism === 'exclude' || !entry.ownsRestriction) {
      return { entry: withError(entry, undefined, entry.ownsRestriction), failure: undefined };
    }
    if (entry.target.kind !== 'file') {
      return failed(entry, 'not-tracked', 'path target required');
    }
    const path = entry.target.path;
    const snapshot = (await this.inspection.readIndexFlags(context.root, [ path ])).get(path);
    if (!snapshot?.tracked) {
      return { entry: withError(entry, undefined, false), failure: undefined };
    }
    const result = await this.mutation.setIndexFlag(context.root, path, entry.mechanism, false);
    if (!result.ok) {
      return failed(entry, result.error.code, result.error.message);
    }

    return { entry: withError(entry, undefined, false), failure: undefined };
  }

  private async applyDirectory(
    context: RepositoryContext,
    entry: FilterEntry,
    directory: RelativePath,
  ): Promise<EnforcementOutcome> {
    const flags = await this.inspection.readIndexFlags(context.root);
    const staged = await this.stagedWithin(context, directory);
    if (staged.length > 0) {
      return {
        entry: withError(entry, undefined, entry.ownsRestriction),
        failure: undefined,
        staged,
      };
    }
    const owned: RelativePath[] = entry.ownedPaths.filter((path) => flags.has(path));
    let failure: GitFailure | undefined;
    for (const path of trackedInside(directory, flags)) {
      if (failure !== undefined || isCovered(flags.get(path))) {
        continue;
      }
      const relative = toRelative(path);
      if (relative === undefined) {
        continue;
      }
      const result = await this.mutation.setIndexFlag(context.root, relative, 'skip-worktree', true);
      if (!result.ok) {
        failure = result.error;
        break;
      }
      owned.push(relative);
    }

    return {
      entry: {
        ...entry,
        ownedPaths: owned,
        ownsRestriction: owned.length > 0,
        lastError: failureDetail(failure),
      },
      failure: failureDetail(failure),
    };
  }

  private async releaseDirectory(
    context: RepositoryContext,
    entry: FilterEntry,
  ): Promise<EnforcementOutcome> {
    const flags = await this.inspection.readIndexFlags(context.root);
    const remaining: RelativePath[] = [];
    let failure: GitFailure | undefined;
    for (const path of entry.ownedPaths) {
      if (!flags.has(path)) {
        continue;
      }
      if (failure !== undefined) {
        remaining.push(path);
        continue;
      }
      const result = await this.mutation.setIndexFlag(context.root, path, 'skip-worktree', false);
      if (!result.ok) {
        failure = result.error;
        remaining.push(path);
      }
    }

    return {
      entry: {
        ...entry,
        ownedPaths: remaining,
        ownsRestriction: remaining.length > 0,
        lastError: failureDetail(failure),
      },
      failure: failureDetail(failure),
    };
  }

  private async observeOne(
    context: RepositoryContext,
    entry: FilterEntry,
    flags: FlagMap,
    excludeLines: ReadonlySet<string>,
  ): Promise<ObservedEntry> {
    const exists =
      entry.target.kind === 'pattern' ? true : await this.files.exists(context, targetPath(entry));
    const snapshot = entry.target.kind === 'file' ? flags.get(entry.target.path) : undefined;
    const tracked = entry.target.kind === 'file' ? (snapshot?.tracked ?? false) : true;
    const applied = this.isApplied(entry, flags, excludeLines, snapshot);
    const base: ObservedEntry = { exists, tracked, applied };

    return entry.lastError === undefined ? base : { ...base, failure: entry.lastError };
  }

  private isApplied(
    entry: FilterEntry,
    flags: FlagMap,
    excludeLines: ReadonlySet<string>,
    snapshot: IndexFlagSnapshot | undefined,
  ): boolean {
    if (entry.target.kind === 'directory') {
      const uncovered = trackedInside(entry.target.path, flags).some(
        (path) => !isCovered(flags.get(path)),
      );

      return excludeLines.has(toExcludeLine(entry.target)) && !uncovered;
    }
    if (entry.mechanism === 'exclude') {
      return excludeLines.has(toExcludeLine(entry.target));
    }

    return snapshot !== undefined && isFlagSet(snapshot, entry.mechanism);
  }
}
