import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { type HideTarget } from '../../src/application/usecases/hide-file';
import { type InspectedEntry } from '../../src/application/usecases/inspect-repository';
import { createDirectoryTarget } from '../../src/domain/filter-target';
import { createRepository, git, type TempRepository, writeRepoFile } from '../support/git-fixture';
import { createHarness, type Harness } from '../support/harness';

const dirTarget = (path: string): HideTarget => {
  const target = createDirectoryTarget(path);
  if (!target.ok || target.value.kind !== 'directory') {
    throw new Error(`invalid fixture directory ${path}`);
  }

  return target.value;
};

const flagOf = (root: string, path: string): string =>
  git(root, [ 'ls-files', '-v', '--', path ]).charAt(0);

const porcelain = (root: string): string[] =>
  git(root, [ 'status', '--porcelain=v1', '--untracked-files=all' ])
    .split('\n')
    .filter((line) => line.length > 0);

describe('hide folder', () => {
  let fixture: TempRepository;
  let harness: Harness;

  const entries = async (): Promise<readonly InspectedEntry[]> =>
    (await harness.services.inspect.execute(harness.context)).entries;

  const hide = (path: string, confirmUnstage = false) =>
    harness.services.hideFile.hide(harness.context, dirTarget(path), { confirmUnstage });

  beforeEach(async () => {
    fixture = createRepository('hide-folder');
    writeRepoFile(fixture.root, 'pasta/tracked.txt', 'base\n');
    writeRepoFile(fixture.root, 'pasta/second.txt', 'base\n');
    writeRepoFile(fixture.root, 'outside.txt', 'base\n');
    git(fixture.root, [ 'add', '--', 'pasta', 'outside.txt' ]);
    git(fixture.root, [ 'commit', '-q', '-m', 'base' ]);
    harness = await createHarness(fixture.root);
  });

  afterEach(() => fixture.cleanup());

  it('combines Exclude for untracked files with Skip Worktree for tracked files, without changing content', async () => {
    writeRepoFile(fixture.root, 'pasta/tracked.txt', 'changed\n');
    writeRepoFile(fixture.root, 'pasta/new.txt', 'local\n');

    const outcome = await hide('pasta');

    expect(outcome).toEqual({ kind: 'hidden', mechanism: 'exclude' });
    expect(flagOf(fixture.root, 'pasta/tracked.txt')).toBe('S');
    expect(flagOf(fixture.root, 'pasta/second.txt')).toBe('S');
    expect(porcelain(fixture.root)).toEqual([]);
    const [ item ] = await entries();
    expect(item?.status).toBe('active');
    expect([ ...(item?.entry.ownedPaths ?? []) ].sort()).toEqual([
      'pasta/second.txt',
      'pasta/tracked.txt',
    ]);
  });

  it('asks before unstaging a staged file inside the folder and creates nothing when cancelled', async () => {
    writeRepoFile(fixture.root, 'pasta/tracked.txt', 'staged\n');
    git(fixture.root, [ 'add', '--', 'pasta/tracked.txt' ]);

    const outcome = await hide('pasta');

    expect(outcome).toEqual({ kind: 'needs-confirmation', paths: [ 'pasta/tracked.txt' ] });
    expect(await entries()).toEqual([]);
    expect(git(fixture.root, [ 'diff', '--cached', '--name-only' ]).trim()).toBe('pasta/tracked.txt');
  });

  it('unstages the staged file inside the folder when confirmed and keeps its content', async () => {
    writeRepoFile(fixture.root, 'pasta/tracked.txt', 'staged\n');
    git(fixture.root, [ 'add', '--', 'pasta/tracked.txt' ]);

    const outcome = await hide('pasta', true);

    expect(outcome).toEqual({ kind: 'hidden', mechanism: 'exclude' });
    expect(git(fixture.root, [ 'diff', '--cached', '--name-only' ]).trim()).toBe('');
    expect(flagOf(fixture.root, 'pasta/tracked.txt')).toBe('S');
    expect(git(fixture.root, [ 'show', ':pasta/tracked.txt' ])).toBe('base\n');
  });

  it('refuses the whole folder when a file inside it is in a merge conflict', async () => {
    git(fixture.root, [ 'checkout', '-q', '-b', 'other' ]);
    writeRepoFile(fixture.root, 'pasta/tracked.txt', 'other\n');
    git(fixture.root, [ 'commit', '-q', '-am', 'other' ]);
    git(fixture.root, [ 'checkout', '-q', 'main' ]);
    writeRepoFile(fixture.root, 'pasta/tracked.txt', 'main\n');
    git(fixture.root, [ 'commit', '-q', '-am', 'main' ]);
    expect(() => git(fixture.root, [ 'merge', '-q', 'other' ])).toThrow();

    const outcome = await hide('pasta', true);

    expect(outcome).toEqual({ kind: 'refused', reason: 'conflict', paths: [ 'pasta/tracked.txt' ] });
    expect(await entries()).toEqual([]);
  });

  it('reveals only the flags it set, keeping a flag that was already there and the content', async () => {
    git(fixture.root, [ 'update-index', '--skip-worktree', '--', 'pasta/second.txt' ]);
    writeRepoFile(fixture.root, 'pasta/tracked.txt', 'changed\n');

    await hide('pasta');
    const [ item ] = await entries();
    expect(item?.entry.ownedPaths).toEqual([ 'pasta/tracked.txt' ]);

    await harness.services.removeFilter.execute({
      context: harness.context,
      entryId: item?.entry.id ?? '',
    });

    expect(flagOf(fixture.root, 'pasta/tracked.txt')).toBe('H');
    expect(flagOf(fixture.root, 'pasta/second.txt')).toBe('S');
    expect(readFileSync(join(fixture.root, 'pasta', 'tracked.txt'), 'utf8')).toBe('changed\n');
    const snapshot = await harness.services.inspect.execute(harness.context);
    expect(snapshot.externalFlags.map((flag) => flag.path)).toEqual([ 'pasta/second.txt' ]);
  });

  it('keeps the folder registration across service instances and recovers the same owned paths', async () => {
    writeRepoFile(fixture.root, 'pasta/new.txt', 'local\n');
    await hide('pasta');

    const again = await createHarness(fixture.root);
    const snapshot = await again.services.inspect.execute(again.context);

    expect(snapshot.entries.map((item) => item.entry.target.kind)).toEqual([ 'directory' ]);
    expect([ ...(snapshot.entries[0]?.entry.ownedPaths ?? []) ].sort()).toEqual([
      'pasta/second.txt',
      'pasta/tracked.txt',
    ]);
    expect(snapshot.entries[0]?.status).toBe('active');
  });

  it('reports a tracked file added to a hidden folder as divergent, and resuming covers it', async () => {
    await hide('pasta');
    writeRepoFile(fixture.root, 'pasta/added.txt', 'tracked later\n');
    git(fixture.root, [ 'add', '-f', '--', 'pasta/added.txt' ]);
    git(fixture.root, [ 'commit', '-q', '-m', 'add' ]);

    const [ before ] = await entries();
    expect(before?.status).toBe('divergent');

    const id = before?.entry.id ?? '';
    await harness.services.setEntrySuspended.execute(harness.context, id, true);
    await harness.services.setEntrySuspended.execute(harness.context, id, false);

    const [ after ] = await entries();
    expect(after?.status).toBe('active');
    expect(flagOf(fixture.root, 'pasta/added.txt')).toBe('S');
  });

  it('hides a folder whose name has spaces, accents and glob characters', async () => {
    writeRepoFile(fixture.root, 'pasta [1] é/tracked.txt', 'changed\n');
    git(fixture.root, [ 'add', '--', 'pasta [1] é/tracked.txt' ]);
    git(fixture.root, [ 'commit', '-q', '-m', 'odd folder' ]);
    writeRepoFile(fixture.root, 'pasta [1] é/tracked.txt', 'edited\n');
    writeRepoFile(fixture.root, 'pasta [1] é/new.txt', 'local\n');

    const outcome = await hide('pasta [1] é');

    expect(outcome).toEqual({ kind: 'hidden', mechanism: 'exclude' });
    expect(flagOf(fixture.root, 'pasta [1] é/tracked.txt')).toBe('S');
    expect(porcelain(fixture.root)).toEqual([]);
  });

  it('protects local edits to tracked files inside a hidden folder during a protected checkout', async () => {
    git(fixture.root, [ 'branch', 'feature' ]);
    writeRepoFile(fixture.root, 'pasta/tracked.txt', 'changed\n');
    await hide('pasta');

    const outcome = await harness.services.protectedOperation.execute(harness.context, {
      kind: 'checkout',
      ref: 'feature',
    });

    expect(outcome).toMatchObject({ kind: 'completed', stashRestored: true });
    expect(git(fixture.root, [ 'branch', '--show-current' ]).trim()).toBe('feature');
    expect(readFileSync(join(fixture.root, 'pasta', 'tracked.txt'), 'utf8')).toBe('changed\n');
    expect(flagOf(fixture.root, 'pasta/tracked.txt')).toBe('S');
    expect(git(fixture.root, [ 'stash', 'list' ]).trim()).toBe('');
  });

  it('does not clear the skip-worktree flags that a sparse checkout set on files outside the folder', async () => {
    writeRepoFile(fixture.root, 'other/x.txt', 'base\n');
    git(fixture.root, [ 'add', '--', 'other/x.txt' ]);
    git(fixture.root, [ 'commit', '-q', '-m', 'other' ]);
    git(fixture.root, [ 'sparse-checkout', 'init', '--cone' ]);
    git(fixture.root, [ 'sparse-checkout', 'set', 'pasta' ]);
    expect(flagOf(fixture.root, 'other/x.txt')).toBe('S');
    await hide('pasta');
    const [ item ] = await entries();

    await harness.services.removeFilter.execute({
      context: harness.context,
      entryId: item?.entry.id ?? '',
    });

    expect(flagOf(fixture.root, 'other/x.txt')).toBe('S');
    expect(flagOf(fixture.root, 'pasta/tracked.txt')).toBe('H');
  });
});
