import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { type HideTarget } from '../../src/application/usecases/hide-file';
import { createDirectoryTarget, createFileTarget } from '../../src/domain/filter-target';
import {
  createRepository,
  createTempDirectory,
  git,
  removeDirectory,
  type TempRepository,
  writeRepoFile,
} from '../support/git-fixture';
import { createHarness, type Harness, writeExcludeLine } from '../support/harness';

const fileTarget = (path: string): HideTarget => {
  const target = createFileTarget(path);
  if (!target.ok || target.value.kind !== 'file') {
    throw new Error(`invalid fixture path ${path}`);
  }

  return target.value;
};

const createUnbornRepository = (): TempRepository => {
  const base = createTempDirectory('hide-unborn');
  const root = join(base, 'repo');
  mkdirSync(root, { recursive: true });
  git(root, [ 'init', '-q', '-b', 'main' ]);
  git(root, [ 'config', 'user.name', 'GitVeil Tests' ]);
  git(root, [ 'config', 'user.email', 'tests@gitveil.invalid' ]);

  return { root: root.replace(/\\/g, '/'), cleanup: () => removeDirectory(base) };
};

const dirTarget = (path: string): HideTarget => {
  const target = createDirectoryTarget(path);
  if (!target.ok || target.value.kind !== 'directory') {
    throw new Error(`invalid fixture directory ${path}`);
  }

  return target.value;
};

const readWorktree = (root: string, path: string): string =>
  readFileSync(join(root, ...path.split('/')), 'utf8');

const trackedNames = (root: string): string[] =>
  git(root, [ 'ls-files' ]).split('\n').filter((line) => line.length > 0);

const flagOf = (root: string, path: string): string =>
  git(root, [ 'ls-files', '-v', '--', path ]).charAt(0);

const porcelain = (root: string): string[] =>
  git(root, [ 'status', '--porcelain=v1', '--untracked-files=all' ])
    .split('\n')
    .filter((line) => line.length > 0);

