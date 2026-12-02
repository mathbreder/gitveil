import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createFileTarget } from '../../src/domain/filter-target';
import { type RelativePath } from '../../src/domain/relative-path';
import { createRepository, git, type TempRepository, writeRepoFile } from '../support/git-fixture';
import { createHarness, type Harness } from '../support/harness';

const rel = (path: string): RelativePath => {
  const target = createFileTarget(path);
  if (!target.ok || target.value.kind !== 'file') {
    throw new Error(`invalid fixture path ${path}`);
  }

  return target.value.path;
};

describe('switch blockers', () => {
  let fixture: TempRepository;
  let harness: Harness;

  const readBlockers = async (paths: readonly string[]): Promise<Record<string, string[]>> => {
    const blockers = await harness.services.inspection.readSwitchBlockers(
      harness.context.root,
      paths.map(rel),
    );

    return Object.fromEntries([ ...blockers ].map(([ branch, list ]) => [ branch, [ ...list ] ]));
  };

  const commitOnBranch = (branch: string, files: Record<string, string | null>): void => {
    git(fixture.root, [ 'checkout', '-q', '-b', branch, 'main' ]);
    for (const [ path, content ] of Object.entries(files)) {
      if (content === null) {
        git(fixture.root, [ 'rm', '-q', '--', path ]);
      } else {
        writeRepoFile(fixture.root, path, content);
        git(fixture.root, [ 'add', '--', path ]);
      }
    }
    git(fixture.root, [ 'commit', '-q', '-m', branch ]);
    git(fixture.root, [ 'checkout', '-q', 'main' ]);
  };

  beforeEach(async () => {
    fixture = createRepository('switch-blockers');
    writeRepoFile(fixture.root, 'config.local.json', 'base\n');
    writeRepoFile(fixture.root, 'a[1].txt', 'base\n');
    writeRepoFile(fixture.root, 'pasta com ç/nota.md', 'base\n');
    git(fixture.root, [ 'add', '--', 'config.local.json', 'a[1].txt', 'pasta com ç/nota.md' ]);
    git(fixture.root, [ 'commit', '-q', '-m', 'base' ]);
    harness = await createHarness(fixture.root);
  });

  afterEach(() => {
    fixture.cleanup();
  });

  it('reports a branch whose file differs when the managed local change would be overwritten', async () => {
    commitOnBranch('alvo', { 'config.local.json': 'alvo\n' });
    writeRepoFile(fixture.root, 'config.local.json', 'local\n');

    expect(await readBlockers([ 'config.local.json' ])).toEqual({ alvo: [ 'config.local.json' ] });
  });

  it('still blocks when the local change is hidden by skip-worktree', async () => {
    commitOnBranch('alvo', { 'config.local.json': 'alvo\n' });
    writeRepoFile(fixture.root, 'config.local.json', 'local\n');
    git(fixture.root, [ 'update-index', '--skip-worktree', '--', 'config.local.json' ]);

    expect(await readBlockers([ 'config.local.json' ])).toEqual({ alvo: [ 'config.local.json' ] });
  });

  it('still blocks when the local change is hidden by assume-unchanged', async () => {
    commitOnBranch('alvo', { 'config.local.json': 'alvo\n' });
    writeRepoFile(fixture.root, 'config.local.json', 'local\n');
    git(fixture.root, [ 'update-index', '--assume-unchanged', '--', 'config.local.json' ]);

    expect(await readBlockers([ 'config.local.json' ])).toEqual({ alvo: [ 'config.local.json' ] });
  });

  it('does not block a file that is not changed locally', async () => {
    commitOnBranch('alvo', { 'config.local.json': 'alvo\n' });

    expect(await readBlockers([ 'config.local.json' ])).toEqual({});
  });

  it('does not block when the target branch has the same content as HEAD', async () => {
    commitOnBranch('alvo', { 'a[1].txt': 'base\nextra\n' });
    git(fixture.root, [ 'branch', 'mesma', 'main' ]);
    writeRepoFile(fixture.root, 'config.local.json', 'local\n');

    expect(await readBlockers([ 'config.local.json' ])).toEqual({});
  });

  it('blocks when the target branch removes a file that has a local change', async () => {
    commitOnBranch('sem-arquivo', { 'config.local.json': null });
    writeRepoFile(fixture.root, 'config.local.json', 'local\n');

    expect(await readBlockers([ 'config.local.json' ])).toEqual({
      'sem-arquivo': [ 'config.local.json' ],
    });
  });

  it('blocks when an untracked local file is tracked by the target branch', async () => {
    commitOnBranch('traz', { 'novo.txt': 'do alvo\n' });
    writeRepoFile(fixture.root, 'novo.txt', 'local\n');

    expect(await readBlockers([ 'novo.txt' ])).toEqual({ traz: [ 'novo.txt' ] });
  });

  it('ignores a path that does not exist locally nor in the target branch', async () => {
    commitOnBranch('alvo', { 'config.local.json': 'alvo\n' });

    expect(await readBlockers([ 'inexistente.txt' ])).toEqual({});
  });

  it('handles paths with spaces, accents and glob characters', async () => {
    commitOnBranch('alvo', { 'a[1].txt': 'alvo\n', 'pasta com ç/nota.md': 'alvo\n' });
    writeRepoFile(fixture.root, 'a[1].txt', 'local\n');
    writeRepoFile(fixture.root, 'pasta com ç/nota.md', 'local\n');

    expect(await readBlockers([ 'a[1].txt', 'pasta com ç/nota.md' ])).toEqual({
      alvo: [ 'a[1].txt', 'pasta com ç/nota.md' ],
    });
  });

  it('never reports the branch that is currently checked out', async () => {
    writeRepoFile(fixture.root, 'config.local.json', 'local\n');

    expect(await readBlockers([ 'config.local.json' ])).toEqual({});
  });

  it('returns nothing when there are no managed file paths', async () => {
    expect(await readBlockers([])).toEqual({});
  });
});
