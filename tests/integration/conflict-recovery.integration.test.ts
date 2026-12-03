import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { type GitMutationPort } from '../../src/application/ports/git';
import { type GitFailure } from '../../src/application/types';
import { type ProtectedOutcome } from '../../src/application/usecases/protected-operation';
import { type RecoveryOutcome } from '../../src/application/usecases/recover-transaction';
import { type RevertOutcome } from '../../src/application/usecases/revert-conflicted-stash';
import { type Transaction } from '../../src/domain/transaction';
import { GitMutation } from '../../src/infrastructure/git/git-mutation';
import { GitRunner } from '../../src/infrastructure/git/git-runner';
import { createRepository, git, type TempRepository, writeRepoFile } from '../support/git-fixture';
import { createHarness, FixedEditor, type Harness, readRepoFile } from '../support/harness';
import {
  directoryTarget,
  fileTarget,
  flagOf,
  porcelain,
  readText,
  stashCount,
} from '../support/repo-state';

const injected: { ok: false; error: GitFailure } = {
  ok: false,
  error: { code: 'git-failed', message: 'injected failure' },
};

const faultyMutation = (overrides: Partial<GitMutationPort>): GitMutationPort =>
  Object.assign(new GitMutation(new GitRunner('git')), overrides);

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

const stashLines = (root: string): string[] =>
  git(root, [ 'stash', 'list' ]).split('\n').filter((line) => line.length > 0);

const unmerged = (root: string): string[] =>
  git(root, [ 'ls-files', '-u' ]).split('\n').filter((line) => line.length > 0);

const journalPath = (root: string): string => join(root, '.git', 'gitveil-transaction.json');

const readJournal = (root: string): Transaction | undefined => {
  if (!existsSync(journalPath(root))) {
    return undefined;
  }

  return JSON.parse(readRepoFile(root, '.git/gitveil-transaction.json')) as Transaction;
};

const backupRoot = (root: string): string => join(root, '.git', 'gitveil', 'backups');

const checkout = (harness: Harness, ref: string): Promise<ProtectedOutcome> =>
  harness.services.protectedOperation.execute(harness.context, { kind: 'checkout', ref });

const recovery = async (harness: Harness): Promise<RecoveryOutcome> =>
  harness.services.recoverTransaction.execute(harness.context);

const revert = async (harness: Harness): Promise<RevertOutcome> =>
  harness.services.revertConflictedStash.execute(harness.context);

const snapshotRecovery = async (harness: Harness) =>
  (await harness.services.inspect.execute(harness.context)).recovery;

const CONFLICT_LOCAL = 'one\nLOCAL\nthree\n';
const CONFLICT_OFFICIAL = 'one\nTARGET\nthree\n';

