import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BackupRestorer } from '../../src/application/services/backup-restorer';
import { FilterEnforcer } from '../../src/application/services/filter-enforcer';
import { MechanismReconciler } from '../../src/application/services/mechanism-reconciler';
import { ProtectionAssessor } from '../../src/application/services/protection-assessor';
import { RenameMigrator } from '../../src/application/services/rename-migrator';
import { RepositoryLock } from '../../src/application/services/repository-lock';
import { StashApplier } from '../../src/application/services/stash-application';
import { ProtectedOperationUseCase, type ProtectedOutcome } from '../../src/application/usecases/protected-operation';
import { GitMutation } from '../../src/infrastructure/git/git-mutation';
import { GitRunner } from '../../src/infrastructure/git/git-runner';
import { SystemClock, UuidGenerator } from '../../src/infrastructure/runtime';
import { WorkspaceFiles } from '../../src/infrastructure/storage/workspace-files';
import { createRepository, git, type TempRepository, writeRepoFile } from '../support/git-fixture';
import { createHarness, FixedEditor, type Harness } from '../support/harness';
import {
  directoryTarget,
  fileTarget,
  flagOf,
  porcelain,
  readBytes,
  readText,
  stashCount,
} from '../support/repo-state';

const checkout = (harness: Harness, ref: string): Promise<ProtectedOutcome> =>
  harness.services.protectedOperation.execute(harness.context, { kind: 'checkout', ref });

const commitFiles = (root: string, message: string, files: Record<string, string>): void => {
  for (const [ path, content ] of Object.entries(files)) {
    writeRepoFile(root, path, content);
  }
  git(root, [ 'add', '--', ...Object.keys(files) ]);
  git(root, [ 'commit', '-q', '-m', message ]);
};

const branchFrom = (root: string, name: string, change: () => void): void => {
  git(root, [ 'checkout', '-q', '-b', name ]);
  change();
  git(root, [ 'checkout', '-q', 'main' ]);
};

const indexOf = (root: string, path: string): string => git(root, [ 'rev-parse', `:${path}` ]).trim();
const headOf = (root: string, path: string): string =>
  git(root, [ 'rev-parse', `HEAD:${path}` ]).trim();
const unmerged = (root: string): string[] =>
  git(root, [ 'ls-files', '-u' ]).split('\n').filter((line) => line.length > 0);
const stagedNames = (root: string): string[] =>
  git(root, [ 'diff', '--cached', '--name-only' ]).split('\n').filter((line) => line.length > 0);

const entryIdFor = async (harness: Harness, path: string): Promise<string | undefined> => {
  const snapshot = await harness.services.inspect.execute(harness.context);

  return snapshot.entries.find((item) => item.entry.target.kind === 'file'
    && item.entry.target.path === path)?.entry.id;
};

