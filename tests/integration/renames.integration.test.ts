import { existsSync } from 'node:fs';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { type ProtectedOutcome } from '../../src/application/usecases/protected-operation';
import { createRepository, git, type TempRepository, writeRepoFile } from '../support/git-fixture';
import { createHarness, type Harness } from '../support/harness';
import {
  directoryTarget,
  excludeContains,
  fileTarget,
  flagOf,
  porcelain,
  readText,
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

const entryTargets = async (harness: Harness): Promise<string[]> => {
  const snapshot = await harness.services.inspect.execute(harness.context);

  return snapshot.entries.flatMap((item) =>
    (item.entry.target.kind === 'file' ? [ `${item.entry.target.path}:${item.entry.mechanism}` ] : []));
};

describe('renames of hidden files across branch transitions', () => {
  let fixture: TempRepository;
  let harness: Harness;

  beforeEach(() => {
    fixture = createRepository('renames');
  });

  afterEach(() => fixture.cleanup());

  it('moves the hidden intent to the renamed path and returns it when switching back', async () => {
    commitFiles(fixture.root, 'add a', { 'a.txt': 'orig\n' });
    branchFrom(fixture.root, 'renamed', () => {
      git(fixture.root, [ 'mv', 'a.txt', 'b.txt' ]);
      git(fixture.root, [ 'commit', '-q', '-m', 'rename a to b' ]);
    });
    harness = await createHarness(fixture.root);
    await harness.services.hideFile.hide(harness.context, fileTarget('a.txt'), { confirmUnstage: false });
    writeRepoFile(fixture.root, 'a.txt', 'local edit\n');

    const toRenamed = await checkout(harness, 'renamed');

    expect(toRenamed).toMatchObject({ kind: 'completed', unmigratedRenames: [] });
    expect(existsSync(`${fixture.root}/a.txt`)).toBe(false);
    expect(readText(fixture.root, 'b.txt')).toBe('local edit\n');
    expect(flagOf(fixture.root, 'b.txt')).toBe('S');
    expect(porcelain(fixture.root)).toEqual([]);
    expect(await entryTargets(harness)).toEqual([ 'b.txt:skip-worktree' ]);

    const back = await checkout(harness, 'main');

    expect(back).toMatchObject({ kind: 'completed', unmigratedRenames: [] });
    expect(readText(fixture.root, 'a.txt')).toBe('local edit\n');
    expect(flagOf(fixture.root, 'a.txt')).toBe('S');
    expect(existsSync(`${fixture.root}/b.txt`)).toBe(false);
    expect(porcelain(fixture.root)).toEqual([]);
    expect(await entryTargets(harness)).toEqual([ 'a.txt:skip-worktree' ]);
  });

  it('keeps the intent on the original path when the target only copies the file', async () => {
    commitFiles(fixture.root, 'add a', { 'a.txt': 'one\ntwo\nthree\n' });
    branchFrom(fixture.root, 'copied', () => {
      commitFiles(fixture.root, 'copy a', {
        'a.txt': 'one\ntwo\nthree\nextra\n',
        'b.txt': 'one\ntwo\nthree\n',
      });
    });
    harness = await createHarness(fixture.root);
    await harness.services.hideFile.hide(harness.context, fileTarget('a.txt'), { confirmUnstage: false });
    writeRepoFile(fixture.root, 'a.txt', 'local one\ntwo\nthree\n');
    const base = await harness.services.inspection.readHead(fixture.root);
    if (base === undefined) {
      throw new Error('repository has no HEAD');
    }

    const candidates = await harness.services.inspection.listRenameCandidates(
      fixture.root,
      base,
      'copied',
    );
    const outcome = await checkout(harness, 'copied');

    expect(candidates.some((candidate) => candidate.kind === 'copy')).toBe(true);
    expect(outcome).toMatchObject({ kind: 'completed', unmigratedRenames: [] });
    expect(await entryTargets(harness)).toEqual([ 'a.txt:skip-worktree' ]);
    expect(readText(fixture.root, 'a.txt')).toBe('local one\ntwo\nthree\nextra\n');
    expect(readText(fixture.root, 'b.txt')).toBe('one\ntwo\nthree\n');
    expect(porcelain(fixture.root)).toEqual([]);
    expect(excludeContains(fixture.root, '/b.txt')).toBe(false);
  });

  it('reports a low-similarity rename instead of migrating or hiding it silently', async () => {
    const lines = (count: number): string => Array.from({ length: count }, (_, index) =>
      `line ${index + 1}\n`).join('');
    commitFiles(fixture.root, 'add a', { 'a.txt': lines(10) });
    const reworked = `${lines(7)}new 8\nnew 9\nnew 10\n`;
    branchFrom(fixture.root, 'reworked', () => {
      git(fixture.root, [ 'mv', 'a.txt', 'b.txt' ]);
      writeRepoFile(fixture.root, 'b.txt', reworked);
      git(fixture.root, [ 'add', '--', 'b.txt' ]);
      git(fixture.root, [ 'commit', '-q', '-m', 'rename and rework a' ]);
    });
    harness = await createHarness(fixture.root);
    await harness.services.hideFile.hide(harness.context, fileTarget('a.txt'), { confirmUnstage: false });
    const base = await harness.services.inspection.readHead(fixture.root);
    if (base === undefined) {
      throw new Error('repository has no HEAD');
    }

    const candidates = await harness.services.inspection.listRenameCandidates(
      fixture.root,
      base,
      'reworked',
    );
    const outcome = await checkout(harness, 'reworked');

    expect(candidates).toEqual([ expect.objectContaining({ kind: 'rename', source: 'a.txt', target: 'b.txt' }) ]);
    expect(candidates[0]?.score).toBeLessThan(90);
    expect(outcome).toMatchObject({
      kind: 'completed',
      unmigratedRenames: [ { from: 'a.txt', to: 'b.txt', reason: 'low-similarity' } ],
    });
    expect(await entryTargets(harness)).toEqual([ 'a.txt:skip-worktree' ]);
    expect(readText(fixture.root, 'b.txt')).toBe(reworked);
  });

  it('reports a managed file that leaves a hidden folder during a checkout', async () => {
    commitFiles(fixture.root, 'add secret', { 'secret/a.txt': 'alpha\n' });
    branchFrom(fixture.root, 'moved', () => {
      git(fixture.root, [ 'mv', 'secret/a.txt', 'public-a.txt' ]);
      git(fixture.root, [ 'commit', '-q', '-m', 'move out of secret' ]);
    });
    harness = await createHarness(fixture.root);
    await harness.services.hideFile.hide(harness.context, directoryTarget('secret'), { confirmUnstage: false });

    const outcome = await checkout(harness, 'moved');

    expect(outcome).toMatchObject({
      kind: 'completed',
      unmigratedRenames: [ { from: 'secret/a.txt', to: 'public-a.txt', reason: 'left-folder' } ],
    });
    expect(readText(fixture.root, 'public-a.txt')).toBe('alpha\n');
    expect(flagOf(fixture.root, 'public-a.txt')).toBe('H');
  });
});