describe('conflict recovery: revert, reapply and persistent pending state', () => {
  let fixture: TempRepository;

  beforeEach(() => {
    fixture = createRepository('conflict-recovery');
  });

  afterEach(() => fixture.cleanup());

  const createIntervention = async (): Promise<ProtectedOutcome> => {
    commitFiles(fixture.root, 'add a', { 'a.txt': 'one\ntwo\nthree\n' });
    branchFrom(fixture.root, 'other', () => {
      commitFiles(fixture.root, 'target a', { 'a.txt': CONFLICT_OFFICIAL });
    });
    const first = await createHarness(fixture.root, new FixedEditor(), {
      mutation: faultyMutation({
        restoreStashWorktree: () => Promise.resolve(injected),
      }),
    });
    await first.services.hideFile.hide(first.context, fileTarget('a.txt'), { confirmUnstage: false });
    writeRepoFile(fixture.root, 'a.txt', CONFLICT_LOCAL);

    return checkout(first, 'other');
  };

  it('keeps the stash, a conflict fingerprint and a recovery-pending status after an intervention conflict', async () => {
    const outcome = await createIntervention();
    const harness = await createHarness(fixture.root);

    expect(outcome).toMatchObject({ kind: 'failed', reason: 'stash-conflict', conflictedPaths: [ 'a.txt' ] });
    expect(stashCount(fixture.root)).toBe(1);
    const journal = readJournal(fixture.root);
    expect(journal?.conflictedPaths).toEqual([ 'a.txt' ]);
    expect(journal?.conflictFingerprints?.['a.txt']).toMatch(/^[0-9a-f]{40}$/);
    const pending = await snapshotRecovery(harness);
    expect(pending).toMatchObject({ conflictedPaths: [ 'a.txt' ], affectedPaths: [ 'a.txt' ] });
    const inspected = await harness.services.inspect.execute(harness.context);
    expect(inspected.entries.map((item) => item.status)).toEqual([ 'recovery-pending' ]);
  });

  it('reverts only the conflicted path to the official version and keeps the stash, the veil and unrelated changes', async () => {
    commitFiles(fixture.root, 'add free', { 'free.txt': 'base\n' });
    await createIntervention();
    writeRepoFile(fixture.root, 'free.txt', 'user draft\n');
    const harness = await createHarness(fixture.root);

    const outcome = await revert(harness);

    expect(outcome).toMatchObject({ kind: 'reverted' });
    expect(readText(fixture.root, 'a.txt')).toBe(CONFLICT_OFFICIAL);
    expect(git(fixture.root, [ 'show', ':a.txt' ])).toBe(CONFLICT_OFFICIAL);
    expect(unmerged(fixture.root)).toEqual([]);
    expect(flagOf(fixture.root, 'a.txt')).toBe('S');
    expect(stashCount(fixture.root)).toBe(1);
    expect(readJournal(fixture.root)?.conflictedPaths).toEqual([]);
    expect(git(fixture.root, [ 'branch', '--show-current' ]).trim()).toBe('other');
    expect(readText(fixture.root, 'free.txt')).toBe('user draft\n');
  });

  it('refuses to revert a file that the user changed after the conflict and leaves every byte in place', async () => {
    await createIntervention();
    writeRepoFile(fixture.root, 'a.txt', 'one\nMY OWN EDIT\nthree\n');
    const harness = await createHarness(fixture.root);

    const outcome = await revert(harness);

    expect(outcome).toEqual({ kind: 'refused', paths: [ 'a.txt' ] });
    expect(readText(fixture.root, 'a.txt')).toBe('one\nMY OWN EDIT\nthree\n');
    expect(stashCount(fixture.root)).toBe(1);
    expect(readJournal(fixture.root)?.conflictedPaths).toEqual([ 'a.txt' ]);
  });

  it('reapplies the stash after a revert and drops it only after the local version is verified', async () => {
    await createIntervention();
    const first = await createHarness(fixture.root);
    await revert(first);
    const harness = await createHarness(fixture.root);

    const outcome = await recovery(harness);

    expect(outcome).toMatchObject({ kind: 'recovered', localPrevailed: [ 'a.txt' ], recoveryPending: undefined });
    expect(readText(fixture.root, 'a.txt')).toBe(CONFLICT_LOCAL);
    expect(git(fixture.root, [ 'show', ':a.txt' ])).toBe(CONFLICT_OFFICIAL);
    expect(flagOf(fixture.root, 'a.txt')).toBe('S');
    expect(stashCount(fixture.root)).toBe(0);
    expect(existsSync(journalPath(fixture.root))).toBe(false);
    expect(await snapshotRecovery(harness)).toBeUndefined();
  });

  it('a repeated recovery after completion does nothing and keeps the result', async () => {
    await createIntervention();
    const harness = await createHarness(fixture.root);
    await revert(harness);
    await recovery(harness);

    const again = await recovery(harness);

    expect(again).toEqual({ kind: 'none' });
    expect(readText(fixture.root, 'a.txt')).toBe(CONFLICT_LOCAL);
    expect(stashCount(fixture.root)).toBe(0);
  });

  it('keeps the stash while conflict markers remain, and completes only after the user resolves the file', async () => {
    await createIntervention();
    const harness = await createHarness(fixture.root);

    const blocked = await recovery(harness);
    expect(blocked).toEqual({ kind: 'conflicts', conflictedPaths: [ 'a.txt' ] });
    expect(stashCount(fixture.root)).toBe(1);

    writeRepoFile(fixture.root, 'a.txt', 'one\nRESOLVED\nthree\n');
    git(fixture.root, [ 'add', '--', 'a.txt' ]);
    const completed = await recovery(harness);

    expect(completed).toMatchObject({ kind: 'recovered' });
    expect(readText(fixture.root, 'a.txt')).toBe('one\nRESOLVED\nthree\n');
    expect(stashCount(fixture.root)).toBe(0);
    expect(existsSync(journalPath(fixture.root))).toBe(false);
  });

  it('does not drop the stash when a file was staged while still holding conflict markers', async () => {
    await createIntervention();
    const harness = await createHarness(fixture.root);
    writeRepoFile(fixture.root, 'a.txt', '<<<<<<< HEAD\none\n=======\nLOCAL\n>>>>>>> stash\n');
    git(fixture.root, [ 'add', '--', 'a.txt' ]);

    const outcome = await recovery(harness);

    expect(outcome).toEqual({ kind: 'conflicts', conflictedPaths: [ 'a.txt' ] });
    expect(stashCount(fixture.root)).toBe(1);
    expect(readJournal(fixture.root)?.conflictedPaths).toEqual([ 'a.txt' ]);
  });

  it('keeps the conflicted state when the revert fails while restoring the index, and a later revert completes', async () => {
    await createIntervention();
    const failing = await createHarness(fixture.root, new FixedEditor(), {
      mutation: faultyMutation({ restoreFromHead: () => Promise.resolve(injected) }),
    });

    const failed = await revert(failing);
    expect(failed).toEqual({ kind: 'failed', detail: 'injected failure' });
    expect(readText(fixture.root, 'a.txt')).toContain('<<<<<<<');
    expect(readJournal(fixture.root)?.conflictedPaths).toEqual([ 'a.txt' ]);
    expect(stashCount(fixture.root)).toBe(1);

    const harness = await createHarness(fixture.root);
    expect(await revert(harness)).toMatchObject({ kind: 'reverted' });
    expect(readText(fixture.root, 'a.txt')).toBe(CONFLICT_OFFICIAL);
  });

  it('recovers after a failure while restoring the veil during a revert, without losing the stash', async () => {
    await createIntervention();
    const failing = await createHarness(fixture.root, new FixedEditor(), {
      mutation: faultyMutation({ setIndexFlag: () => Promise.resolve(injected) }),
    });

    const reverted = await revert(failing);
    expect(reverted).toEqual({ kind: 'failed', detail: 'injected failure' });
    expect(stashCount(fixture.root)).toBe(1);
    expect(readJournal(fixture.root)).toBeDefined();

    const harness = await createHarness(fixture.root);
    const outcome = await recovery(harness);

    expect(outcome).toMatchObject({ kind: 'recovered' });
    expect(readText(fixture.root, 'a.txt')).toBe(CONFLICT_LOCAL);
    expect(flagOf(fixture.root, 'a.txt')).toBe('S');
    expect(stashCount(fixture.root)).toBe(0);
  });

  it('keeps the journal and the stash when recovery cannot restore the veil, and completes on a second attempt', async () => {
    await createIntervention();
    const harness = await createHarness(fixture.root);
    await revert(harness);
    const failing = await createHarness(fixture.root, new FixedEditor(), {
      mutation: faultyMutation({ setIndexFlag: () => Promise.resolve(injected) }),
    });

    const failed = await recovery(failing);
    expect(failed).toMatchObject({ kind: 'failed' });
    expect(stashCount(fixture.root)).toBe(1);
    expect(existsSync(journalPath(fixture.root))).toBe(true);
    expect((await snapshotRecovery(harness))?.transactionId).toBeDefined();

    expect(await recovery(harness)).toMatchObject({ kind: 'recovered' });
    expect(stashCount(fixture.root)).toBe(0);
  });

  it('keeps stashes that belong to the user and never drops them during recovery', async () => {
    writeRepoFile(fixture.root, 'z.txt', 'z local\n');
    commitFiles(fixture.root, 'add z', { 'z.txt': 'z\n' });
    writeRepoFile(fixture.root, 'z.txt', 'user stash\n');
    git(fixture.root, [ 'stash', 'push', '-q', '-m', 'my own stash', '--', 'z.txt' ]);
    await createIntervention();
    const harness = await createHarness(fixture.root);
    await revert(harness);

    await recovery(harness);

    expect(stashLines(fixture.root).some((line) => line.includes('my own stash'))).toBe(true);
    expect(stashLines(fixture.root)).toHaveLength(1);
  });

  it('keeps the pending state across a restart and binds it to its own repository only', async () => {
    await createIntervention();
    const other = createRepository('other-repo');
    try {
      const restarted = await createHarness(fixture.root);
      const pending = await snapshotRecovery(restarted);
      const journal = readJournal(fixture.root);
      const unrelated = await createHarness(other.root);

      expect(pending?.transactionId).toBe(journal?.id);
      expect(await snapshotRecovery(unrelated)).toBeUndefined();
      expect(await checkout(unrelated, 'main')).toMatchObject({ kind: 'completed' });
    } finally {
      other.cleanup();
    }
  });

  it('blocks protected operations on a repository with a pending recovery', async () => {
    await createIntervention();
    const harness = await createHarness(fixture.root);

    expect(await checkout(harness, 'main')).toMatchObject({
      kind: 'blocked',
      reason: 'transaction-pending',
    });
  });

  it('keeps a pending backup until its file matches the backup, then removes the backup', async () => {
    const id = 'tx-backup-pending';
    const harness = await createHarness(fixture.root);
    mkdirSync(join(backupRoot(fixture.root), id), { recursive: true });
    writeFileSync(join(backupRoot(fixture.root), id, 'build.log'), 'generated\n');
    writeRepoFile(fixture.root, 'build.log', 'changed later\n');
    await harness.services.journal.write(harness.context, {
      id,
      operation: { kind: 'pull' },
      stage: 'flags-restored',
      startedAt: '2026-01-01T00:00:00.000Z',
      releasedFlags: [],
      backupPaths: [ 'build.log' ],
      conflictedPaths: [],
    });

    const first = await recovery(harness);
    expect(first).toMatchObject({ kind: 'recovered', recoveryPending: { paths: [ 'build.log' ] } });
    expect(readText(fixture.root, 'build.log')).toBe('changed later\n');
    expect(existsSync(journalPath(fixture.root))).toBe(true);
    expect(await snapshotRecovery(harness)).toMatchObject({
      backupPaths: [ 'build.log' ],
      backupDirectory: join(backupRoot(fixture.root), id),
    });

    writeRepoFile(fixture.root, 'build.log', 'generated\n');
    const second = await recovery(harness);
    expect(second).toMatchObject({ kind: 'recovered', recoveryPending: undefined });
    expect(existsSync(journalPath(fixture.root))).toBe(false);
    expect(existsSync(join(backupRoot(fixture.root), id))).toBe(false);
  });

  it('removes no pending state after a successful operation with a managed conflict resolved by the local version', async () => {
    commitFiles(fixture.root, 'add a', { 'a.txt': 'one\ntwo\nthree\n' });
    branchFrom(fixture.root, 'other', () => {
      commitFiles(fixture.root, 'target a', { 'a.txt': CONFLICT_OFFICIAL });
    });
    const harness = await createHarness(fixture.root);
    await harness.services.hideFile.hide(harness.context, fileTarget('a.txt'), { confirmUnstage: false });
    writeRepoFile(fixture.root, 'a.txt', CONFLICT_LOCAL);

    const outcome = await checkout(harness, 'other');

    expect(outcome).toMatchObject({ kind: 'completed', localPrevailed: [ 'a.txt' ] });
    expect(existsSync(journalPath(fixture.root))).toBe(false);
    expect(await snapshotRecovery(harness)).toBeUndefined();
    expect(porcelain(fixture.root)).toEqual([]);
  });

  it('shows no pending state for a directory whose files were not involved in the conflict', async () => {
    commitFiles(fixture.root, 'docs', { 'docs/readme.md': 'docs\n' });
    await createIntervention();
    const harness = await createHarness(fixture.root);
    await harness.services.hideFile.hide(harness.context, directoryTarget('docs'), { confirmUnstage: false });

    const inspected = await harness.services.inspect.execute(harness.context);

    expect(inspected.entries.map((item) => item.status)).toEqual([ 'recovery-pending', 'active' ]);
    expect(readdirSync(join(fixture.root, 'docs'))).toEqual([ 'readme.md' ]);
  });

  it('reports a failed stash removal after a verified restore and keeps the stash in Git', async () => {
    await createIntervention();
    const harness = await createHarness(fixture.root);
    await revert(harness);
    const failing = await createHarness(fixture.root, new FixedEditor(), {
      mutation: faultyMutation({ dropStash: () => Promise.resolve(injected) }),
    });

    const outcome = await recovery(failing);

    expect(outcome).toMatchObject({ kind: 'recovered', warning: 'injected failure' });
    expect(readText(fixture.root, 'a.txt')).toBe(CONFLICT_LOCAL);
    expect(stashCount(fixture.root)).toBe(1);
    expect(existsSync(journalPath(fixture.root))).toBe(false);
  });
});
