import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BackupRestorer } from '../../src/application/services/backup-restorer';
import { FilterEnforcer } from '../../src/application/services/filter-enforcer';
import { MechanismReconciler } from '../../src/application/services/mechanism-reconciler';
import { ProtectionAssessor } from '../../src/application/services/protection-assessor';
import { RenameMigrator } from '../../src/application/services/rename-migrator';
import { RepositoryLock } from '../../src/application/services/repository-lock';
import { StashApplier } from '../../src/application/services/stash-application';
import { type GitFailure } from '../../src/application/types';
import { ProtectedOperationUseCase } from '../../src/application/usecases/protected-operation';
import { err, type Result } from '../../src/domain/result';
import { SystemClock, UuidGenerator } from '../../src/infrastructure/runtime';
import { WorkspaceFiles } from '../../src/infrastructure/storage/workspace-files';
import { createRepository, createTempDirectory, git, removeDirectory, type TempRepository, writeRepoFile } from '../support/git-fixture';
import { createHarness, FixedEditor, type Harness } from '../support/harness';
import {
  directoryTarget,
  fileTarget,
  flagOf,
  isTracked,
  porcelain,
  readText,
} from '../support/repo-state';

const suspendedOf = async (harness: Harness): Promise<boolean> => {
  const snapshot = await harness.services.inspect.execute(harness.context);

  return snapshot.entries[0]?.entry.suspended === true;
};

describe('resuming hidden items that now have staged changes', () => {
  let fixture: TempRepository;
  let harness: Harness;

  beforeEach(() => {
    fixture = createRepository('resume');
  });

  afterEach(() => fixture.cleanup());

  it('asks before Skip Worktree is applied to a file that became staged, and keeps it suspended until confirmed', async () => {
    writeRepoFile(fixture.root, 'a.txt', 'base\n');
    git(fixture.root, [ 'add', '--', 'a.txt' ]);
    git(fixture.root, [ 'commit', '-q', '-m', 'a' ]);
    harness = await createHarness(fixture.root);
    writeRepoFile(fixture.root, 'a.txt', 'local\n');
    await harness.services.hideFile.hide(harness.context, fileTarget('a.txt'), { confirmUnstage: false });
    const [ item ] = (await harness.services.inspect.execute(harness.context)).entries;
    const id = item?.entry.id ?? '';
    await harness.services.setEntrySuspended.execute(harness.context, id, true);
    git(fixture.root, [ 'add', '--', 'a.txt' ]);

    const first = await harness.services.setEntrySuspended.execute(harness.context, id, false);

    expect(first).toEqual({ ok: true, value: { kind: 'needs-confirmation', paths: [ 'a.txt' ] } });
    expect(git(fixture.root, [ 'diff', '--cached', '--name-only' ]).trim()).toBe('a.txt');
    expect(flagOf(fixture.root, 'a.txt')).toBe('H');
    expect(await suspendedOf(harness)).toBe(true);

    const confirmed = await harness.services.setEntrySuspended.execute(
      harness.context,
      id,
      false,
      { confirmUnstage: true },
    );

    expect(confirmed).toMatchObject({ ok: true, value: { kind: 'changed' } });
    expect(git(fixture.root, [ 'diff', '--cached', '--name-only' ]).trim()).toBe('');
    expect(flagOf(fixture.root, 'a.txt')).toBe('S');
    expect(readText(fixture.root, 'a.txt')).toBe('local\n');
    expect(await suspendedOf(harness)).toBe(false);
  });

  it('asks before resuming a folder with a staged file inside and keeps the staged content', async () => {
    writeRepoFile(fixture.root, 'pasta/tracked.txt', 'base\n');
    writeRepoFile(fixture.root, 'pasta/second.txt', 'base\n');
    git(fixture.root, [ 'add', '--', 'pasta' ]);
    git(fixture.root, [ 'commit', '-q', '-m', 'pasta' ]);
    harness = await createHarness(fixture.root);
    await harness.services.hideFile.hide(harness.context, directoryTarget('pasta'), { confirmUnstage: false });
    const [ item ] = (await harness.services.inspect.execute(harness.context)).entries;
    const id = item?.entry.id ?? '';
    await harness.services.setEntrySuspended.execute(harness.context, id, true);
    writeRepoFile(fixture.root, 'pasta/tracked.txt', 'staged\n');
    git(fixture.root, [ 'add', '--', 'pasta/tracked.txt' ]);

    const first = await harness.services.setEntrySuspended.execute(harness.context, id, false);

    expect(first).toEqual({
      ok: true,
      value: { kind: 'needs-confirmation', paths: [ 'pasta/tracked.txt' ] },
    });
    expect(flagOf(fixture.root, 'pasta/second.txt')).toBe('H');
    expect(git(fixture.root, [ 'diff', '--cached', '--name-only' ]).trim()).toBe('pasta/tracked.txt');

    const confirmed = await harness.services.setEntrySuspended.execute(
      harness.context,
      id,
      false,
      { confirmUnstage: true },
    );

    expect(confirmed).toMatchObject({ ok: true, value: { kind: 'changed' } });
    expect(git(fixture.root, [ 'diff', '--cached', '--name-only' ]).trim()).toBe('');
    expect(flagOf(fixture.root, 'pasta/tracked.txt')).toBe('S');
    expect(flagOf(fixture.root, 'pasta/second.txt')).toBe('S');
    expect(readText(fixture.root, 'pasta/tracked.txt')).toBe('staged\n');
  });

  it('does not hide staged changes when the whole repository is enabled again, and reports the item', async () => {
    writeRepoFile(fixture.root, 'pasta/tracked.txt', 'base\n');
    git(fixture.root, [ 'add', '--', 'pasta' ]);
    git(fixture.root, [ 'commit', '-q', '-m', 'pasta' ]);
    harness = await createHarness(fixture.root);
    await harness.services.hideFile.hide(harness.context, directoryTarget('pasta'), { confirmUnstage: false });
    await harness.services.setRepositoryFilters.execute(harness.context, false);
    writeRepoFile(fixture.root, 'pasta/tracked.txt', 'staged\n');
    git(fixture.root, [ 'add', '--', 'pasta/tracked.txt' ]);

    const result = await harness.services.setRepositoryFilters.execute(harness.context, true);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.failures).toEqual([ expect.objectContaining({ detail: 'staged-changes: pasta/tracked.txt' }) ]);
    }
    expect(git(fixture.root, [ 'diff', '--cached', '--name-only' ]).trim()).toBe('pasta/tracked.txt');
    expect(flagOf(fixture.root, 'pasta/tracked.txt')).toBe('H');
  });
});