describe('hide file', () => {
  let fixture: TempRepository;
  let harness: Harness;

  beforeEach(async () => {
    fixture = createRepository('hide-file');
    writeRepoFile(fixture.root, 'tracked.txt', 'base\n');
    writeRepoFile(fixture.root, 'shared.txt', 'base\n');
    git(fixture.root, [ 'add', '--', 'tracked.txt', 'shared.txt' ]);
    git(fixture.root, [ 'commit', '-q', '-m', 'base' ]);
    harness = await createHarness(fixture.root);
  });

  afterEach(() => fixture.cleanup());

  it('uses Exclude for an untracked file', async () => {
    writeRepoFile(fixture.root, 'draft.txt', 'local\n');

    const outcome = await harness.services.hideFile.hide(harness.context, fileTarget('draft.txt'), {
      confirmUnstage: false,
    });

    expect(outcome).toEqual({ kind: 'hidden', mechanism: 'exclude' });
    expect(porcelain(fixture.root).some((line) => line.includes('draft.txt'))).toBe(false);
  });

  it('uses Skip Worktree for a tracked file, even when it is modified, without changing content', async () => {
    writeRepoFile(fixture.root, 'tracked.txt', 'local\n');

    const outcome = await harness.services.hideFile.hide(harness.context, fileTarget('tracked.txt'), {
      confirmUnstage: false,
    });

    expect(outcome).toEqual({ kind: 'hidden', mechanism: 'skip-worktree' });
    expect(flagOf(fixture.root, 'tracked.txt')).toBe('S');
    expect(readWorktree(fixture.root, 'tracked.txt')).toBe('local\n');
  });

  it('asks before unstaging a staged change and keeps the content when confirmed', async () => {
    writeRepoFile(fixture.root, 'tracked.txt', 'staged\n');
    git(fixture.root, [ 'add', '--', 'tracked.txt' ]);

    const asked = await harness.services.hideFile.hide(harness.context, fileTarget('tracked.txt'), {
      confirmUnstage: false,
    });
    expect(asked).toEqual({ kind: 'needs-confirmation', paths: [ 'tracked.txt' ] });
    expect(git(fixture.root, [ 'diff', '--cached', '--name-only' ]).trim()).toBe('tracked.txt');

    const confirmed = await harness.services.hideFile.hide(harness.context, fileTarget('tracked.txt'), {
      confirmUnstage: true,
    });

    expect(confirmed).toEqual({ kind: 'hidden', mechanism: 'skip-worktree' });
    expect(git(fixture.root, [ 'diff', '--cached', '--name-only' ]).trim()).toBe('');
    expect(git(fixture.root, [ 'show', ':tracked.txt' ])).toBe('base\n');
    expect(readWorktree(fixture.root, 'tracked.txt')).toBe('staged\n');
  });

  it('re-evaluates after unstaging a new file, which becomes untracked and uses Exclude', async () => {
    writeRepoFile(fixture.root, 'new.txt', 'fresh\n');
    git(fixture.root, [ 'add', '--', 'new.txt' ]);

    const outcome = await harness.services.hideFile.hide(harness.context, fileTarget('new.txt'), {
      confirmUnstage: true,
    });

    expect(outcome).toEqual({ kind: 'hidden', mechanism: 'exclude' });
    expect(trackedNames(fixture.root)).not.toContain('new.txt');
    expect(readWorktree(fixture.root, 'new.txt')).toBe('fresh\n');
    expect(porcelain(fixture.root).some((line) => line.includes('new.txt'))).toBe(false);
  });

  it('unstages a new file in a repository without an initial commit', async () => {
    const fresh = createUnbornRepository();
    try {
      writeRepoFile(fresh.root, 'a.txt', 'first\n');
      git(fresh.root, [ 'add', '--', 'a.txt' ]);
      const unborn = await createHarness(fresh.root);

      const outcome = await unborn.services.hideFile.hide(unborn.context, fileTarget('a.txt'), {
        confirmUnstage: true,
      });

      expect(outcome).toEqual({ kind: 'hidden', mechanism: 'exclude' });
      expect(git(fresh.root, [ 'ls-files' ]).trim()).toBe('');
      expect(readWorktree(fresh.root, 'a.txt')).toBe('first\n');
    } finally {
      fresh.cleanup();
    }
  });

  it('keeps the HEAD version when a staged deletion is hidden', async () => {
    git(fixture.root, [ 'rm', '-q', '--', 'tracked.txt' ]);

    const asked = await harness.services.hideFile.hide(harness.context, fileTarget('tracked.txt'), {
      confirmUnstage: false,
    });
    expect(asked).toEqual({ kind: 'needs-confirmation', paths: [ 'tracked.txt' ] });

    const outcome = await harness.services.hideFile.hide(harness.context, fileTarget('tracked.txt'), {
      confirmUnstage: true,
    });

    expect(outcome).toEqual({ kind: 'hidden', mechanism: 'skip-worktree' });
    expect(flagOf(fixture.root, 'tracked.txt')).toBe('S');
    expect(git(fixture.root, [ 'show', 'HEAD:tracked.txt' ])).toBe('base\n');
    expect(existsSync(join(fixture.root, 'tracked.txt'))).toBe(false);
  });

  it('unstages only the staged part of a partially staged file', async () => {
    writeRepoFile(fixture.root, 'tracked.txt', 'staged\n');
    git(fixture.root, [ 'add', '--', 'tracked.txt' ]);
    writeRepoFile(fixture.root, 'tracked.txt', 'latest\n');

    const outcome = await harness.services.hideFile.hide(harness.context, fileTarget('tracked.txt'), {
      confirmUnstage: true,
    });

    expect(outcome).toEqual({ kind: 'hidden', mechanism: 'skip-worktree' });
    expect(git(fixture.root, [ 'show', ':tracked.txt' ])).toBe('base\n');
    expect(readWorktree(fixture.root, 'tracked.txt')).toBe('latest\n');
  });

  it('hides the new name of a staged rename and leaves the old name staged as it was', async () => {
    git(fixture.root, [ 'mv', 'shared.txt', 'renamed.txt' ]);

    const outcome = await harness.services.hideFile.hide(harness.context, fileTarget('renamed.txt'), {
      confirmUnstage: true,
    });

    expect(outcome).toEqual({ kind: 'hidden', mechanism: 'exclude' });
    expect(git(fixture.root, [ 'diff', '--cached', '--name-only', '--no-renames' ]).split('\n').filter(Boolean)).toEqual([ 'shared.txt' ]);
    expect(git(fixture.root, [ 'show', 'HEAD:shared.txt' ])).toBe('base\n');
    expect(readWorktree(fixture.root, 'renamed.txt')).toBe('base\n');
  });

  it('refuses an untracked file that git already ignores', async () => {
    writeRepoFile(fixture.root, '.gitignore', 'build.log\n');
    writeRepoFile(fixture.root, 'build.log', 'generated\n');

    const outcome = await harness.services.hideFile.hide(harness.context, fileTarget('build.log'), {
      confirmUnstage: false,
    });

    expect(outcome).toEqual({ kind: 'refused', reason: 'ignored', paths: [] });
  });

  it('refuses a file in a merge conflict', async () => {
    git(fixture.root, [ 'checkout', '-q', '-b', 'other' ]);
    writeRepoFile(fixture.root, 'shared.txt', 'other\n');
    git(fixture.root, [ 'commit', '-q', '-am', 'other change' ]);
    git(fixture.root, [ 'checkout', '-q', 'main' ]);
    writeRepoFile(fixture.root, 'shared.txt', 'main\n');
    git(fixture.root, [ 'commit', '-q', '-am', 'main change' ]);
    expect(() => git(fixture.root, [ 'merge', '-q', 'other' ])).toThrow();

    const outcome = await harness.services.hideFile.hide(harness.context, fileTarget('shared.txt'), {
      confirmUnstage: true,
    });

    expect(outcome).toEqual({ kind: 'refused', reason: 'conflict', paths: [] });
  });

  it('refuses a file added on both branches (AA), which is a conflict and not a staged change', async () => {
    git(fixture.root, [ 'checkout', '-q', '-b', 'side' ]);
    writeRepoFile(fixture.root, 'both.txt', 'one\n');
    git(fixture.root, [ 'add', '--', 'both.txt' ]);
    git(fixture.root, [ 'commit', '-q', '-m', 'side add' ]);
    git(fixture.root, [ 'checkout', '-q', 'main' ]);
    writeRepoFile(fixture.root, 'both.txt', 'two\n');
    git(fixture.root, [ 'add', '--', 'both.txt' ]);
    git(fixture.root, [ 'commit', '-q', '-m', 'main add' ]);
    expect(() => git(fixture.root, [ 'merge', '-q', 'side' ])).toThrow();
    expect(git(fixture.root, [ 'status', '--porcelain=v1' ])).toMatch(/^AA both\.txt/m);

    const outcome = await harness.services.hideFile.hide(harness.context, fileTarget('both.txt'), {
      confirmUnstage: true,
    });

    expect(outcome).toEqual({ kind: 'refused', reason: 'conflict', paths: [] });
  });

  it('matches a name with glob characters literally, so a staged [a].txt is not mistaken for a.txt', async () => {
    writeRepoFile(fixture.root, '[a].txt', 'base\n');
    writeRepoFile(fixture.root, 'a.txt', 'base\n');
    git(fixture.root, [ 'add', '--', '[a].txt', 'a.txt' ]);
    git(fixture.root, [ 'commit', '-q', '-m', 'glob names' ]);
    writeRepoFile(fixture.root, '[a].txt', 'staged\n');
    git(fixture.root, [ 'add', '--', '[a].txt' ]);

    const outcome = await harness.services.hideFile.hide(harness.context, fileTarget('[a].txt'), {
      confirmUnstage: false,
    });

    expect(outcome).toEqual({ kind: 'needs-confirmation', paths: [ '[a].txt' ] });
  });

  it('hides untracked names with spaces, accents, glob characters and a leading hash or bang', async () => {
    const names = [ 'a b.txt', 'é.txt', '[brk]x.txt', '#hash.txt', '!bang.txt', '(x) y.txt', 'a+b.txt' ];
    for (const name of names) {
      writeRepoFile(fixture.root, name, 'local\n');
    }

    for (const name of names) {
      const outcome = await harness.services.hideFile.hide(harness.context, fileTarget(name), {
        confirmUnstage: false,
      });
      expect(outcome, name).toEqual({ kind: 'hidden', mechanism: 'exclude' });
    }

    const snapshot = await harness.services.inspect.execute(harness.context);
    expect(snapshot.entries.map((item) => item.status)).toEqual(names.map(() => 'active'));
    expect(porcelain(fixture.root).filter((line) => line.startsWith('??'))).toEqual([]);
  });

  it('reports a second hide of the same file as already hidden', async () => {
    writeRepoFile(fixture.root, 'draft.txt', 'local\n');
    await harness.services.hideFile.hide(harness.context, fileTarget('draft.txt'), { confirmUnstage: false });

    const again = await harness.services.hideFile.hide(harness.context, fileTarget('draft.txt'), {
      confirmUnstage: false,
    });

    expect(again).toEqual({ kind: 'already-hidden' });
  });

  it('does not hide a file that an existing folder entry already covers', async () => {
    writeRepoFile(fixture.root, 'folder/draft.txt', 'local\n');
    await harness.services.hideFile.hide(harness.context, dirTarget('folder'), {
      confirmUnstage: false,
    });

    const outcome = await harness.services.hideFile.hide(
      harness.context,
      fileTarget('folder/draft.txt'),
      { confirmUnstage: false },
    );

    expect(outcome).toEqual({ kind: 'covered', by: 'folder' });
  });

  it('keeps a manual exclude rule written by the user when the GitVeil entry is removed', async () => {
    writeRepoFile(fixture.root, 'draft.txt', 'local\n');
    const hidden = await harness.services.hideFile.hide(harness.context, fileTarget('draft.txt'), {
      confirmUnstage: false,
    });
    expect(hidden.kind).toBe('hidden');
    writeExcludeLine(fixture.root, '/draft.txt');
    const snapshot = await harness.services.inspect.execute(harness.context);
    const [ item ] = snapshot.entries;

    await harness.services.removeFilter.execute({
      context: harness.context,
      entryId: item?.entry.id ?? '',
    });

    const exclude = readFileSync(join(fixture.root, '.git', 'info', 'exclude'), 'utf8');
    expect(exclude).toContain('/draft.txt');
    expect(exclude).not.toContain('GitVeil managed entries');
    expect(porcelain(fixture.root).some((line) => line.includes('draft.txt'))).toBe(false);
  });
});
