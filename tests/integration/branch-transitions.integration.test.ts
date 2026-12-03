import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { type ProtectedOutcome } from '../../src/application/usecases/protected-operation';
import { createRepository, git, type TempRepository, writeRepoFile } from '../support/git-fixture';
import { createHarness, type Harness } from '../support/harness';
import {
  directoryTarget,
  excludeContains,
  fileTarget,
  flagOf,
  isTracked,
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

const mechanismOf = async (harness: Harness, path: string): Promise<string | undefined> => {
  const snapshot = await harness.services.inspect.execute(harness.context);

  return snapshot.entries.find((item) => item.entry.target.kind === 'file'
    && item.entry.target.path === path)?.entry.mechanism;
};

describe('branch transitions with hidden files', () => {
  let fixture: TempRepository;
  let harness: Harness;

  beforeEach(() => {
    fixture = createRepository('transitions');
  });

  afterEach(() => fixture.cleanup());

  it('restores the local copy of an ignored file that the target branch now tracks, with Skip Worktree', async () => {
    branchFrom(fixture.root, 'adds', () => {
      commitFiles(fixture.root, 'add d', { 'd.txt': 'from branch\n' });
    });
    writeRepoFile(fixture.root, 'd.txt', 'local draft\n');
    harness = await createHarness(fixture.root);
    await harness.services.hideFile.hide(harness.context, fileTarget('d.txt'), { confirmUnstage: false });

    const outcome = await checkout(harness, 'adds');

    expect(outcome).toMatchObject({ kind: 'completed', recoveryPending: undefined });
    expect(readText(fixture.root, 'd.txt')).toBe('local draft\n');
    expect(flagOf(fixture.root, 'd.txt')).toBe('S');
    expect(excludeContains(fixture.root, '/d.txt')).toBe(false);
    expect(await mechanismOf(harness, 'd.txt')).toBe('skip-worktree');
    expect(stashCount(fixture.root)).toBe(0);
    expect(porcelain(fixture.root)).toEqual([]);
  });

  it('keeps the local edit of a tracked hidden file as untracked Exclude when the target branch deletes it', async () => {
    commitFiles(fixture.root, 'add a', { 'a.txt': 'orig\n' });
    branchFrom(fixture.root, 'gone', () => {
      git(fixture.root, [ 'rm', '-q', '--', 'a.txt' ]);
      git(fixture.root, [ 'commit', '-q', '-m', 'rm a' ]);
    });
    harness = await createHarness(fixture.root);
    writeRepoFile(fixture.root, 'a.txt', 'local\n');
    await harness.services.hideFile.hide(harness.context, fileTarget('a.txt'), { confirmUnstage: false });

    const outcome = await checkout(harness, 'gone');

    expect(outcome).toMatchObject({ kind: 'completed', recoveryPending: undefined });
    expect(readText(fixture.root, 'a.txt')).toBe('local\n');
    expect(isTracked(fixture.root, 'a.txt')).toBe(false);
    expect(excludeContains(fixture.root, '/a.txt')).toBe(true);
    expect(await mechanismOf(harness, 'a.txt')).toBe('exclude');
    expect(stashCount(fixture.root)).toBe(0);
    expect(porcelain(fixture.root)).toEqual([]);
  });

  it('keeps binary and CRLF bytes exactly when the target branch deletes a hidden tracked file', async () => {
    commitFiles(fixture.root, 'bin', { 'bin.dat': 'placeholder' });
    branchFrom(fixture.root, 'drop-bin', () => {
      git(fixture.root, [ 'rm', '-q', '--', 'bin.dat' ]);
      git(fixture.root, [ 'commit', '-q', '-m', 'rm bin' ]);
    });
    harness = await createHarness(fixture.root);
    const bytes = Buffer.from([ 0x00, 0xff, 0x0d, 0x0a, 0x7f, 0x0d, 0x0a ]);
    writeFileSync(join(fixture.root, 'bin.dat'), bytes);
    await harness.services.hideFile.hide(harness.context, fileTarget('bin.dat'), { confirmUnstage: false });

    const outcome = await checkout(harness, 'drop-bin');

    expect(outcome).toMatchObject({ kind: 'completed' });
    expect(readBytes(fixture.root, 'bin.dat').equals(bytes)).toBe(true);
  });

  it('moves the local edit onto the renamed file, through rename detection, without a conflict', async () => {
    commitFiles(fixture.root, 'r', { 'r.txt': 'base\n' });
    branchFrom(fixture.root, 'rename-r', () => {
      git(fixture.root, [ 'mv', 'r.txt', 'renamed.txt' ]);
      git(fixture.root, [ 'commit', '-q', '-m', 'rename' ]);
    });
    harness = await createHarness(fixture.root);
    writeRepoFile(fixture.root, 'r.txt', 'local r\n');
    await harness.services.hideFile.hide(harness.context, fileTarget('r.txt'), { confirmUnstage: false });

    const outcome = await checkout(harness, 'rename-r');

    expect(outcome).toMatchObject({ kind: 'completed' });
    expect(existsSync(join(fixture.root, 'r.txt'))).toBe(false);
    expect(readText(fixture.root, 'renamed.txt')).toBe('local r\n');
    expect(stashCount(fixture.root)).toBe(0);
  });

  it('resolves a content conflict of a hidden file with the local version and keeps the official version in HEAD and the index', async () => {
    commitFiles(fixture.root, 'a', { 'a.txt': 'orig\n' });
    branchFrom(fixture.root, 'up', () => {
      commitFiles(fixture.root, 'upstream a', { 'a.txt': 'upstream\n' });
    });
    harness = await createHarness(fixture.root);
    writeRepoFile(fixture.root, 'a.txt', 'local\n');
    await harness.services.hideFile.hide(harness.context, fileTarget('a.txt'), { confirmUnstage: false });

    const outcome = await checkout(harness, 'up');

    expect(outcome).toMatchObject({ kind: 'completed', localPrevailed: [ 'a.txt' ] });
    expect(readText(fixture.root, 'a.txt')).toBe('local\n');
    expect(readText(fixture.root, 'a.txt')).not.toContain('<<<<<<<');
    expect(git(fixture.root, [ 'show', ':a.txt' ])).toBe('upstream\n');
    expect(git(fixture.root, [ 'show', 'HEAD:a.txt' ])).toBe('upstream\n');
    expect(git(fixture.root, [ 'ls-files', '-u' ])).toBe('');
    expect(git(fixture.root, [ 'diff', '--cached', '--name-only' ])).toBe('');
    expect(stashCount(fixture.root)).toBe(0);
  });

  it('preserves the local content of a hidden folder when the target branch removes the folder', async () => {
    commitFiles(fixture.root, 'folder', { 'pasta/one.txt': 'p1\n', 'pasta/two.txt': 'p2\n' });
    branchFrom(fixture.root, 'no-folder', () => {
      git(fixture.root, [ 'rm', '-rq', '--', 'pasta' ]);
      git(fixture.root, [ 'commit', '-q', '-m', 'rm folder' ]);
    });
    harness = await createHarness(fixture.root);
    writeRepoFile(fixture.root, 'pasta/one.txt', 'local1\n');
    await harness.services.hideFile.hide(harness.context, directoryTarget('pasta'), { confirmUnstage: false });

    const outcome = await checkout(harness, 'no-folder');

    expect(outcome).toMatchObject({ kind: 'completed' });
    expect(readText(fixture.root, 'pasta/one.txt')).toBe('local1\n');
    expect(isTracked(fixture.root, 'pasta/one.txt')).toBe(false);
    const [ item ] = (await harness.services.inspect.execute(harness.context)).entries;
    expect(item?.entry.ownedPaths).toEqual([]);
    expect(stashCount(fixture.root)).toBe(0);
  });

  it('returns a hidden file to Skip Worktree when the branch that untracked it is left, including after a restart', async () => {
    commitFiles(fixture.root, 'a', { 'a.txt': 'orig\n' });
    branchFrom(fixture.root, 'gone-again', () => {
      git(fixture.root, [ 'rm', '-q', '--', 'a.txt' ]);
      git(fixture.root, [ 'commit', '-q', '-m', 'rm a' ]);
    });
    harness = await createHarness(fixture.root);
    writeRepoFile(fixture.root, 'a.txt', 'local\n');
    await harness.services.hideFile.hide(harness.context, fileTarget('a.txt'), { confirmUnstage: false });
    await checkout(harness, 'gone-again');

    const outcome = await checkout(harness, 'main');

    expect(outcome).toMatchObject({ kind: 'completed', recoveryPending: undefined });
    expect(readText(fixture.root, 'a.txt')).toBe('local\n');
    expect(flagOf(fixture.root, 'a.txt')).toBe('S');
    expect(await mechanismOf(harness, 'a.txt')).toBe('skip-worktree');
    expect(stashCount(fixture.root)).toBe(0);

    const restarted = await createHarness(fixture.root);
    expect(await mechanismOf(restarted, 'a.txt')).toBe('skip-worktree');
  });

  it('leaves an unrelated stash and unrelated untracked files untouched', async () => {
    commitFiles(fixture.root, 'base', { 'a.txt': 'orig\n', 'other.txt': 'base\n' });
    branchFrom(fixture.root, 'gone-unrelated', () => {
      git(fixture.root, [ 'rm', '-q', '--', 'a.txt' ]);
      git(fixture.root, [ 'commit', '-q', '-m', 'rm a' ]);
    });
    writeRepoFile(fixture.root, 'other.txt', 'user stash\n');
    git(fixture.root, [ 'stash', 'push', '-q', '-m', 'user work', '--', 'other.txt' ]);
    writeRepoFile(fixture.root, 'notes.txt', 'mine\n');
    harness = await createHarness(fixture.root);
    writeRepoFile(fixture.root, 'a.txt', 'local\n');
    await harness.services.hideFile.hide(harness.context, fileTarget('a.txt'), { confirmUnstage: false });

    const outcome = await checkout(harness, 'gone-unrelated');

    expect(outcome).toMatchObject({ kind: 'completed' });
    expect(stashCount(fixture.root)).toBe(1);
    expect(git(fixture.root, [ 'stash', 'list' ])).toContain('user work');
    expect(readText(fixture.root, 'notes.txt')).toBe('mine\n');
  });
});

describe('collisions and absent files', () => {
  let fixture: TempRepository;
  let harness: Harness;

  beforeEach(() => {
    fixture = createRepository('collisions');
  });

  afterEach(() => fixture.cleanup());

  it('keeps a hidden file that the user removed hidden and keeps the entry across a protected operation', async () => {
    commitFiles(fixture.root, 'a', { 'a.txt': 'orig\n' });
    branchFrom(fixture.root, 'other', () => {
      commitFiles(fixture.root, 'other', { 'other.txt': 'x\n' });
    });
    harness = await createHarness(fixture.root);
    writeRepoFile(fixture.root, 'a.txt', 'local\n');
    await harness.services.hideFile.hide(harness.context, fileTarget('a.txt'), { confirmUnstage: false });
    rmSync(join(fixture.root, 'a.txt'));

    const outcome = await checkout(harness, 'other');

    expect(outcome).toMatchObject({ kind: 'completed' });
    expect(await mechanismOf(harness, 'a.txt')).toBe('skip-worktree');
    expect(flagOf(fixture.root, 'a.txt')).toBe('S');
    expect(existsSync(join(fixture.root, 'a.txt'))).toBe(false);

    writeRepoFile(fixture.root, 'a.txt', 'back\n');
    expect(flagOf(fixture.root, 'a.txt')).toBe('S');
    expect(readText(fixture.root, 'a.txt')).toBe('back\n');
  });

  it('keeps the stash and reports a path collision instead of letting Git rename the local file', async () => {
    commitFiles(fixture.root, 'a', { 'a.txt': 'orig\n' });
    branchFrom(fixture.root, 'dir', () => {
      git(fixture.root, [ 'rm', '-q', '--', 'a.txt' ]);
      commitFiles(fixture.root, 'dir', { 'a.txt/inner.txt': 'inner\n' });
    });
    harness = await createHarness(fixture.root);
    writeRepoFile(fixture.root, 'a.txt', 'local\n');
    await harness.services.hideFile.hide(harness.context, fileTarget('a.txt'), { confirmUnstage: false });

    const outcome = await checkout(harness, 'dir');

    expect(outcome).toMatchObject({ kind: 'failed', reason: 'path-collision', conflictedPaths: [ 'a.txt' ] });
    expect(stashCount(fixture.root)).toBe(1);
    expect(git(fixture.root, [ 'show', 'stash@{0}:a.txt' ])).toBe('local\n');
    expect(porcelain(fixture.root).some((line) => line.includes('Stashed changes'))).toBe(false);

    git(fixture.root, [ 'rm', '-rq', '--', 'a.txt' ]);
    const recovered = await harness.services.recoverTransaction.execute(harness.context);

    expect(recovered).toMatchObject({ kind: 'recovered', recoveryPending: undefined });
    expect(readText(fixture.root, 'a.txt')).toBe('local\n');
    expect(stashCount(fixture.root)).toBe(0);
  });
});

describe('revealing after a mechanism transition', () => {
  let fixture: TempRepository;

  beforeEach(() => {
    fixture = createRepository('reveal-after');
  });

  afterEach(() => fixture.cleanup());

  it('reveals a file whose mechanism was switched by a branch change without touching content or unrelated rules', async () => {
    commitFiles(fixture.root, 'a', { 'a.txt': 'orig\n' });
    branchFrom(fixture.root, 'gone-reveal', () => {
      git(fixture.root, [ 'rm', '-q', '--', 'a.txt' ]);
      git(fixture.root, [ 'commit', '-q', '-m', 'rm a' ]);
    });
    const harness = await createHarness(fixture.root);
    writeRepoFile(fixture.root, 'a.txt', 'local\n');
    await harness.services.hideFile.hide(harness.context, fileTarget('a.txt'), { confirmUnstage: false });
    await checkout(harness, 'gone-reveal');
    const [ item ] = (await harness.services.inspect.execute(harness.context)).entries;

    await harness.services.removeFilter.execute({ context: harness.context, entryId: item?.entry.id ?? '' });

    expect(readText(fixture.root, 'a.txt')).toBe('local\n');
    expect(excludeContains(fixture.root, '/a.txt')).toBe(false);
    expect(isTracked(fixture.root, 'a.txt')).toBe(false);
    expect(porcelain(fixture.root)).toEqual([ '?? a.txt' ]);
  });
});