describe('backups that could not be restored', () => {
  let fixture: TempRepository;

  beforeEach(() => {
    fixture = createRepository('backup-pending');
  });

  afterEach(() => fixture.cleanup());

  it('keeps the local copy in a backup and reports it when the restore fails', async () => {
    git(fixture.root, [ 'checkout', '-q', '-b', 'adds' ]);
    writeRepoFile(fixture.root, 'd.txt', 'from branch\n');
    git(fixture.root, [ 'add', '--', 'd.txt' ]);
    git(fixture.root, [ 'commit', '-q', '-m', 'add d' ]);
    git(fixture.root, [ 'checkout', '-q', 'main' ]);
    const harness = await createHarness(fixture.root);
    writeRepoFile(fixture.root, 'd.txt', 'local draft\n');
    await harness.services.addFilter.execute({
      context: harness.context,
      target: fileTarget('d.txt'),
      mechanism: 'exclude',
    });

    class FailingRestoreFiles extends WorkspaceFiles {
      public override restoreBackup(): Promise<Result<void, GitFailure>> {
        return Promise.resolve(err({ code: 'git-failed', message: 'simulated restore failure' }));
      }
    }
    const files = new FailingRestoreFiles();
    const inspection = harness.services.inspection;
    const mutation = harness.services.mutation;
    const operation = new ProtectedOperationUseCase({
      store: harness.services.store,
      inspection,
      mutation,
      assessor: new ProtectionAssessor(inspection, files, new FixedEditor()),
      files,
      journal: harness.services.journal,
      ids: new UuidGenerator(),
      clock: new SystemClock(),
      lock: new RepositoryLock(),
      reconciler: new MechanismReconciler(
        inspection,
        files,
        new FilterEnforcer(inspection, mutation, files),
      ),
      backups: new BackupRestorer(inspection, files),
      renames: new RenameMigrator(inspection, new FilterEnforcer(inspection, mutation, files)),
      stashes: new StashApplier({ inspection, mutation, files }),
    });

    const outcome = await operation.execute(harness.context, { kind: 'checkout', ref: 'adds' });

    expect(outcome).toMatchObject({
      kind: 'completed',
      recoveryPending: { paths: [ 'd.txt' ] },
    });
    if (outcome.kind !== 'completed' || outcome.recoveryPending === undefined) {
      throw new Error('expected a pending recovery');
    }
    expect(readText(fixture.root, 'd.txt')).toBe('from branch\n');
    const kept = join(outcome.recoveryPending.backupDirectory, 'd.txt');
    expect(existsSync(kept)).toBe(true);
    expect(readFileSync(kept, 'utf8')).toBe('local draft\n');
    const transactionDirs = readdirSync(join(fixture.root, '.git', 'gitveil', 'backups'));
    expect(transactionDirs).toHaveLength(1);
  });
});

