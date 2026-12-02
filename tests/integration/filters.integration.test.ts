import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { EXCLUDE_BLOCK_START } from '../../src/domain/exclude-block';
import { type FilterMechanism } from '../../src/domain/filter-entry';
import {
  createDirectoryTarget,
  createFileTarget,
  createPatternTarget,
  type FilterTarget,
} from '../../src/domain/filter-target';
import { createRepository, git, type TempRepository, writeRepoFile } from '../support/git-fixture';
import { createHarness, flagLines, type Harness, readRepoFile, statusLines, writeExcludeLine } from '../support/harness';

const targetPath = (target: FilterTarget): string =>
  target.kind === 'pattern' ? target.pattern : target.path;

const file = (path: string): FilterTarget => {
  const target = createFileTarget(path);
  if (!target.ok) {
    throw new Error(`invalid fixture path ${path}`);
  }

  return target.value;
};

const dir = (path: string): FilterTarget => {
  const target = createDirectoryTarget(path);
  if (!target.ok) {
    throw new Error(`invalid fixture directory ${path}`);
  }

  return target.value;
};

const isIgnored = (root: string, path: string): boolean => {
  try {
    execFileSync('git', [ 'check-ignore', '-q', '--no-index', '--', path ], { cwd: root, stdio: 'ignore' });

    return true;
  } catch {
    return false;
  }
};

const addOk = async (harness: Harness, target: FilterTarget, mechanism: FilterMechanism) => {
  const outcome = await harness.services.addFilter.execute({
    context: harness.context,
    target,
    mechanism,
  });
  if (!outcome.ok) {
    throw new Error(`add failed: ${outcome.error.code} ${outcome.error.detail}`);
  }

  return outcome.value;
};

describe('Exclude mechanism', () => {
  let fixture: TempRepository;
  let harness: Harness;

  beforeEach(async () => {
    fixture = createRepository('exclude');
    harness = await createHarness(fixture.root);
  });

  afterEach(() => fixture.cleanup());

  it('ignores untracked files through a managed block and keeps external lines', async () => {
    writeExcludeLine(fixture.root, '# my own rule');
    writeExcludeLine(fixture.root, 'personal-notes.txt');
    writeRepoFile(fixture.root, 'build.log', 'x');

    await addOk(harness, file('build.log'), 'exclude');

    const content = readRepoFile(fixture.root, '.git/info/exclude');
    expect(content).toContain('# my own rule');
    expect(content).toContain('personal-notes.txt');
    expect(content).toContain(EXCLUDE_BLOCK_START);
    expect(isIgnored(fixture.root, 'build.log')).toBe(true);
    expect(statusLines(fixture.root)).toEqual([]);
  });

  it('suspends and resumes the exclusion without losing the registration', async () => {
    writeRepoFile(fixture.root, 'cache/data.bin', 'x');
    await addOk(harness, dir('cache'), 'exclude');
    expect(isIgnored(fixture.root, 'cache/data.bin')).toBe(true);

    const disabled = await harness.services.setRepositoryFilters.execute(harness.context, false);
    expect(disabled.ok).toBe(true);
    expect(isIgnored(fixture.root, 'cache/data.bin')).toBe(false);
    expect(readRepoFile(fixture.root, '.git/info/exclude')).not.toContain(EXCLUDE_BLOCK_START);

    const snapshot = await harness.services.inspect.execute(harness.context);
    expect(snapshot.entries.map((item) => item.status)).toEqual([ 'suspended' ]);

    await harness.services.setRepositoryFilters.execute(harness.context, true);
    expect(isIgnored(fixture.root, 'cache/data.bin')).toBe(true);
  });

  it('does not duplicate registrations and rejects invalid patterns before writing', async () => {
    writeRepoFile(fixture.root, 'a.log', 'x');
    await addOk(harness, file('a.log'), 'exclude');
    const duplicate = await harness.services.addFilter.execute({
      context: harness.context,
      target: file('a.log'),
      mechanism: 'exclude',
    });
    expect(duplicate.ok).toBe(false);

    const pattern = createPatternTarget('*.tmp');
    if (!pattern.ok) {
      throw new Error('pattern fixture must be valid');
    }
    await addOk(harness, pattern.value, 'exclude');
    expect(readRepoFile(fixture.root, '.git/info/exclude').match(/\*\.tmp/g)).toHaveLength(1);
  });

  it('handles paths with spaces, accents and glob characters', async () => {
    writeRepoFile(fixture.root, 'pasta com espaço/ação [1].md', 'x');
    await addOk(harness, file('pasta com espaço/ação [1].md'), 'exclude');
    expect(isIgnored(fixture.root, 'pasta com espaço/ação [1].md')).toBe(true);
  });

  it('does not change tracked files or the index when excluded', async () => {
    writeRepoFile(fixture.root, 'README.md', '# changed\n');
    await addOk(harness, file('README.md'), 'exclude');
    expect(statusLines(fixture.root)).toEqual([ ' M README.md' ]);
    expect(git(fixture.root, [ 'diff', '--cached', '--name-only' ])).toBe('');
  });
});

