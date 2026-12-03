import { readExternalLines, readManagedLines } from '../../domain/exclude-block';
import {
  deriveFilterStatus,
  type FilterEntry,
  type FilterStatus,
  type ObservedEntry,
  restrictedPathsOf,
} from '../../domain/filter-entry';
import { isInsideDirectory, toExcludeLine } from '../../domain/filter-target';
import { type ProtectedOperation } from '../../domain/protection';
import { type RelativePath } from '../../domain/relative-path';
import { type RepositoryFilters } from '../../domain/repository-filters';
import { isRecoverable, type TransactionStage } from '../../domain/transaction';
import { type GitInspectionPort } from '../ports/git';
import { type ExcludeFilePort, type FileSystemPort, type JournalPort } from '../ports/storage';
import { type FilterEnforcer } from '../services/filter-enforcer';
import { type RepositoryLock } from '../services/repository-lock';
import { type RepositoryStore } from '../services/repository-store';
import { type RepositoryContext } from '../types';

export type InspectedEntry = {
  readonly entry: FilterEntry;
  readonly status: FilterStatus;
  readonly observed: ObservedEntry;
  readonly managedByExtension: boolean;
};

export type ExternalFlag = {
  readonly path: string;
  readonly skipWorktree: boolean;
  readonly assumeUnchanged: boolean;
};

export type SwitchBlocker = {
  readonly branch: string;
  readonly paths: readonly RelativePath[];
};

export type RecoverySummary = {
  readonly transactionId: string;
  readonly operation: ProtectedOperation;
  readonly stage: TransactionStage;
  readonly affectedPaths: readonly string[];
  readonly conflictedPaths: readonly string[];
  readonly backupPaths: readonly string[];
  readonly backupDirectory: string;
};

export type RepositorySnapshot = {
  readonly context: RepositoryContext;
  readonly enabled: boolean;
  readonly entries: readonly InspectedEntry[];
  readonly externalFlags: readonly ExternalFlag[];
  readonly externalExcludeLines: readonly string[];
  readonly switchBlockers: readonly SwitchBlocker[];
  readonly recovery: RecoverySummary | undefined;
};

const touchesPending = (entry: FilterEntry, pendingPaths: readonly string[]): boolean => {
  if (entry.target.kind === 'file') {
    return pendingPaths.includes(entry.target.path);
  }
  if (entry.target.kind === 'directory') {
    const directory = entry.target.path;

    return pendingPaths.some((path) => isInsideDirectory(directory, path));
  }

  return false;
};

export type InspectRecoveryPorts = {
  readonly journal: JournalPort;
  readonly files: FileSystemPort;
  readonly lock: RepositoryLock;
};

export class InspectRepositoryUseCase {
  constructor(
    private readonly store: RepositoryStore,
    private readonly enforcer: FilterEnforcer,
    private readonly inspection: GitInspectionPort,
    private readonly excludeFile: ExcludeFilePort,
    private readonly recovery: InspectRecoveryPorts,
  ) {}

  public async execute(context: RepositoryContext): Promise<RepositorySnapshot> {
    const document = await this.store.loadDocument(context);
    const state: RepositoryFilters = this.store.stateFor(document, context.root);
    const excludeContent = await this.excludeFile.read(context);
    const managedExcludeLines = new Set(
      state.entries
        .filter((entry) => entry.mechanism === 'exclude')
        .map((entry) => toExcludeLine(entry.target)),
    );
    const flags = await this.inspection.readIndexFlags(context.root);
    const observed = await this.enforcer.observe(
      context,
      state.entries,
      new Set(readManagedLines(excludeContent)),
      flags,
    );
    const recovery = await this.recoverySummary(context);
    const pendingPaths = recovery?.affectedPaths ?? [];
    const entries: InspectedEntry[] = state.entries.map((entry) => {
      const current = observed.get(entry.id) ?? { exists: true, tracked: true, applied: false };

      return {
        entry,
        status: touchesPending(entry, pendingPaths)
          ? 'recovery-pending'
          : deriveFilterStatus(entry, state.enabled, current),
        observed: current,
        managedByExtension: entry.ownsRestriction || entry.mechanism === 'exclude',
      };
    });
    const registeredPaths = new Set<string>(restrictedPathsOf(state.entries));
    const externalFlags: ExternalFlag[] = [];
    for (const [ path, snapshot ] of flags) {
      if (registeredPaths.has(path) || (!snapshot.skipWorktree && !snapshot.assumeUnchanged)) {
        continue;
      }
      externalFlags.push({
        path,
        skipWorktree: snapshot.skipWorktree,
        assumeUnchanged: snapshot.assumeUnchanged,
      });
    }

    const filePaths = restrictedPathsOf(state.entries);
    const blockers = await this.inspection.readSwitchBlockers(context.root, filePaths);

    return {
      context,
      enabled: state.enabled,
      entries,
      externalFlags,
      externalExcludeLines: readExternalLines(excludeContent).filter(
        (line) => !managedExcludeLines.has(line),
      ),
      switchBlockers: [ ...blockers ].map(([ branch, paths ]) => ({ branch, paths })),
      recovery,
    };
  }

  private async recoverySummary(context: RepositoryContext): Promise<RecoverySummary | undefined> {
    if (this.recovery.lock.isBusy(context.commonDir)) {
      return undefined;
    }
    const transaction = await this.recovery.journal.read(context);
    if (transaction === undefined || !isRecoverable(transaction)) {
      return undefined;
    }
    const paths = new Set([ ...transaction.conflictedPaths, ...transaction.backupPaths ]);
    const affectedPaths = [ ...paths ];

    return {
      transactionId: transaction.id,
      operation: transaction.operation,
      stage: transaction.stage,
      affectedPaths,
      conflictedPaths: transaction.conflictedPaths,
      backupPaths: transaction.backupPaths,
      backupDirectory: this.recovery.files.backupDirectory(context, transaction.id),
    };
  }
}