describe('transitions that must not change unrelated state', () => {
  let fixture: TempRepository;

  beforeEach(() => {
    fixture = createRepository('unrelated');
  });

  afterEach(() => fixture.cleanup());

  it('keeps a legacy assume-unchanged registration as it was after a protected operation', async () => {
    writeRepoFile(fixture.root, 'legacy.txt', 'base\n');
    git(fixture.root, [ 'add', '--', 'legacy.txt' ]);
    git(fixture.root, [ 'commit', '-q', '-m', 'legacy' ]);
    git(fixture.root, [ 'branch', 'other' ]);
    const harness = await createHarness(fixture.root);
    await harness.services.addFilter.execute({
      context: harness.context,
      target: fileTarget('legacy.txt'),
      mechanism: 'assume-unchanged',
    });

    const outcome = await harness.services.protectedOperation.execute(harness.context, {
      kind: 'checkout',
      ref: 'other',
    });

    expect(outcome).toMatchObject({ kind: 'completed' });
    const [ item ] = (await harness.services.inspect.execute(harness.context)).entries;
    expect(item?.entry.mechanism).toBe('assume-unchanged');
    expect(flagOf(fixture.root, 'legacy.txt')).toBe('h');
    expect(porcelain(fixture.root)).toEqual([]);
  });

  it('keeps hidden state of a Git worktree separate from the main checkout', async () => {
    writeRepoFile(fixture.root, 'a.txt', 'base\n');
    git(fixture.root, [ 'add', '--', 'a.txt' ]);
    git(fixture.root, [ 'commit', '-q', '-m', 'a' ]);
    const parent = createTempDirectory('worktree');
    const worktree = join(parent, 'wt');
    git(fixture.root, [ 'worktree', 'add', '-q', '-b', 'wt-branch', worktree ]);
    try {
      const mainHarness = await createHarness(fixture.root);
      const worktreeHarness = await createHarness(worktree);
      writeRepoFile(worktree, 'a.txt', 'local\n');

      await worktreeHarness.services.hideFile.hide(worktreeHarness.context, fileTarget('a.txt'), {
        confirmUnstage: false,
      });

      expect(flagOf(worktree, 'a.txt')).toBe('S');
      expect(flagOf(fixture.root, 'a.txt')).toBe('H');
      expect((await mainHarness.services.inspect.execute(mainHarness.context)).entries).toEqual([]);
      expect((await worktreeHarness.services.inspect.execute(worktreeHarness.context)).entries)
        .toHaveLength(1);
      expect(isTracked(worktree, 'a.txt')).toBe(true);
    } finally {
      git(fixture.root, [ 'worktree', 'remove', '--force', worktree ]);
      removeDirectory(parent);
    }
  });
});
