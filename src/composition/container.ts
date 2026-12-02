import { type GitInspectionPort, type GitMutationPort } from '../application/ports/git';
import {
  type ProtectionDecisionPort,
  type UnsavedEditorPort,
} from '../application/ports/interaction';
import { type JournalPort } from '../application/ports/storage';
import { FilterEnforcer } from '../application/services/filter-enforcer';
import { ProtectionAssessor } from '../application/services/protection-assessor';
import { RepositoryLock } from '../application/services/repository-lock';
import { RepositoryStore } from '../application/services/repository-store';
import { AddFilterUseCase } from '../application/usecases/add-filter';
import { ChangeFilterTypeUseCase } from '../application/usecases/change-filter-type';
import { InspectRepositoryUseCase } from '../application/usecases/inspect-repository';
import { ProtectedOperationUseCase } from '../application/usecases/protected-operation';
import { RecoverTransactionUseCase } from '../application/usecases/recover-transaction';
import { RemoveFilterUseCase } from '../application/usecases/remove-filter';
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
  readonly decisions: ProtectionDecisionPort;
};

export type GitVeilServices = {
  readonly inspection: GitInspectionPort;
  readonly mutation: GitMutationPort;
  readonly store: RepositoryStore;
  readonly journal: JournalPort;
  readonly inspect: InspectRepositoryUseCase;
  readonly addFilter: AddFilterUseCase;
  readonly removeFilter: RemoveFilterUseCase;
  readonly changeFilterType: ChangeFilterTypeUseCase;
  readonly setRepositoryFilters: SetRepositoryFiltersUseCase;
  readonly setEntrySuspended: SetEntrySuspendedUseCase;
  readonly protectedOperation: ProtectedOperationUseCase;
  readonly recoverTransaction: RecoverTransactionUseCase;
};

export const createServices = (adapters: PresentationAdapters): GitVeilServices => {
  const runner = new GitRunner('git');
  const inspection = new GitInspection(runner);
  const mutation = new GitMutation(runner);
  const excludeFile = new ExcludeFile();
  const store = new RepositoryStore(new RegistryFile(), excludeFile);
  const files = new WorkspaceFiles();
  const enforcer = new FilterEnforcer(inspection, mutation, files);
  const lock = new RepositoryLock();
  const ids = new UuidGenerator();
  const journal = new JournalFile();
  const assessor = new ProtectionAssessor(inspection, files, adapters.editor);

  return {
    inspection,
    mutation,
    store,
    journal,
    inspect: new InspectRepositoryUseCase(store, enforcer, inspection, excludeFile),
    addFilter: new AddFilterUseCase(store, enforcer, inspection, ids, lock),
    removeFilter: new RemoveFilterUseCase(store, enforcer, lock),
    changeFilterType: new ChangeFilterTypeUseCase(store, enforcer, inspection, lock),
    setRepositoryFilters: new SetRepositoryFiltersUseCase(store, enforcer, lock),
    setEntrySuspended: new SetEntrySuspendedUseCase(store, enforcer, lock),
    protectedOperation: new ProtectedOperationUseCase({
      store,
      inspection,
      mutation,
      assessor,
      files,
      journal,
      decisions: adapters.decisions,
      ids,
      clock: new SystemClock(),
      lock,
    }),
    recoverTransaction: new RecoverTransactionUseCase({ inspection, mutation, journal, lock }),
  };
};
