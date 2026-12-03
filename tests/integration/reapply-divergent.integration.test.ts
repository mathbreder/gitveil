import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createRepository, git, type TempRepository, writeRepoFile } from '../support/git-fixture';
import { createHarness, FixedEditor, type Harness } from '../support/harness';
import { fileTarget, flagOf } from '../support/repo-state';

const statusOf = async (harness: Harness): Promise<string> => {
  const snapshot = await harness.services.inspect.execute(harness.context);

  return snapshot.entries[0]?.status ?? 'none';
};

const dropFlagOutside = (root: string): void => {
  git(root, [ 'update-index', '--no-skip-worktree', '--', 'app.ts' ]);
};

describe('reapply divergent skip-worktree flags automatically', () => {
  let fixture: TempRepository;
  let harness: Harness;

  beforeEach(async () => {
    fixture = createRepository('reapply-divergent');
    writeRepoFile(fixture.root, 'app.ts', 'base\n');
    writeRepoFile(fixture.root, 'cfg.json', '{}\n');
    git(fixture.root, [ 'add', '--', 'app.ts', 'cfg.json' ]);
    git(fixture.root, [ 'commit', '-q', '-m', 'add files' ]);
    harness = await createHarness(fixture.root, new FixedEditor());
    await harness.services.hideFile.hide(harness.context, fileTarget('app.ts'), {
      confirmUnstage: false,
    });
  });

  afterEach(() => fixture.cleanup());

  it('reports divergence after the flag is dropped outside GitVeil, then reapplies it', async () => {
    dropFlagOutside(fixture.root);
    expect(await statusOf(harness)).toBe('divergent');

    const outcome = await harness.services.reapplyDivergent.execute(harness.context);

    expect(outcome).toEqual({ reapplied: [ 'app.ts' ], skipped: false });
    expect(flagOf(fixture.root, 'app.ts')).toBe('S');
    expect(await statusOf(harness)).toBe('active');
  });

  it('reapplies a missing assume-unchanged flag the same way', async () => {
    const added = await harness.services.addFilter.execute({
      context: harness.context,
      target: fileTarget('cfg.json'),
      mechanism: 'assume-unchanged',
    });
    expect(added.ok).toBe(true);
    git(fixture.root, [ 'update-index', '--no-assume-unchanged', '--', 'cfg.json' ]);

    const outcome = await harness.services.reapplyDivergent.execute(harness.context);

    expect(outcome.reapplied).toEqual([ 'cfg.json' ]);
    expect(git(fixture.root, [ 'ls-files', '-v', '--', 'cfg.json' ]).startsWith('h ')).toBe(true);
  });

  it('is idempotent: a second run changes nothing', async () => {
    dropFlagOutside(fixture.root);
    await harness.services.reapplyDivergent.execute(harness.context);

    const again = await harness.services.reapplyDivergent.execute(harness.context);

    expect(again).toEqual({ reapplied: [], skipped: false });
    expect(flagOf(fixture.root, 'app.ts')).toBe('S');
  });

  it('leaves a file with staged changes divergent and does not hide staged work', async () => {
    dropFlagOutside(fixture.root);
    writeRepoFile(fixture.root, 'app.ts', 'staged edit\n');
    git(fixture.root, [ 'add', '--', 'app.ts' ]);

    const outcome = await harness.services.reapplyDivergent.execute(harness.context);

    expect(outcome.reapplied).toEqual([]);
    expect(flagOf(fixture.root, 'app.ts')).toBe('H');
    expect(await statusOf(harness)).toBe('divergent');
    expect(git(fixture.root, [ 'show', ':app.ts' ])).toBe('staged edit\n');
  });

  it('does not reapply an entry the user suspended', async () => {
    dropFlagOutside(fixture.root);
    const first = (await harness.services.inspect.execute(harness.context)).entries[0];
    if (first === undefined) {
      throw new Error('expected the hidden entry to exist');
    }
    await harness.services.setEntrySuspended.execute(harness.context, first.entry.id, true);
    dropFlagOutside(fixture.root);

    const outcome = await harness.services.reapplyDivergent.execute(harness.context);

    expect(outcome.reapplied).toEqual([]);
    expect(flagOf(fixture.root, 'app.ts')).toBe('H');
  });

  it('does nothing while the repository filters are disabled', async () => {
    dropFlagOutside(fixture.root);
    await harness.services.setRepositoryFilters.execute(harness.context, false);

    const outcome = await harness.services.reapplyDivergent.execute(harness.context);

    expect(outcome.reapplied).toEqual([]);
    expect(flagOf(fixture.root, 'app.ts')).toBe('H');
  });

  it('does not touch the index while a transaction is pending recovery', async () => {
    dropFlagOutside(fixture.root);
    await harness.services.journal.write(harness.context, {
      id: 'tx-pending',
      operation: { kind: 'pull' },
      stage: 'flags-restored',
      startedAt: '2026-01-01T00:00:00.000Z',
      releasedFlags: [],
      backupPaths: [],
      conflictedPaths: [],
    });

    const outcome = await harness.services.reapplyDivergent.execute(harness.context);

    expect(outcome).toEqual({ reapplied: [], skipped: true });
    expect(flagOf(fixture.root, 'app.ts')).toBe('H');
    expect(existsSync(join(fixture.root, '.git', 'gitveil-transaction.json'))).toBe(true);
  });

  it('keeps a healthy hidden file untouched', async () => {
    const outcome = await harness.services.reapplyDivergent.execute(harness.context);

    expect(outcome).toEqual({ reapplied: [], skipped: false });
    expect(flagOf(fixture.root, 'app.ts')).toBe('S');
    expect(await statusOf(harness)).toBe('active');
  });
});
