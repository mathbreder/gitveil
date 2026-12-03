import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { type InspectedEntry } from '../../src/application/usecases/inspect-repository';
import { parseRelativePath, type RelativePath } from '../../src/domain/relative-path';
import { createRepository, git, gitOk, type TempRepository, writeRepoFile } from '../support/git-fixture';
import { createHarness, FixedEditor, type Harness } from '../support/harness';
import { directoryTarget, fileTarget, flagOf } from '../support/repo-state';

const rel = (path: string): RelativePath => {
  const parsed = parseRelativePath(path);
  if (!parsed.ok) {
    throw new Error(`invalid fixture path ${path}`);
  }

  return parsed.value;
};

const ignored = (root: string, path: string): boolean =>
  gitOk(root, [ 'check-ignore', '-q', '--', path ]);

describe('reveal a file inside a hidden folder splits the folder into children', () => {
  let fixture: TempRepository;
  let harness: Harness;

  const entries = async (): Promise<readonly InspectedEntry[]> =>
    (await harness.services.inspect.execute(harness.context)).entries;

  const folderEntryId = async (): Promise<string> => {
    const folder = (await entries()).find(
      (item) => item.entry.target.kind === 'directory' && item.entry.target.path === 'pasta',
    );
    if (folder === undefined) {
      throw new Error('expected the hidden folder entry');
    }

    return folder.entry.id;
  };

  const reveal = async (path: string) =>
    harness.services.revealWithinDirectory.execute({
      context: harness.context,
      entryId: await folderEntryId(),
      path,
    });

  beforeEach(async () => {
    fixture = createRepository('reveal-within-directory');
    writeRepoFile(fixture.root, 'base.ts', 'base\n');
    writeRepoFile(fixture.root, 'pasta/tracked.txt', 'base\n');
    git(fixture.root, [ 'add', '--', 'base.ts', 'pasta/tracked.txt' ]);
    git(fixture.root, [ 'commit', '-q', '-m', 'base' ]);
    writeRepoFile(fixture.root, 'pasta/a.txt', 'a\n');
    writeRepoFile(fixture.root, 'pasta/sub/x.txt', 'x\n');
    writeRepoFile(fixture.root, 'pasta/sub/y.txt', 'y\n');
    writeRepoFile(fixture.root, 'pasta/sub/deep/z.txt', 'z\n');
    harness = await createHarness(fixture.root, new FixedEditor());
    await harness.services.hideFile.hide(harness.context, directoryTarget('pasta'), {
      confirmUnstage: false,
    });
  });

  afterEach(() => fixture.cleanup());

  it('replaces the folder entry with its children, leaving only the revealed file visible', async () => {
    const outcome = await reveal('pasta/sub/x.txt');

    expect(outcome).toEqual({ ok: true, value: { created: 4 } });
    expect(ignored(fixture.root, 'pasta/sub/x.txt')).toBe(false);
    expect(ignored(fixture.root, 'pasta/a.txt')).toBe(true);
    expect(ignored(fixture.root, 'pasta/sub/y.txt')).toBe(true);
    expect(ignored(fixture.root, 'pasta/sub/deep/z.txt')).toBe(true);
    expect(flagOf(fixture.root, 'pasta/tracked.txt')).toBe('S');

    const current = await entries();
    expect(current.map((item) => item.entry.target.kind === 'directory' ? item.entry.target.path : undefined))
      .not.toContain('pasta');
    expect(current.map((item) => item.status)).not.toContain('divergent');
  });

  it('reveals a tracked file by releasing its skip-worktree and keeps its siblings hidden', async () => {
    const outcome = await reveal('pasta/tracked.txt');

    expect(outcome.ok).toBe(true);
    expect(flagOf(fixture.root, 'pasta/tracked.txt')).toBe('H');
    expect(ignored(fixture.root, 'pasta/a.txt')).toBe(true);
  });

  it('reveals a file in a deeper folder created by a previous reveal', async () => {
    await reveal('pasta/sub/x.txt');
    const deep = (await entries()).find(
      (item) => item.entry.target.kind === 'directory' && item.entry.target.path === 'pasta/sub/deep',
    );
    if (deep === undefined) {
      throw new Error('expected the deep folder entry');
    }

    const outcome = await harness.services.revealWithinDirectory.execute({
      context: harness.context,
      entryId: deep.entry.id,
      path: 'pasta/sub/deep/z.txt',
    });

    expect(outcome.ok).toBe(true);
    expect(ignored(fixture.root, 'pasta/sub/deep/z.txt')).toBe(false);
  });

  it('hides a revealed file again as an ordinary file entry', async () => {
    await reveal('pasta/sub/x.txt');

    const hidden = await harness.services.hideFile.hide(
      harness.context,
      fileTarget('pasta/sub/x.txt'),
      { confirmUnstage: false },
    );

    expect(hidden.kind).toBe('hidden');
    expect(ignored(fixture.root, 'pasta/sub/x.txt')).toBe(true);
  });

  it('refuses a path that the folder does not cover', async () => {
    const outcome = await harness.services.revealWithinDirectory.execute({
      context: harness.context,
      entryId: await folderEntryId(),
      path: rel('base.ts'),
    });

    expect(outcome).toMatchObject({ ok: false, error: { code: 'not-covered' } });
  });
});
