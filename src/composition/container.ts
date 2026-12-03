import { type GitInspectionPort, type GitMutationPort } from '../application/ports/git';
import { type UnsavedEditorPort } from '../application/ports/interaction';
import { type JournalPort } from '../application/ports/storage';
import { BackupRestorer } from '../application/services/backup-restorer';
import { FilterEnforcer } from '../application/services/filter-enforcer';
import { MechanismReconciler } from '../application/services/mechanism-reconciler';
import { ProtectionAssessor } from '../application/services/protection-assessor';
import { RenameMigrator } from '../application/services/rename-migrator';
import { RepositoryLock } from '../application/services/repository-lock';
import { RepositoryStore } from '../application/services/repository-store';
import { StashApplier } from '../application/services/stash-application';
import { AddFilterUseCase } from '../application/usecases/add-filter';
import { ChangeFilterTypeUseCase } from '../application/usecases/change-filter-type';
import { HideFileUseCase } from '../application/usecases/hide-file';
import { InspectRepositoryUseCase } from '../application/usecases/inspect-repository';
import { ProtectedOperationUseCase } from '../application/usecases/protected-operation';
import { ReapplyDivergentUseCase } from '../application/usecases/reapply-divergent';
import { RecoverTransactionUseCase } from '../application/usecases/recover-transaction';
import { RemoveFilterUseCase } from '../application/usecases/remove-filter';
import { RevealWithinDirectoryUseCase } from '../application/usecases/reveal-within-directory';
import { RevertConflictedStashUseCase } from '../application/usecases/revert-conflicted-stash';
import {
  SetEntrySuspendedUseCase,
  SetRepositoryFiltersUseCase,
} from '../application/usecases/set-filters-state';
import { GitInspection } from '../infrastructure/git/git-inspection';
import { GitMutation } from '../infrastructure/git/git-mutation';
import { GitRunner } from '../infrastructure/git/git-runner';
import { SystemClock, UuidGenerator } from '../infrastructure/runtime';
import { ExcludeFile } from '../infrastructure/storage/exclude-file';
import { JournalFile } from '../infrastructure/storage/journal-file';
import { RegistryFile } from '../infrastructure/storage/registry-file';
import { WorkspaceFiles } from '../infrastructure/storage/workspace-files';

export type PresentationAdapters = {
  readonly editor: UnsavedEditorPort;
};

export type GitVeilServices = {
  readonly inspection: GitInspectionPort;
  readonly mutation: GitMutationPort;
  readonly store: RepositoryStore;
  readonly journal: JournalPort;
  readonly inspect: InspectRepositoryUseCase;
  readonly reapplyDivergent: ReapplyDivergentUseCase;
  readonly addFilter: AddFilterUseCase;
  readonly removeFilter: RemoveFilterUseCase;
  readonly revealWithinDirectory: RevealWithinDirectoryUseCase;
  readonly changeFilterType: ChangeFilterTypeUseCase;
  readonly setRepositoryFilters: SetRepositoryFiltersUseCase;
  readonly setEntrySuspended: SetEntrySuspendedUseCase;
  readonly protectedOperation: ProtectedOperationUseCase;
  readonly recoverTransaction: RecoverTransactionUseCase;
  readonly revertConflictedStash: RevertConflictedStashUseCase;
  readonly hideFile: HideFileUseCase;
};

export type ServiceOverrides = {
  readonly mutation?: GitMutationPort;
};

export const createServices = (
  adapters: PresentationAdapters,
  overrides: ServiceOverrides = {},
): GitVeilServices => {
  const runner = new GitRunner('git');
  const inspection = new GitInspection(runner);
  const mutation = overrides.mutation ?? new GitMutation(runner);
  const excludeFile = new ExcludeFile();
  const store = new RepositoryStore(new RegistryFile(), excludeFile);
  const files = new WorkspaceFiles();
  const enforcer = new FilterEnforcer(inspection, mutation, files);
  const lock = new RepositoryLock();
  const ids = new UuidGenerator();
  const journal = new JournalFile();
  const assessor = new ProtectionAssessor(inspection, files, adapters.editor);

  const addFilter = new AddFilterUseCase(store, enforcer, inspection, ids, lock);
  const reconciler = new MechanismReconciler(inspection, files, enforcer);
  const backups = new BackupRestorer(inspection, files);
  const renames = new RenameMigrator(inspection, enforcer);
  const stashes = new StashApplier({ inspection, mutation, files });

  return {
    inspection,
    mutation,
    store,
    journal,
    inspect: new InspectRepositoryUseCase(
      store,
      enforcer,
      inspection,
      excludeFile,
      { journal, files, lock },
    ),
    reapplyDivergent: new ReapplyDivergentUseCase(store, enforcer, inspection, journal, lock),
    addFilter,
    removeFilter: new RemoveFilterUseCase(store, enforcer, lock),
    revealWithinDirectory: new RevealWithinDirectoryUseCase({
      store, enforcer, inspection, files, ids, lock,
    }),
    changeFilterType: new ChangeFilterTypeUseCase(store, enforcer, inspection, lock),
    setRepositoryFilters: new SetRepositoryFiltersUseCase(store, enforcer, lock),
    setEntrySuspended: new SetEntrySuspendedUseCase(store, enforcer, lock, mutation),
    protectedOperation: new ProtectedOperationUseCase({
      store,
      inspection,
      mutation,
      assessor,
      files,
      journal,
      ids,
      clock: new SystemClock(),
      lock,
      reconciler,
      backups,
      renames,
      stashes,
    }),
    recoverTransaction: new RecoverTransactionUseCase({
      inspection,
      mutation,
      journal,
      lock,
      store,
      files,
      reconciler,
      backups,
      renames,
      stashes,
    }),
    revertConflictedStash: new RevertConflictedStashUseCase({
      inspection,
      mutation,
      journal,
      lock,
    }),
    hideFile: new HideFileUseCase({ inspection, mutation, store, addFilter }),
  };
};
