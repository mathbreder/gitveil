import { type RepositoryContext } from '../../application/types';
import {
  type ExternalFlag,
  type InspectedEntry,
  type RepositorySnapshot,
} from '../../application/usecases/inspect-repository';
import { type FilterMechanism } from '../../domain/filter-entry';

export type RepositoryNode = {
  readonly kind: 'repository';
  readonly context: RepositoryContext;
  readonly snapshot: RepositorySnapshot;
};

export type ExternalNode = {
  readonly kind: 'external';
  readonly context: RepositoryContext;
  readonly mechanism: FilterMechanism;
  readonly label: string;
};

export type EntryNode = {
  readonly kind: 'entry';
  readonly context: RepositoryContext;
  readonly inspected: InspectedEntry;
};

export type MessageNode = {
  readonly kind: 'message';
  readonly text: string;
  readonly tone: 'error' | 'info' | 'warning';
};

export type SwitchWarning = {
  readonly branch: string;
  readonly paths: readonly string[];
};

export const switchBlockerKeys = (snapshot: RepositorySnapshot): string[] =>
  snapshot.switchBlockers.map(({ branch, paths }) =>
    JSON.stringify([ snapshot.context.root, branch, paths ]));

export const switchWarningsFor = (
  snapshot: RepositorySnapshot,
  mechanism: FilterMechanism,
): SwitchWarning[] =>
  snapshot.switchBlockers.flatMap(({ branch, paths }): SwitchWarning[] => {
    const own = paths.filter((path) =>
      snapshot.entries.some(
        (item) =>
          item.entry.mechanism === mechanism
          && item.entry.target.kind === 'file'
          && item.entry.target.path === path,
      ));

    return own.length > 0 ? [ { branch, paths: own } ] : [];
  });

export type TreeNode = EntryNode | ExternalNode | MessageNode | RepositoryNode;

const isExternalFor = (flag: ExternalFlag, mechanism: FilterMechanism): boolean =>
  mechanism === 'skip-worktree' ? flag.skipWorktree : flag.assumeUnchanged;

export const externalsFor = (
  context: RepositoryContext,
  mechanism: FilterMechanism,
  snapshot: RepositorySnapshot,
  showExternal: boolean,
): ExternalNode[] => {
  if (!showExternal) {
    return [];
  }
  if (mechanism === 'exclude') {
    return snapshot.externalExcludeLines.map((line) => ({
      kind: 'external',
      context,
      mechanism,
      label: line,
    }));
  }

  return snapshot.externalFlags
    .filter((flag) => isExternalFor(flag, mechanism))
    .map((flag) => ({ kind: 'external', context, mechanism, label: flag.path }));
};

export const buildMechanismChildren = (
  node: RepositoryNode,
  mechanism: FilterMechanism,
  showExternal: boolean,
): TreeNode[] => {
  const entries: TreeNode[] = node.snapshot.entries
    .filter((inspected) => inspected.entry.mechanism === mechanism)
    .map((inspected) => ({ kind: 'entry', context: node.context, inspected }));

  return [ ...entries, ...externalsFor(node.context, mechanism, node.snapshot, showExternal) ];
};

export const countProblems = (snapshot: RepositorySnapshot): number =>
  snapshot.entries.filter(
    (item) =>
      item.status === 'failed'
      || item.status === 'divergent'
      || item.status === 'missing'
      || item.status === 'untracked',
  ).length;
