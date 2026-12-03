import { type FilterEntry } from './filter-entry';
import { createFileTarget, isInsideDirectory } from './filter-target';

export type RenameCandidate = {
  readonly kind: 'copy' | 'rename';
  readonly score: number;
  readonly source: string;
  readonly target: string;
};

export type RenameMigration = {
  readonly entryId: string;
  readonly from: string;
  readonly to: string;
};

export type UnmigratedReason =
  | 'ambiguous'
  | 'destination-managed'
  | 'left-folder'
  | 'low-similarity';

export type UnmigratedRename = {
  readonly from: string;
  readonly to: string;
  readonly reason: UnmigratedReason;
};

export type RenamePlan = {
  readonly migrations: readonly RenameMigration[];
  readonly unmigrated: readonly UnmigratedRename[];
};

export const MIN_MIGRATION_SCORE = 90;

const countWhere = (
  candidates: readonly RenameCandidate[],
  predicate: (candidate: RenameCandidate) => boolean,
): number => candidates.filter(predicate).length;

const fileEntryFor = (entries: readonly FilterEntry[], path: string): FilterEntry | undefined =>
  entries.find((entry) => entry.target.kind === 'file' && entry.target.path === path);

const insideManagedDirectory = (entries: readonly FilterEntry[], path: string): boolean =>
  entries.some((entry) =>
    entry.target.kind === 'directory' && isInsideDirectory(entry.target.path, path));

const classify = (
  entries: readonly FilterEntry[],
  candidates: readonly RenameCandidate[],
  rename: RenameCandidate,
): UnmigratedReason | undefined => {
  const sharedSource = countWhere(candidates, (other) => other.source === rename.source) > 1;
  const sharedTarget = countWhere(candidates, (other) => other.target === rename.target) > 1;
  const copied = candidates.some((other) =>
    other.kind === 'copy' && other.source === rename.source);
  if (sharedSource || sharedTarget || copied) {
    return 'ambiguous';
  }
  if (rename.score < MIN_MIGRATION_SCORE) {
    return 'low-similarity';
  }
  if (fileEntryFor(entries, rename.target) !== undefined) {
    return 'destination-managed';
  }

  return undefined;
};

export const planRenameMigrations = (
  entries: readonly FilterEntry[],
  candidates: readonly RenameCandidate[],
): RenamePlan => {
  const migrations: RenameMigration[] = [];
  const unmigrated: UnmigratedRename[] = [];
  for (const rename of candidates) {
    if (rename.kind !== 'rename') {
      continue;
    }
    const entry = fileEntryFor(entries, rename.source);
    if (entry === undefined) {
      if (
        insideManagedDirectory(entries, rename.source)
        && !insideManagedDirectory(entries, rename.target)
      ) {
        unmigrated.push({ from: rename.source, to: rename.target, reason: 'left-folder' });
      }
      continue;
    }
    if (!createFileTarget(rename.target).ok) {
      continue;
    }
    const reason = classify(entries, candidates, rename);
    if (reason === undefined) {
      migrations.push({ entryId: entry.id, from: rename.source, to: rename.target });
    } else {
      unmigrated.push({ from: rename.source, to: rename.target, reason });
    }
  }

  return { migrations, unmigrated };
};
