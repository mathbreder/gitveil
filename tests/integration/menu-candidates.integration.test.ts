import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { candidatePaths } from '../../src/domain/candidate-paths';
import { GitInspection } from '../../src/infrastructure/git/git-inspection';
import { GitRunner } from '../../src/infrastructure/git/git-runner';
import {
  createRepository,
  createTempDirectory,
  git,
  removeDirectory,
  type TempRepository,
  writeRepoFile,
} from '../support/git-fixture';

const inspection = new GitInspection(new GitRunner('git'));

const candidatesOf = async (root: string): Promise<string[]> =>
  candidatePaths(await inspection.listVisiblePaths(root), await inspection.readIndexFlags(root));

describe('menu candidates follow the rules Git already applies', () => {
  let fixture: TempRepository;
  let globalDirectory: string;

  beforeEach(() => {
    fixture = createRepository('menu-candidates');
    globalDirectory = createTempDirectory('menu-global');
    writeRepoFile(fixture.root, 'tracked.log', 'tracked\n');
    writeRepoFile(fixture.root, 'owned.ts', 'owned\n');
    writeRepoFile(fixture.root, 'plain.ts', 'plain\n');
    git(fixture.root, [ 'add', '-f', '--', 'tracked.log', 'owned.ts', 'plain.ts' ]);
    git(fixture.root, [ 'commit', '-q', '-m', 'base' ]);
    writeRepoFile(fixture.root, '.gitignore', '*.log\n!keep.log\nbuild/\n*.bak\n');
    writeRepoFile(fixture.root, 'sub/.gitignore', 'secret.txt\n');
    writeRepoFile(fixture.root, 'sub/secret.txt', 's\n');
    writeRepoFile(fixture.root, 'sub/ok.txt', 'o\n');
    writeRepoFile(fixture.root, 'keep.log', 'k\n');
    writeRepoFile(fixture.root, 'build/out.js', 'b\n');
    writeRepoFile(fixture.root, 'build/deep/x.js', 'x\n');
    writeRepoFile(fixture.root, 'x.bak', 'x\n');
    writeRepoFile(fixture.root, 'manual.tmp', 'm\n');
    writeRepoFile(fixture.root, 'a.ts', 'a\n');
    appendFileSync(join(fixture.root, '.git', 'info', 'exclude'), 'manual.tmp\n');
    const globalFile = join(globalDirectory, 'ignore');
    writeFileSync(globalFile, '*.glob\n');
    git(fixture.root, [ 'config', 'core.excludesFile', globalFile ]);
    writeRepoFile(fixture.root, 'g.glob', 'g\n');
    git(fixture.root, [ 'update-index', '--skip-worktree', '--', 'owned.ts' ]);
  });

  afterEach(() => {
    fixture.cleanup();
    removeDirectory(globalDirectory);
  });

  it('keeps visible files, negations and tracked files that match an ignore pattern', async () => {
    const candidates = await candidatesOf(fixture.root);

    expect(candidates).toEqual(
      expect.arrayContaining([ 'a.ts', 'plain.ts', 'tracked.log', 'keep.log', 'sub/ok.txt' ]),
    );
  });

  it('hides ignored files from every rule source and ignored directories with their descendants', async () => {
    const candidates = await candidatesOf(fixture.root);

    for (const ignored of [
      'sub/secret.txt',
      'build/out.js',
      'build/deep/x.js',
      'x.bak',
      'manual.tmp',
      'g.glob',
    ]) {
      expect(candidates).not.toContain(ignored);
    }
  });

  it('does not offer actions on tracked files whose flags belong to another tool', async () => {
    expect(await candidatesOf(fixture.root)).not.toContain('owned.ts');
  });

  it('updates when the ignore rules change', async () => {
    writeRepoFile(fixture.root, 'new.log', 'n\n');
    expect(await candidatesOf(fixture.root)).not.toContain('new.log');

    writeRepoFile(fixture.root, '.gitignore', 'build/\n');

    expect(await candidatesOf(fixture.root)).toContain('new.log');
  });

  it('updates when the branch changes the ignore rules', async () => {
    const original = git(fixture.root, [ 'rev-parse', '--abbrev-ref', 'HEAD' ]).trim();
    git(fixture.root, [ 'checkout', '-q', '-b', 'ignores-a-ts' ]);
    writeRepoFile(fixture.root, '.gitignore', '*.log\nbuild/\n*.bak\na.ts\n');
    git(fixture.root, [ 'add', '--', '.gitignore' ]);
    git(fixture.root, [ 'commit', '-q', '-m', 'ignore a.ts' ]);
    expect(await candidatesOf(fixture.root)).not.toContain('a.ts');

    git(fixture.root, [ 'checkout', '-q', original ]);

    expect(await candidatesOf(fixture.root)).toContain('a.ts');
  });

  it('applies the same rules inside a Git worktree', async () => {
    git(fixture.root, [ 'add', '--', '.gitignore', 'sub/.gitignore' ]);
    git(fixture.root, [ 'commit', '-q', '-m', 'ignores' ]);
    const worktree = createTempDirectory('menu-worktree');
    git(fixture.root, [ 'worktree', 'add', '-q', '--detach', join(worktree, 'wt') ]);
    const root = join(worktree, 'wt');
    writeRepoFile(root, 'build/x.js', 'x\n');
    writeRepoFile(root, 'visible.ts', 'v\n');

    const candidates = await candidatesOf(root);

    expect(candidates).toContain('visible.ts');
    expect(candidates).not.toContain('build/x.js');
    removeDirectory(worktree);
  });

  it('keeps the answers of two repositories separate', async () => {
    const other = createRepository('menu-candidates-other');
    try {
      writeRepoFile(other.root, 'only-here.ts', 'o\n');

      expect(await candidatesOf(other.root)).toContain('only-here.ts');
      expect(await candidatesOf(other.root)).not.toContain('a.ts');
    } finally {
      other.cleanup();
    }
  });

  it('reports a folder that is not a Git repository as a failure to list', async () => {
    const plain = createTempDirectory('menu-plain');
    try {
      await expect(inspection.listVisiblePaths(plain)).rejects.toThrow();
    } finally {
      removeDirectory(plain);
    }
  });
});
