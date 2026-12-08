import { type RepositoryContext } from '../../application/types';
import {
  type ExternalFlag,
  type InspectedEntry,
  type RecoverySummary,
  type RepositorySnapshot,
} from '../../application/usecases/inspect-repository';
import { FILTER_MECHANISMS, type FilterMechanism } from '../../domain/filter-entry';
import { targetLabel } from '../../domain/filter-target';

export type RepositoryNode = {
  readonly kind: 'repository';
  readonly context: RepositoryContext;
  readonly snapshot: RepositorySnapshot;
  readonly displayLabel?: string;
};

export type ExternalNode = {
  readonly kind: 'external';
  readonly context: RepositoryContext;
  readonly mechanism: FilterMechanism;
  readonly label: string;
  readonly rawValue: string;
};

export type EntryNode = {
  readonly kind: 'entry';
  readonly context: RepositoryContext;
  readonly inspected: InspectedEntry;
  readonly label: string;
};

export type FolderNode = {
  readonly kind: 'folder';
  readonly context: RepositoryContext;
  readonly name: string;
  readonly path: string;
  readonly children: readonly TreeNode[];
};

export type PlaceholderNode = {
  readonly kind: 'placeholder';
  readonly text: string;
  readonly id?: string;
};

export type MessageNode = {
  readonly kind: 'message';
  readonly text: string;
  readonly tone: 'error' | 'info' | 'warning';
  readonly id?: string;
};

export type SwitchWarning = {
  readonly branch: string;
  readonly paths: readonly string[];
};

const pathsOwnedBy = (snapshot: RepositorySnapshot, mechanism: FilterMechanism): string[] =>
  snapshot.entries.flatMap(({ entry }): string[] => {
    if (entry.target.kind === 'file') {
      return entry.mechanism === mechanism ? [ entry.target.path ] : [];
    }
    if (entry.target.kind === 'directory') {
      return mechanism === 'skip-worktree' ? [ ...entry.ownedPaths ] : [];
    }

    return [];
  });

export const switchWarningsFor = (
  snapshot: RepositorySnapshot,
  mechanism: FilterMechanism,
): SwitchWarning[] =>
  snapshot.switchBlockers.flatMap(({ branch, paths }): SwitchWarning[] => {
    const owned = new Set<string>(pathsOwnedBy(snapshot, mechanism));
    const own = paths.filter((path) => owned.has(path));

    return own.length > 0 ? [ { branch, paths: own } ] : [];
  });

export type RecoveryActionKind = 'backup' | 'recover' | 'revert';

export type RecoveryNode = {
  readonly kind: 'recovery';
  readonly repository: RepositoryNode;
  readonly recovery: RecoverySummary;
};

export type RecoveryActionNode = {
  readonly kind: 'recovery-action';
  readonly repository: RepositoryNode;
  readonly action: RecoveryActionKind;
  readonly backupDirectory: string | undefined;
};

export type TreeNode =
  | EntryNode
  | ExternalNode
  | FolderNode
  | MessageNode
  | PlaceholderNode
  | RecoveryActionNode
  | RecoveryNode
  | RepositoryNode;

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
      rawValue: line,
    }));
  }

  return snapshot.externalFlags
    .filter((flag) => isExternalFor(flag, mechanism))
    .map((flag) => ({
      kind: 'external',
      context,
      mechanism,
      label: flag.path,
      rawValue: flag.path,
    }));
};

export const recoveryActionsFor = (node: RecoveryNode): RecoveryActionNode[] => {
  const actions: RecoveryActionNode[] = [ { kind: 'recovery-action', repository: node.repository, action: 'recover', backupDirectory: undefined } ];
  if (node.recovery.conflictedPaths.length > 0) {
    actions.push({ kind: 'recovery-action', repository: node.repository, action: 'revert', backupDirectory: undefined });
  }
  if (node.recovery.backupPaths.length > 0) {
    actions.push({
      kind: 'recovery-action',
      repository: node.repository,
      action: 'backup',
      backupDirectory: node.recovery.backupDirectory,
    });
  }

  return actions;
};

type LeafSpec = {
  readonly path: string | undefined;
  readonly directory: boolean;
  readonly label: string;
  readonly make: (label: string) => TreeNode;
};

type FolderBucket = {
  readonly name: string;
  readonly path: string;
  readonly folders: Map<string, FolderBucket>;
  readonly leaves: Array<{
    readonly name: string;
    readonly directory: boolean;
    readonly make: (label: string) => TreeNode;
  }>;
};

const newBucket = (name: string, path: string): FolderBucket => ({
  name,
  path,
  folders: new Map(),
  leaves: [],
});

const insertLeaf = (root: FolderBucket, leaf: LeafSpec): void => {
  const segments = (leaf.path ?? '').split('/').filter((segment) => segment.length > 0);
  const name = segments.pop() ?? leaf.label;
  let current = root;
  let path = '';
  for (const segment of segments) {
    path = path.length === 0 ? segment : `${path}/${segment}`;
    let next = current.folders.get(segment);
    if (next === undefined) {
      next = newBucket(segment, path);
      current.folders.set(segment, next);
    }
    current = next;
  }
  current.leaves.push({ name, directory: leaf.directory, make: leaf.make });
};

const bucketNodes = (context: RepositoryContext, bucket: FolderBucket): TreeNode[] => {
  const folders = [ ...bucket.folders.values() ].map((folder) => {
    const node: FolderNode = {
      kind: 'folder',
      context,
      name: folder.name,
      path: folder.path,
      children: bucketNodes(context, folder),
    };

    return { name: folder.name, directoryFirst: true, node };
  });
  const leaves = [ ...bucket.leaves ].map((leaf) => ({
    name: leaf.name,
    directoryFirst: leaf.directory,
    node: leaf.make(leaf.name),
  }));

  return [ ...folders, ...leaves ]
    .sort((left, right) =>
      Number(right.directoryFirst) - Number(left.directoryFirst)
      || left.name.localeCompare(right.name))
    .map((item) => item.node);
};

export const buildHiddenChildren = (node: RepositoryNode, showExternal: boolean): TreeNode[] => {
  const recovery: TreeNode[] = node.snapshot.recovery === undefined
    ? []
    : [ { kind: 'recovery', repository: node, recovery: node.snapshot.recovery } ];
  const entries: LeafSpec[] = node.snapshot.entries.map((inspected) => ({
    path: inspected.entry.target.kind === 'pattern' ? undefined : inspected.entry.target.path,
    directory: inspected.entry.target.kind === 'directory',
    label: targetLabel(inspected.entry.target),
    make: (label): TreeNode => ({ kind: 'entry', context: node.context, inspected, label }),
  }));
  const externals: LeafSpec[] = FILTER_MECHANISMS.flatMap((mechanism) =>
    externalsFor(node.context, mechanism, node.snapshot, showExternal)).map((external) => ({
    path: external.mechanism === 'exclude' ? undefined : external.label,
    directory: false,
    label: external.label,
    make: (label): TreeNode => ({ ...external, label }),
  }));
  const root = newBucket('', '');
  [ ...entries, ...externals ].forEach((leaf) => insertLeaf(root, leaf));

  return [ ...recovery, ...bucketNodes(node.context, root) ];
};

export const countProblems = (snapshot: RepositorySnapshot): number =>
  snapshot.entries.filter(
    (item) =>
      item.status === 'failed'
      || item.status === 'divergent'
      || item.status === 'missing'
      || item.status === 'recovery-pending'
      || item.status === 'untracked',
  ).length;
