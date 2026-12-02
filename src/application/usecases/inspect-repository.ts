import { readExternalLines, readManagedLines } from '../../domain/exclude-block';
import {
  deriveFilterStatus,
  type FilterEntry,
  type FilterStatus,
  type ObservedEntry,
} from '../../domain/filter-entry';
import { toExcludeLine } from '../../domain/filter-target';
import { type RelativePath } from '../../domain/relative-path';
import { type RepositoryFilters } from '../../domain/repository-filters';
import { type GitInspectionPort } from '../ports/git';
import { type ExcludeFilePort } from '../ports/storage';
import { type FilterEnforcer } from '../services/filter-enforcer';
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

export type RepositorySnapshot = {
  readonly context: RepositoryContext;
  readonly enabled: boolean;
  readonly entries: readonly InspectedEntry[];
  readonly externalFlags: readonly ExternalFlag[];
  readonly externalExcludeLines: readonly string[];
  readonly switchBlockers: readonly SwitchBlocker[];
};

export class InspectRepositoryUseCase {
  constructor(
    private readonly store: RepositoryStore,
    private readonly enforcer: FilterEnforcer,
    private readonly inspection: GitInspectionPort,
    private readonly excludeFile: ExcludeFilePort,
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
    const observed = await this.enforcer.observe(
      context,
      state.entries,
      new Set(readManagedLines(excludeContent)),
    );
    const entries: InspectedEntry[] = state.entries.map((entry) => {
      const current = observed.get(entry.id) ?? { exists: true, tracked: true, applied: false };

      return {
        entry,
        status: deriveFilterStatus(entry, state.enabled, current),
        observed: current,
        managedByExtension: entry.ownsRestriction || entry.mechanism === 'exclude',
      };
    });
    const registeredPaths = new Set<string>(
      state.entries.flatMap((entry): RelativePath[] =>
        entry.target.kind === 'file' ? [ entry.target.path ] : []),
    );
    const flags = await this.inspection.readIndexFlags(context.root);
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

    const filePaths = [
      ...new Set(
        state.entries.flatMap((entry): RelativePath[] =>
          entry.target.kind === 'file' ? [ entry.target.path ] : []),
      ),
    ];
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
    };
  }
}
