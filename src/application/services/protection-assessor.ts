import { type FilterEntry } from '../../domain/filter-entry';
import {
  type InProgressOperation,
  type ProtectionAssessment,
  type RiskItem,
  type RiskReason,
} from '../../domain/protection';
import { parseRelativePath, type RelativePath } from '../../domain/relative-path';
import { type RepositoryFilters } from '../../domain/repository-filters';
import { type GitInspectionPort } from '../ports/git';
import { type UnsavedEditorPort } from '../ports/interaction';
import { type FileSystemPort } from '../ports/storage';
import { type IndexFlagSnapshot, type RepositoryContext } from '../types';

export type ProtectionPaths = {
  readonly stashPaths: readonly RelativePath[];
  readonly backupPaths: readonly RelativePath[];
  readonly flagged: ReadonlyMap<string, IndexFlagSnapshot>;
};

export type ProtectionReport = {
  readonly assessment: ProtectionAssessment;
  readonly paths: ProtectionPaths;
};

type ReasonCollector = {
  readonly reasonsByPath: Map<string, Set<RiskReason>>;
  add(path: string, reason: RiskReason): void;
};

const createCollector = (): ReasonCollector => {
  const reasonsByPath = new Map<string, Set<RiskReason>>();

  return {
    reasonsByPath,
    add(path, reason) {
      const reasons = reasonsByPath.get(path) ?? new Set<RiskReason>();
      reasons.add(reason);
      reasonsByPath.set(path, reasons);
    },
  };
};

const collectStatus = (
  collector: ReasonCollector,
  path: string,
  index: string,
  worktree: string,
): void => {
  if (index === '?' && worktree === '?') {
    collector.add(path, 'untracked-file');

    return;
  }
  if (index === '!' && worktree === '!') {
    collector.add(path, 'ignored-file');

    return;
  }
  if (index !== ' ') {
    collector.add(path, 'staged-change');
  }
};

const fileEntryPath = (entry: FilterEntry): RelativePath => {
  if (entry.target.kind !== 'file') {
    throw new TypeError('file target expected');
  }

  return entry.target.path;
};

const isHidden = (snapshot: IndexFlagSnapshot | undefined): boolean =>
  snapshot !== undefined && (snapshot.skipWorktree || snapshot.assumeUnchanged);

const isStashable = (reason: RiskReason): boolean =>
  reason === 'hidden-modification'
  || reason === 'unstaged-change'
  || reason === 'staged-change'
  || reason === 'missing-file';

const isBackupOnly = (reason: RiskReason): boolean =>
  reason === 'untracked-file' || reason === 'ignored-file';

const toPathspecs = (entries: readonly FilterEntry[]): string[] =>
  entries.map((entry) => {
    switch (entry.target.kind) {
      case 'file':
      case 'directory':
        return `:(literal)${entry.target.path}`;
      case 'pattern':
        return `:(glob)${entry.target.pattern}`;
    }
  });

export class ProtectionAssessor {
  constructor(
    private readonly inspection: GitInspectionPort,
    private readonly files: FileSystemPort,
    private readonly editor: UnsavedEditorPort,
  ) {}

  public async assess(
    context: RepositoryContext,
    state: RepositoryFilters,
    inProgress: readonly InProgressOperation[],
    conflictedPaths: readonly string[],
  ): Promise<ProtectionReport> {
    const fileEntries = state.entries.filter((entry) => entry.target.kind === 'file');
    const filePaths = fileEntries.map((entry) => fileEntryPath(entry));
    const flagged = await this.inspection.readIndexFlags(context.root, filePaths);
    const collector = createCollector();

    const worktreeChanges = await this.inspection.findWorktreeChanges(context.root, filePaths);
    for (const path of worktreeChanges) {
      collector.add(path, isHidden(flagged.get(path)) ? 'hidden-modification' : 'unstaged-change');
    }

    const status = await this.inspection.readStatus(context.root, toPathspecs(state.entries));
    for (const entry of status) {
      collectStatus(collector, entry.path, entry.index, entry.worktree);
    }

    for (const path of await this.inspection.readStagedPaths(context.root)) {
      collector.add(path, 'staged-change');
    }

    const dirty = new Set(this.editor.listDirtyFiles(context.root));
    for (const entry of fileEntries) {
      const path = fileEntryPath(entry);
      if (dirty.has(path)) {
        collector.add(path, 'unsaved-editor');
      }
      if (flagged.get(path)?.tracked === true && !(await this.files.exists(context, path))) {
        collector.add(path, 'missing-file');
      }
    }

    const risks: RiskItem[] = [ ...collector.reasonsByPath ].flatMap(([ path, reasons ]) => {
      const parsed = parseRelativePath(path);

      return parsed.ok ? [ { path: parsed.value, reasons: [ ...reasons ] } ] : [];
    });
    const registered = new Set<string>(filePaths);
    const trackedRegistered = (reason: (value: RiskReason) => boolean) =>
      risks
        .filter((risk) => registered.has(risk.path) && risk.reasons.some(reason))
        .map((risk) => risk.path);

    return {
      assessment: {
        inProgress,
        conflictedPaths,
        risks,
      },
      paths: {
        stashPaths: trackedRegistered(isStashable),
        backupPaths: trackedRegistered(isBackupOnly),
        flagged,
      },
    };
  }
}
