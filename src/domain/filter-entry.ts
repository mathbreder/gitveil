import { type FilterTarget } from './filter-target';
import { type RelativePath } from './relative-path';

export const FILTER_MECHANISMS = [ 'exclude', 'skip-worktree', 'assume-unchanged' ] as const;

export type FilterMechanism = (typeof FILTER_MECHANISMS)[number];

export const SELECTABLE_MECHANISMS: readonly FilterMechanism[] = [ 'exclude', 'skip-worktree' ];

export type FilterEntry = {
  readonly id: string;
  readonly target: FilterTarget;
  readonly mechanism: FilterMechanism;
  readonly suspended: boolean;
  readonly ownsRestriction: boolean;
  readonly ownedPaths: readonly RelativePath[];
  readonly lastError?: string | undefined;
};

export const restrictedPathsOf = (entries: readonly FilterEntry[]): RelativePath[] => [
  ...new Set<RelativePath>(
    entries.flatMap((entry): RelativePath[] => {
      switch (entry.target.kind) {
        case 'file':
          return [ entry.target.path ];
        case 'directory':
          return [ ...entry.ownedPaths ];
        case 'pattern':
          return [];
      }
    }),
  ),
];

export const FILE_ONLY_MECHANISMS: readonly FilterMechanism[] = [
  'skip-worktree',
  'assume-unchanged',
];

export const canUseMechanism = (target: FilterTarget, mechanism: FilterMechanism): boolean => {
  if (!FILE_ONLY_MECHANISMS.includes(mechanism)) {
    return true;
  }

  return target.kind === 'file';
};

export const requiresTrackedFile = (mechanism: FilterMechanism): boolean =>
  FILE_ONLY_MECHANISMS.includes(mechanism);

export const FILTER_STATUSES = [
  'active',
  'suspended',
  'divergent',
  'missing',
  'untracked',
  'failed',
  'recovery-pending',
] as const;

export type FilterStatus = (typeof FILTER_STATUSES)[number];

export type ObservedEntry = {
  readonly exists: boolean;
  readonly tracked: boolean;
  readonly applied: boolean;
  readonly failure?: string;
};

export const isDesiredApplied = (entry: FilterEntry, repositoryEnabled: boolean): boolean =>
  repositoryEnabled && !entry.suspended;

export const deriveFilterStatus = (
  entry: FilterEntry,
  repositoryEnabled: boolean,
  observed: ObservedEntry,
): FilterStatus => {
  if (observed.failure !== undefined) {
    return 'failed';
  }
  if (!observed.exists) {
    return 'missing';
  }
  if (requiresTrackedFile(entry.mechanism) && !observed.tracked) {
    return 'untracked';
  }
  const desired = isDesiredApplied(entry, repositoryEnabled);
  if (desired !== observed.applied) {
    return 'divergent';
  }

  return desired ? 'active' : 'suspended';
};
