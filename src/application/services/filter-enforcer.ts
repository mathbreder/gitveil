import { type FilterEntry, type ObservedEntry } from '../../domain/filter-entry';
import { toExcludeLine } from '../../domain/filter-target';
import { type RelativePath } from '../../domain/relative-path';
import { type GitInspectionPort, type GitMutationPort } from '../ports/git';
import { type FileSystemPort } from '../ports/storage';
import { type GitFailure, type IndexFlagSnapshot, type RepositoryContext } from '../types';

export type EnforcementOutcome = {
  readonly entry: FilterEntry;
  readonly failure: string | undefined;
};

const targetPath = (entry: FilterEntry): string =>
  entry.target.kind === 'pattern' ? entry.target.pattern : entry.target.path;

export const isFlagSet = (
  snapshot: IndexFlagSnapshot,
  mechanism: FilterEntry['mechanism'],
): boolean =>
  mechanism === 'skip-worktree'
    ? snapshot.skipWorktree
    : mechanism === 'assume-unchanged' && snapshot.assumeUnchanged;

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
  ) {
    const fileEntryPaths = entries.flatMap((entry): RelativePath[] =>
      entry.target.kind === 'file' ? [ entry.target.path ] : []);
    const flags = await this.inspection.readIndexFlags(context.root, fileEntryPaths);
    const observed = new Map<string, ObservedEntry>();
    for (const entry of entries) {
      observed.set(entry.id, await this.observeOne(context, entry, flags, excludeLines));
    }

    return observed;
  }

  public async apply(context: RepositoryContext, entry: FilterEntry): Promise<EnforcementOutcome> {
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
    if (entry.mechanism === 'exclude' || !entry.ownsRestriction) {
      return { entry: withError(entry, undefined, entry.ownsRestriction), failure: undefined };
    }
    if (entry.target.kind !== 'file') {
      return failed(entry, 'not-tracked', 'path target required');
    }
    const result = await this.mutation.setIndexFlag(
      context.root,
      entry.target.path,
      entry.mechanism,
      false,
    );
    if (!result.ok) {
      return failed(entry, result.error.code, result.error.message);
    }

    return { entry: withError(entry, undefined, false), failure: undefined };
  }

  private async observeOne(
    context: RepositoryContext,
    entry: FilterEntry,
    flags: ReadonlyMap<string, IndexFlagSnapshot>,
    excludeLines: ReadonlySet<string>,
  ): Promise<ObservedEntry> {
    const exists =
      entry.target.kind === 'pattern' ? true : await this.files.exists(context, targetPath(entry));
    const snapshot = entry.target.kind === 'file' ? flags.get(entry.target.path) : undefined;
    const tracked = entry.target.kind === 'file' ? (snapshot?.tracked ?? false) : true;
    const applied =
      entry.mechanism === 'exclude'
        ? excludeLines.has(toExcludeLine(entry.target))
        : snapshot !== undefined && isFlagSet(snapshot, entry.mechanism);
    const base: ObservedEntry = { exists, tracked, applied };

    return entry.lastError === undefined ? base : { ...base, failure: entry.lastError };
  }
}