describe('Skip Worktree and Assume Unchanged mechanisms', () => {
  let fixture: TempRepository;
  let harness: Harness;

  beforeEach(async () => {
    fixture = createRepository('flags');
    writeRepoFile(fixture.root, 'config/local.json', '{"v":1}\n');
    git(fixture.root, [ 'add', '--', 'config/local.json' ]);
    git(fixture.root, [ 'commit', '-q', '-m', 'config' ]);
    harness = await createHarness(fixture.root);
  });

  afterEach(() => fixture.cleanup());

  it('hides local edits with skip-worktree and restores them visibly when suspended', async () => {
    writeRepoFile(fixture.root, 'config/local.json', '{"v":2}\n');
    await addOk(harness, file('config/local.json'), 'skip-worktree');
    expect(flagLines(fixture.root)).toContain('S config/local.json');
    expect(statusLines(fixture.root)).toEqual([]);

    await harness.services.setRepositoryFilters.execute(harness.context, false);
    expect(flagLines(fixture.root)).toContain('H config/local.json');
    expect(statusLines(fixture.root)).toEqual([ ' M config/local.json' ]);

    await harness.services.setRepositoryFilters.execute(harness.context, true);
    expect(statusLines(fixture.root)).toEqual([]);
  });

  it('uses assume-unchanged as a separate flag and never mixes it with skip-worktree', async () => {
    await addOk(harness, file('config/local.json'), 'assume-unchanged');
    expect(flagLines(fixture.root)).toContain('h config/local.json');
    const snapshot = await harness.services.inspect.execute(harness.context);
    expect(snapshot.entries[0]?.entry.mechanism).toBe('assume-unchanged');
    expect(snapshot.entries[0]?.observed.applied).toBe(true);
  });

  it('refuses flags on untracked files and reports the reason', async () => {
    writeRepoFile(fixture.root, 'draft.txt', 'x');
    const outcome = await harness.services.addFilter.execute({
      context: harness.context,
      target: file('draft.txt'),
      mechanism: 'skip-worktree',
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.ok ? '' : outcome.error.code).toBe('not-tracked');
    const snapshot = await harness.services.inspect.execute(harness.context);
    expect(snapshot.entries).toHaveLength(0);
  });

  it('rejects skip-worktree on directories', async () => {
    const outcome = await harness.services.addFilter.execute({
      context: harness.context,
      target: dir('config'),
      mechanism: 'skip-worktree',
    });
    expect(outcome.ok).toBe(false);
  });

  it('keeps ownership of its flag when the repository state is re-applied', async () => {
    await addOk(harness, file('config/local.json'), 'skip-worktree');
    const reapplied = await harness.services.setRepositoryFilters.execute(harness.context, true);
    expect(reapplied.ok).toBe(true);
    const snapshot = await harness.services.inspect.execute(harness.context);
    expect(snapshot.entries[0]?.managedByExtension).toBe(true);

    const entryId = snapshot.entries[0]?.entry.id ?? '';
    await harness.services.removeFilter.execute({ context: harness.context, entryId });
    expect(flagLines(fixture.root)).toContain('H config/local.json');
  });

  it('does not clear a flag it did not set when the entry is removed', async () => {
    git(fixture.root, [ 'update-index', '--skip-worktree', '--', 'config/local.json' ]);
    await addOk(harness, file('config/local.json'), 'skip-worktree');
    const snapshot = await harness.services.inspect.execute(harness.context);
    expect(snapshot.entries[0]?.managedByExtension).toBe(false);
    const entryId = snapshot.entries[0]?.entry.id ?? '';

    const removed = await harness.services.removeFilter.execute({
      context: harness.context,
      entryId,
    });
    expect(removed.ok).toBe(true);
    expect(flagLines(fixture.root)).toContain('S config/local.json');
  });

  it('removes only the flags it owns when the entry is removed', async () => {
    await addOk(harness, file('config/local.json'), 'skip-worktree');
    const snapshot = await harness.services.inspect.execute(harness.context);
    const entryId = snapshot.entries[0]?.entry.id ?? '';
    await harness.services.removeFilter.execute({ context: harness.context, entryId });
    expect(flagLines(fixture.root)).toContain('H config/local.json');
  });

  it('changes the mechanism, releasing the old flag before applying the new one', async () => {
    await addOk(harness, file('config/local.json'), 'skip-worktree');
    const snapshot = await harness.services.inspect.execute(harness.context);
    const entryId = snapshot.entries[0]?.entry.id ?? '';
    const changed = await harness.services.changeFilterType.execute({
      context: harness.context,
      entryId,
      mechanism: 'assume-unchanged',
    });
    expect(changed.ok).toBe(true);
    expect(flagLines(fixture.root)).toContain('h config/local.json');
  });

  it('reports divergence when a flag is changed outside GitVeil', async () => {
    await addOk(harness, file('config/local.json'), 'skip-worktree');
    git(fixture.root, [ 'update-index', '--no-skip-worktree', '--', 'config/local.json' ]);
    const snapshot = await harness.services.inspect.execute(harness.context);
    expect(snapshot.entries[0]?.status).toBe('divergent');
  });

  it('lists flags created outside GitVeil as external', async () => {
    writeRepoFile(fixture.root, 'other.txt', 'a');
    git(fixture.root, [ 'add', '--', 'other.txt' ]);
    git(fixture.root, [ 'commit', '-q', '-m', 'other' ]);
    git(fixture.root, [ 'update-index', '--assume-unchanged', '--', 'other.txt' ]);
    const snapshot = await harness.services.inspect.execute(harness.context);
    expect(snapshot.externalFlags.map((flag) => flag.path)).toEqual([ 'other.txt' ]);
  });
});

describe('persistence and worktrees', () => {
  let fixture: TempRepository;

  beforeEach(() => {
    fixture = createRepository('persist');
  });

  afterEach(() => fixture.cleanup());

  it('keeps the configuration after a new service instance is created', async () => {
    writeRepoFile(fixture.root, 'x.log', 'x');
    const first = await createHarness(fixture.root);
    await addOk(first, file('x.log'), 'exclude');

    const second = await createHarness(fixture.root);
    const snapshot = await second.services.inspect.execute(second.context);
    expect(snapshot.entries.map((item) => targetPath(item.entry.target))).toEqual([ 'x.log' ]);
    expect(snapshot.entries[0]?.status).toBe('active');
  });

  it('shares the exclude file between worktrees and keeps the entries of both', async () => {
    const worktree = join(fixture.root, '..', 'wt-feature').replace(/\\/g, '/');
    git(fixture.root, [ 'worktree', 'add', '-q', '-b', 'feature', worktree ]);
    writeRepoFile(fixture.root, 'main.log', 'x');
    writeRepoFile(worktree, 'feature.log', 'y');

    const main = await createHarness(fixture.root);
    const feature = await createHarness(worktree);
    await addOk(main, file('main.log'), 'exclude');
    await addOk(feature, file('feature.log'), 'exclude');

    const content = readRepoFile(fixture.root, '.git/info/exclude');
    expect(content).toContain('/main.log');
    expect(content).toContain('/feature.log');

    const mainSnapshot = await main.services.inspect.execute(main.context);
    expect(mainSnapshot.entries.map((item) => targetPath(item.entry.target))).toEqual([ 'main.log' ]);
    const featureSnapshot = await feature.services.inspect.execute(feature.context);
    expect(featureSnapshot.entries.map((item) => targetPath(item.entry.target))).toEqual([ 'feature.log' ]);
  });
});