describe('managed files with content conflicts during a protected checkout', () => {
  let fixture: TempRepository;
  let harness: Harness;

  beforeEach(() => {
    fixture = createRepository('managed-conflicts');
  });

  afterEach(() => fixture.cleanup());

  it('keeps the whole local version on a same-line conflict, with the official version in the index and HEAD', async () => {
    commitFiles(fixture.root, 'add a', { 'a.txt': 'one\ntwo\nthree\n' });
    branchFrom(fixture.root, 'other', () => {
      commitFiles(fixture.root, 'target a', { 'a.txt': 'one\nTARGET\nthree\n' });
    });
    harness = await createHarness(fixture.root);
    await harness.services.hideFile.hide(harness.context, fileTarget('a.txt'), { confirmUnstage: false });
    writeRepoFile(fixture.root, 'a.txt', 'one\nLOCAL\nthree\n');

    const outcome = await checkout(harness, 'other');

    expect(outcome).toMatchObject({ kind: 'completed', localPrevailed: [ 'a.txt' ] });
    expect(readText(fixture.root, 'a.txt')).toBe('one\nLOCAL\nthree\n');
    expect(indexOf(fixture.root, 'a.txt')).toBe(headOf(fixture.root, 'a.txt'));
    expect(unmerged(fixture.root)).toEqual([]);
    expect(stagedNames(fixture.root)).toEqual([]);
    expect(flagOf(fixture.root, 'a.txt')).toBe('S');
    expect(porcelain(fixture.root)).toEqual([]);
    expect(stashCount(fixture.root)).toBe(0);
    expect(readText(fixture.root, 'a.txt')).not.toContain('<<<<<<<');
  });

  it('merges compatible edits in different lines and keeps both sides', async () => {
    commitFiles(fixture.root, 'add a', { 'a.txt': 'one\ntwo\nthree\n' });
    branchFrom(fixture.root, 'other', () => {
      commitFiles(fixture.root, 'target a', { 'a.txt': 'one\ntwo\nTARGET3\n' });
    });
    harness = await createHarness(fixture.root);
    await harness.services.hideFile.hide(harness.context, fileTarget('a.txt'), { confirmUnstage: false });
    writeRepoFile(fixture.root, 'a.txt', 'LOCAL1\ntwo\nthree\n');

    const outcome = await checkout(harness, 'other');

    expect(outcome).toMatchObject({ kind: 'completed', localPrevailed: [] });
    expect(readText(fixture.root, 'a.txt')).toBe('LOCAL1\ntwo\nTARGET3\n');
    expect(indexOf(fixture.root, 'a.txt')).toBe(headOf(fixture.root, 'a.txt'));
    expect(stagedNames(fixture.root)).toEqual([]);
    expect(flagOf(fixture.root, 'a.txt')).toBe('S');
    expect(porcelain(fixture.root)).toEqual([]);
  });

  it('keeps the exact local bytes of a binary managed file on conflict', async () => {
    commitFiles(fixture.root, 'add bin', { 'bin.dat': 'x' });
    branchFrom(fixture.root, 'other', () => {
      writeFileSync(join(fixture.root, 'bin.dat'), Buffer.from([ 0, 1, 2, 3 ]));
      git(fixture.root, [ 'commit', '-qam', 'target bin' ]);
    });
    harness = await createHarness(fixture.root);
    await harness.services.hideFile.hide(harness.context, fileTarget('bin.dat'), { confirmUnstage: false });
    const local = Buffer.from([ 9, 0, 7, 255 ]);
    writeFileSync(join(fixture.root, 'bin.dat'), local);

    const outcome = await checkout(harness, 'other');

    expect(outcome).toMatchObject({ kind: 'completed', localPrevailed: [ 'bin.dat' ] });
    expect(readBytes(fixture.root, 'bin.dat').equals(local)).toBe(true);
    expect(indexOf(fixture.root, 'bin.dat')).toBe(headOf(fixture.root, 'bin.dat'));
    expect(stagedNames(fixture.root)).toEqual([]);
    expect(flagOf(fixture.root, 'bin.dat')).toBe('S');
  });

  it('keeps the local version with CRLF line endings when core.autocrlf is true', async () => {
    git(fixture.root, [ 'config', 'core.autocrlf', 'true' ]);
    commitFiles(fixture.root, 'add crlf auto', { 'auto.txt': 'a1\r\na2\r\na3\r\n' });
    branchFrom(fixture.root, 'other', () => {
      commitFiles(fixture.root, 'target crlf auto', { 'auto.txt': 'a1\r\nTARGET\r\na3\r\n' });
    });
    harness = await createHarness(fixture.root);
    await harness.services.hideFile.hide(harness.context, fileTarget('auto.txt'), { confirmUnstage: false });
    writeRepoFile(fixture.root, 'auto.txt', 'a1\r\nLOCAL\r\na3\r\n');

    const outcome = await checkout(harness, 'other');

    expect(outcome).toMatchObject({ kind: 'completed', localPrevailed: [ 'auto.txt' ] });
    expect(readText(fixture.root, 'auto.txt')).toBe('a1\r\nLOCAL\r\na3\r\n');
    expect(indexOf(fixture.root, 'auto.txt')).toBe(headOf(fixture.root, 'auto.txt'));
    expect(unmerged(fixture.root)).toEqual([]);
    expect(stagedNames(fixture.root)).toEqual([]);
    expect(stashCount(fixture.root)).toBe(0);
  });

  it('keeps CRLF line endings of the local version on conflict', async () => {
    commitFiles(fixture.root, 'add crlf', { 'c.txt': 'c1\r\nc2\r\nc3\r\n' });
    branchFrom(fixture.root, 'other', () => {
      commitFiles(fixture.root, 'target crlf', { 'c.txt': 'c1\r\nTARGET\r\nc3\r\n' });
    });
    harness = await createHarness(fixture.root);
    await harness.services.hideFile.hide(harness.context, fileTarget('c.txt'), { confirmUnstage: false });
    writeRepoFile(fixture.root, 'c.txt', 'c1\r\nLOCAL\r\nc3\r\n');

    const outcome = await checkout(harness, 'other');

    expect(outcome).toMatchObject({ kind: 'completed', localPrevailed: [ 'c.txt' ] });
    expect(readText(fixture.root, 'c.txt')).toBe('c1\r\nLOCAL\r\nc3\r\n');
    expect(indexOf(fixture.root, 'c.txt')).toBe(headOf(fixture.root, 'c.txt'));
    expect(stagedNames(fixture.root)).toEqual([]);
  });

  it('applies the same policy to a managed file inside a hidden folder', async () => {
    commitFiles(fixture.root, 'add src', { 'src/config.json': '{"a":1}\n', 'src/app.ts': 'x\n' });
    branchFrom(fixture.root, 'other', () => {
      commitFiles(fixture.root, 'target config', { 'src/config.json': '{"a":2}\n' });
    });
    harness = await createHarness(fixture.root);
    await harness.services.hideFile.hide(harness.context, directoryTarget('src'), { confirmUnstage: false });
    writeRepoFile(fixture.root, 'src/config.json', '{"local":true}\n');
    writeRepoFile(fixture.root, 'src/new.ts', 'untracked\n');

    const outcome = await checkout(harness, 'other');

    expect(outcome).toMatchObject({ kind: 'completed', localPrevailed: [ 'src/config.json' ] });
    expect(readText(fixture.root, 'src/config.json')).toBe('{"local":true}\n');
    expect(indexOf(fixture.root, 'src/config.json')).toBe(headOf(fixture.root, 'src/config.json'));
    expect(stagedNames(fixture.root)).toEqual([]);
    expect(flagOf(fixture.root, 'src/config.json')).toBe('S');
    expect(porcelain(fixture.root)).toEqual([]);
  });

  it('never applies the policy to unmanaged files: Git refuses the checkout and nothing changes', async () => {
    commitFiles(fixture.root, 'add u', { 'u.txt': 'one\ntwo\n', 'z.txt': 'z\n' });
    branchFrom(fixture.root, 'other', () => {
      commitFiles(fixture.root, 'target u', { 'u.txt': 'one\nTARGET\n' });
    });
    harness = await createHarness(fixture.root);
    writeRepoFile(fixture.root, 'z.txt', 'z local\n');
    git(fixture.root, [ 'stash', 'push', '-q', '-m', 'unrelated', '--', 'z.txt' ]);
    writeRepoFile(fixture.root, 'u.txt', 'one\nLOCAL\n');

    const outcome = await checkout(harness, 'other');

    expect(outcome).toMatchObject({ kind: 'failed', reason: 'operation-failed' });
    expect(unmerged(fixture.root)).toEqual([]);
    expect(readText(fixture.root, 'u.txt')).toBe('one\nLOCAL\n');
    expect(git(fixture.root, [ 'branch', '--show-current' ]).trim()).toBe('main');
    expect(stashCount(fixture.root)).toBe(1);
    expect(git(fixture.root, [ 'show', 'stash@{0}:z.txt' ])).toBe('z local\n');
  });

  it('keeps an existing staged version in the index when a partially staged managed file applies cleanly', async () => {
    commitFiles(fixture.root, 'add part', { 'part.txt': 'p1\np2\np3\n', 'a.txt': 'one\n' });
    branchFrom(fixture.root, 'other', () => {
      commitFiles(fixture.root, 'target a', { 'a.txt': 'ONE\n' });
    });
    harness = await createHarness(fixture.root);
    await harness.services.hideFile.hide(harness.context, fileTarget('part.txt'), { confirmUnstage: false });
    const partId = await entryIdFor(harness, 'part.txt');
    await harness.services.setEntrySuspended.execute(harness.context, partId ?? '', true);
    writeRepoFile(fixture.root, 'part.txt', 'p1\nLP2\np3\n');
    git(fixture.root, [ 'add', '--', 'part.txt' ]);
    writeRepoFile(fixture.root, 'part.txt', 'p1\nLP2\nLP3\n');

    const outcome = await checkout(harness, 'other');

    expect(outcome).toMatchObject({ kind: 'completed', localPrevailed: [] });
    expect(readText(fixture.root, 'part.txt')).toBe('p1\nLP2\nLP3\n');
    expect(git(fixture.root, [ 'show', ':part.txt' ])).toBe('p1\nLP2\np3\n');
    expect(stagedNames(fixture.root)).toEqual([ 'part.txt' ]);
    expect(stashCount(fixture.root)).toBe(0);
  });

  it('keeps the stash and asks for intervention when the staged part cannot be restored automatically', async () => {
    commitFiles(fixture.root, 'add a', { 'a.txt': 'one\ntwo\nthree\n' });
    branchFrom(fixture.root, 'other', () => {
      commitFiles(fixture.root, 'target a', { 'a.txt': 'one\nTARGET2\nthree\n' });
    });
    harness = await createHarness(fixture.root);
    await harness.services.hideFile.hide(harness.context, fileTarget('a.txt'), { confirmUnstage: false });
    const id = await entryIdFor(harness, 'a.txt');
    await harness.services.setEntrySuspended.execute(harness.context, id ?? '', true);
    writeRepoFile(fixture.root, 'a.txt', 'STAGED1\ntwo\nthree\n');
    git(fixture.root, [ 'add', '--', 'a.txt' ]);
    writeRepoFile(fixture.root, 'a.txt', 'STAGED1\nLOCAL2\nthree\n');

    const outcome = await checkout(harness, 'other');

    expect(outcome).toMatchObject({ kind: 'failed' });
    expect(stashCount(fixture.root)).toBe(1);
    expect(existsSync(join(fixture.root, '.git', 'gitveil-transaction.json'))).toBe(true);
    expect(git(fixture.root, [ 'ls-files', '-u' ])).toBe('');
    expect(await harness.services.recoverTransaction.execute(harness.context)).toMatchObject({
      kind: 'failed',
    });
    expect(stashCount(fixture.root)).toBe(1);
    expect(existsSync(join(fixture.root, '.git', 'gitveil-transaction.json'))).toBe(true);
  });

  it('reveals a file after a conflict resolution with its local content and without its hidden flag', async () => {
    commitFiles(fixture.root, 'add a', { 'a.txt': 'one\ntwo\nthree\n' });
    branchFrom(fixture.root, 'other', () => {
      commitFiles(fixture.root, 'target a', { 'a.txt': 'one\nTARGET\nthree\n' });
    });
    harness = await createHarness(fixture.root);
    await harness.services.hideFile.hide(harness.context, fileTarget('a.txt'), { confirmUnstage: false });
    writeRepoFile(fixture.root, 'a.txt', 'one\nLOCAL\nthree\n');
    await checkout(harness, 'other');
    const id = await entryIdFor(harness, 'a.txt');

    await harness.services.removeFilter.execute({ context: harness.context, entryId: id ?? '' });

    expect(readText(fixture.root, 'a.txt')).toBe('one\nLOCAL\nthree\n');
    expect(flagOf(fixture.root, 'a.txt')).toBe('H');
    expect(indexOf(fixture.root, 'a.txt')).toBe(headOf(fixture.root, 'a.txt'));
    expect(porcelain(fixture.root)).toEqual([ ' M a.txt' ]);
  });

  it('keeps the local version through successive branch switches', async () => {
    commitFiles(fixture.root, 'add a', { 'a.txt': 'one\ntwo\nthree\n' });
    branchFrom(fixture.root, 'other', () => {
      commitFiles(fixture.root, 'target a', { 'a.txt': 'one\nTARGET\nthree\n' });
    });
    harness = await createHarness(fixture.root);
    await harness.services.hideFile.hide(harness.context, fileTarget('a.txt'), { confirmUnstage: false });
    writeRepoFile(fixture.root, 'a.txt', 'one\nLOCAL\nthree\n');

    expect(await checkout(harness, 'other')).toMatchObject({ kind: 'completed' });
    expect(await checkout(harness, 'main')).toMatchObject({ kind: 'completed' });
    expect(await checkout(harness, 'other')).toMatchObject({ kind: 'completed' });

    expect(readText(fixture.root, 'a.txt')).toBe('one\nLOCAL\nthree\n');
    expect(indexOf(fixture.root, 'a.txt')).toBe(headOf(fixture.root, 'a.txt'));
    expect(flagOf(fixture.root, 'a.txt')).toBe('S');
    expect(porcelain(fixture.root)).toEqual([]);
    expect(stashCount(fixture.root)).toBe(0);
  });

  it('keeps the stash and reports recovery when restoring the local version fails', async () => {
    commitFiles(fixture.root, 'add a', { 'a.txt': 'one\ntwo\nthree\n' });
    branchFrom(fixture.root, 'other', () => {
      commitFiles(fixture.root, 'target a', { 'a.txt': 'one\nTARGET\nthree\n' });
    });
    harness = await createHarness(fixture.root);
    await harness.services.hideFile.hide(harness.context, fileTarget('a.txt'), { confirmUnstage: false });
    writeRepoFile(fixture.root, 'a.txt', 'one\nLOCAL\nthree\n');
    class FailingRestore extends GitMutation {
      public override restoreStashWorktree(): ReturnType<GitMutation['restoreStashWorktree']> {
        return Promise.resolve({ ok: false, error: { code: 'git-failed', message: 'simulated' } });
      }
    }
    const inspection = harness.services.inspection;
    const mutation = new FailingRestore(new GitRunner('git'));
    const files = new WorkspaceFiles();
    const enforcer = new FilterEnforcer(inspection, mutation, files);
    const reconciler = new MechanismReconciler(inspection, files, enforcer);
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
      reconciler,
      backups: new BackupRestorer(inspection, files),
      renames: new RenameMigrator(inspection, enforcer),
      stashes: new StashApplier({ inspection, mutation, files }),
    });

    const outcome = await operation.execute(harness.context, { kind: 'checkout', ref: 'other' });

    expect(outcome).toMatchObject({ kind: 'failed', reason: 'stash-conflict', conflictedPaths: [ 'a.txt' ] });
    expect(stashCount(fixture.root)).toBe(1);
    expect(existsSync(join(fixture.root, 'a.txt'))).toBe(true);
    expect(await harness.services.recoverTransaction.execute(harness.context)).toMatchObject({
      kind: 'conflicts',
    });
    expect(stashCount(fixture.root)).toBe(1);
  });
});
