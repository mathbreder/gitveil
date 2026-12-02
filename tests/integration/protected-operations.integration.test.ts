import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { type ProtectedOutcome } from '../../src/application/usecases/protected-operation';
import { createFileTarget, type FilterTarget } from '../../src/domain/filter-target';
import { type ProtectedOperation } from '../../src/domain/protection';
import { parseRelativePath, type RelativePath } from '../../src/domain/relative-path';
import { type Transaction } from '../../src/domain/transaction';
import { createRepository, git, type TempRepository, writeRepoFile } from '../support/git-fixture';
import {
  createHarness,
  createRemoteFixture,
  FixedEditor,
  flagLines,
  type Harness,
  readRepoFile,
  type RemoteFixture,
  ScriptedDecisions,
  statusLines,
} from '../support/harness';

const file = (path: string): FilterTarget => {
  const target = createFileTarget(path);
  if (!target.ok) {
    throw new Error(`invalid fixture path ${path}`);
  }

  return target.value;
};

const pull: ProtectedOperation = { kind: 'pull' };

const configPath = (): RelativePath => {
  const parsed = parseRelativePath('config/local.json');
  if (!parsed.ok) {
    throw new Error('fixture path must be valid');
  }

  return parsed.value;
};

const stashList = (root: string): string[] =>
  git(root, [ 'stash', 'list' ]).split('\n').filter((line) => line.length > 0);

const journalExists = (root: string): boolean => existsSync(join(root, '.git', 'gitveil-transaction.json'));

const registerSkip = async (harness: Harness, path: string) => {
  const outcome = await harness.services.addFilter.execute({
    context: harness.context,
    target: file(path),
    mechanism: 'skip-worktree',
  });
  if (!outcome.ok) {
    throw new Error(`register failed: ${outcome.error.detail}`);
  }
};

type Scenario = {
  readonly fixture: TempRepository;
  readonly remote: RemoteFixture;
};

const createScenario = (label: string): Scenario => {
  const fixture = createRepository(label);
  writeRepoFile(fixture.root, 'config/local.json', '{"v":1}\n');
  writeRepoFile(fixture.root, 'notes.txt', 'base notes\n');
  git(fixture.root, [ 'add', '--', 'config/local.json', 'notes.txt' ]);
  git(fixture.root, [ 'commit', '-q', '-m', 'base files' ]);
  git(fixture.root, [ 'config', 'pull.rebase', 'false' ]);
  const remote = createRemoteFixture(fixture.root);

  return { fixture, remote };
};

describe('protected operations', () => {
  let scenario: Scenario;

  beforeEach(() => {
    scenario = createScenario('protected');
  });

  afterEach(() => scenario.fixture.cleanup());

  it('pulls without creating a stash when there is nothing local to protect', async () => {
    const harness = await createHarness(scenario.fixture.root);
    scenario.remote.publish('other.txt', 'remote\n', 'remote change');

    const outcome: ProtectedOutcome = await harness.services.protectedOperation.execute(
      harness.context,
      pull,
    );

    expect(outcome).toMatchObject({ kind: 'completed', stashRestored: false });
    expect(readRepoFile(scenario.fixture.root, 'other.txt')).toBe('remote\n');
    expect(stashList(scenario.fixture.root)).toEqual([]);
    expect(harness.decisions.strategyRequests).toHaveLength(0);
  });

  it('stashes only the protected hidden change, pulls, and restores the change and its flag', async () => {
    const harness = await createHarness(scenario.fixture.root, new ScriptedDecisions([ 'stash' ]));
    writeRepoFile(scenario.fixture.root, 'config/local.json', '{"v":2}\n');
    await registerSkip(harness, 'config/local.json');
    scenario.remote.publish('other.txt', 'remote\n', 'remote change');

    const outcome = await harness.services.protectedOperation.execute(harness.context, pull);

    expect(outcome).toMatchObject({ kind: 'completed', stashRestored: true });
    expect(readRepoFile(scenario.fixture.root, 'config/local.json')).toBe('{"v":2}\n');
    expect(flagLines(scenario.fixture.root)).toContain('S config/local.json');
    expect(readRepoFile(scenario.fixture.root, 'other.txt')).toBe('remote\n');
    expect(stashList(scenario.fixture.root)).toEqual([]);
    expect(journalExists(scenario.fixture.root)).toBe(false);
    const risks = harness.decisions.strategyRequests[0]?.risks ?? [];
    expect(risks.find((risk) => risk.path === 'config/local.json')?.reasons).toContain('hidden-modification');
  });

  it('keeps staged and unstaged changes of a registered file across a checkout', async () => {
    const harness = await createHarness(scenario.fixture.root, new ScriptedDecisions([ 'stash' ]));
    git(scenario.fixture.root, [ 'branch', 'feature' ]);
    writeRepoFile(scenario.fixture.root, 'notes.txt', 'staged notes\n');
    git(scenario.fixture.root, [ 'add', '--', 'notes.txt' ]);
    writeRepoFile(scenario.fixture.root, 'notes.txt', 'unstaged notes\n');
    await harness.services.addFilter.execute({
      context: harness.context,
      target: file('notes.txt'),
      mechanism: 'exclude',
    });

    const outcome = await harness.services.protectedOperation.execute(harness.context, {
      kind: 'checkout',
      ref: 'feature',
    });

    expect(outcome).toMatchObject({ kind: 'completed', stashRestored: true });
    expect(git(scenario.fixture.root, [ 'branch', '--show-current' ]).trim()).toBe('feature');
    expect(readRepoFile(scenario.fixture.root, 'notes.txt')).toBe('unstaged notes\n');
    expect(git(scenario.fixture.root, [ 'diff', '--cached', '--name-only' ]).trim()).toBe('notes.txt');
    expect(git(scenario.fixture.root, [ 'show', ':notes.txt' ])).toBe('staged notes\n');
  });

  it('restores everything when the Git operation itself fails', async () => {
    const harness = await createHarness(scenario.fixture.root, new ScriptedDecisions([ 'stash' ]));
    writeRepoFile(scenario.fixture.root, 'config/local.json', '{"v":3}\n');
    await registerSkip(harness, 'config/local.json');

    const outcome = await harness.services.protectedOperation.execute(harness.context, {
      kind: 'checkout',
      ref: 'branch-that-does-not-exist',
    });

    expect(outcome).toMatchObject({ kind: 'failed', reason: 'operation-failed' });
    expect(readRepoFile(scenario.fixture.root, 'config/local.json')).toBe('{"v":3}\n');
    expect(flagLines(scenario.fixture.root)).toContain('S config/local.json');
    expect(stashList(scenario.fixture.root)).toEqual([]);
    expect(journalExists(scenario.fixture.root)).toBe(false);
  });

  it('keeps the stash and reports conflicts when the change cannot be restored cleanly', async () => {
    const harness = await createHarness(scenario.fixture.root, new ScriptedDecisions([ 'stash' ]));
    writeRepoFile(scenario.fixture.root, 'notes.txt', 'local notes\n');
    await harness.services.addFilter.execute({
      context: harness.context,
      target: file('notes.txt'),
      mechanism: 'skip-worktree',
    });
    scenario.remote.publish('notes.txt', 'upstream notes\n', 'upstream change');

    const outcome = await harness.services.protectedOperation.execute(harness.context, pull);

    expect(outcome).toMatchObject({
      kind: 'failed',
      reason: 'stash-conflict',
      conflictedPaths: [ 'notes.txt' ],
    });
    expect(stashList(scenario.fixture.root).some((line) => line.includes('gitveil:'))).toBe(true);
    expect(journalExists(scenario.fixture.root)).toBe(true);

    const blocked = await harness.services.protectedOperation.execute(harness.context, pull);
    expect(blocked).toMatchObject({ kind: 'blocked', reason: 'transaction-pending' });

    const unresolved = await harness.services.recoverTransaction.execute(harness.context);
    expect(unresolved).toMatchObject({ kind: 'conflicts', conflictedPaths: [ 'notes.txt' ] });

    writeRepoFile(scenario.fixture.root, 'notes.txt', 'resolved notes\n');
    git(scenario.fixture.root, [ 'add', '--', 'notes.txt' ]);
    const recovered = await harness.services.recoverTransaction.execute(harness.context);
    expect(recovered.kind).toBe('recovered');
    expect(recovered.kind === 'recovered' ? recovered.stashMarker?.startsWith('gitveil:') : false).toBe(true);
    expect(flagLines(scenario.fixture.root)).toContain('S notes.txt');
    expect(journalExists(scenario.fixture.root)).toBe(false);
  });

  it('does nothing when the user cancels the decision', async () => {
    const harness = await createHarness(scenario.fixture.root, new ScriptedDecisions([ 'cancel' ]));
    writeRepoFile(scenario.fixture.root, 'config/local.json', '{"v":4}\n');
    await registerSkip(harness, 'config/local.json');
    scenario.remote.publish('other.txt', 'remote\n', 'remote change');

    const outcome = await harness.services.protectedOperation.execute(harness.context, pull);

    expect(outcome).toEqual({ kind: 'cancelled' });
    expect(readRepoFile(scenario.fixture.root, 'config/local.json')).toBe('{"v":4}\n');
    expect(flagLines(scenario.fixture.root)).toContain('S config/local.json');
    expect(existsSync(join(scenario.fixture.root, 'other.txt'))).toBe(false);
    expect(journalExists(scenario.fixture.root)).toBe(false);
  });

  it('runs without stash only after explicit confirmation, and never discards local work', async () => {
    const decisions = new ScriptedDecisions([ 'continue', 'continue' ], [ false, true ]);
    const harness = await createHarness(scenario.fixture.root, decisions);
    writeRepoFile(scenario.fixture.root, 'config/local.json', '{"v":5}\n');
    await registerSkip(harness, 'config/local.json');
    scenario.remote.publish('other.txt', 'remote\n', 'remote change');

    const refused = await harness.services.protectedOperation.execute(harness.context, pull);
    expect(refused).toEqual({ kind: 'cancelled' });

    const accepted = await harness.services.protectedOperation.execute(harness.context, pull);
    expect(accepted).toMatchObject({ kind: 'completed', stashRestored: false });
    expect(readRepoFile(scenario.fixture.root, 'config/local.json')).toBe('{"v":5}\n');
    expect(flagLines(scenario.fixture.root)).toContain('S config/local.json');
    expect(stashList(scenario.fixture.root)).toEqual([]);
  });

  it('refuses to start while a merge is in progress', async () => {
    const harness = await createHarness(scenario.fixture.root);
    writeFileSync(join(scenario.fixture.root, '.git', 'MERGE_HEAD'), 'deadbeef\n');

    const outcome = await harness.services.protectedOperation.execute(harness.context, pull);

    expect(outcome).toMatchObject({ kind: 'blocked', reason: 'operation-in-progress' });
  });

  it('backs up registered untracked files before the operation', async () => {
    const decisions = new ScriptedDecisions([ 'stash' ]);
    const harness = await createHarness(scenario.fixture.root, decisions);
    writeRepoFile(scenario.fixture.root, 'build.log', 'generated\n');
    await harness.services.addFilter.execute({
      context: harness.context,
      target: file('build.log'),
      mechanism: 'exclude',
    });
    scenario.remote.publish('other.txt', 'remote\n', 'remote change');

    const outcome = await harness.services.protectedOperation.execute(harness.context, pull);

    expect(outcome).toMatchObject({ kind: 'completed' });
    const backupsRoot = join(scenario.fixture.root, '.git', 'gitveil', 'backups');
    const [ backupId ] = readdirSync(backupsRoot);
    expect(backupId).toBeDefined();
    expect(readRepoFile(join(backupsRoot, backupId ?? ''), 'build.log')).toBe('generated\n');
    expect(readRepoFile(scenario.fixture.root, 'build.log')).toBe('generated\n');
  });

  it('asks for a decision when a registered file has unsaved editor changes', async () => {
    const decisions = new ScriptedDecisions([ 'cancel' ]);
    const harness = await createHarness(
      scenario.fixture.root,
      decisions,
      new FixedEditor([ 'notes.txt' ]),
    );
    await harness.services.addFilter.execute({
      context: harness.context,
      target: file('notes.txt'),
      mechanism: 'exclude',
    });

    const outcome = await harness.services.protectedOperation.execute(harness.context, pull);

    expect(outcome).toEqual({ kind: 'cancelled' });
    expect(decisions.strategyRequests[0]?.risks[0]?.reasons).toContain('unsaved-editor');
  });

  it('recovers an operation interrupted after the stash was created', async () => {
    const harness = await createHarness(scenario.fixture.root);
    writeRepoFile(scenario.fixture.root, 'config/local.json', '{"v":6}\n');
    await registerSkip(harness, 'config/local.json');
    git(scenario.fixture.root, [ 'update-index', '--no-skip-worktree', '--', 'config/local.json' ]);
    git(scenario.fixture.root, [ 'stash', 'push', '-m', 'gitveil:tx-interrupted', '--', 'config/local.json' ]);
    const stashCommit = git(scenario.fixture.root, [ 'rev-parse', 'stash@{0}' ]).trim();
    const journal: Transaction = {
      id: 'tx-interrupted',
      operation: pull,
      stage: 'stashed',
      startedAt: '2026-01-01T00:00:00.000Z',
      releasedFlags: [ { path: configPath(), mechanism: 'skip-worktree' } ],
      conflictedPaths: [],
      stashCommit,
    };
    await harness.services.journal.write(harness.context, journal);

    const outcome = await harness.services.recoverTransaction.execute(harness.context);

    expect(outcome).toMatchObject({ kind: 'recovered', stashMarker: undefined });
    expect(readRepoFile(scenario.fixture.root, 'config/local.json')).toBe('{"v":6}\n');
    expect(flagLines(scenario.fixture.root)).toContain('S config/local.json');
    expect(stashList(scenario.fixture.root)).toEqual([]);
    expect(journalExists(scenario.fixture.root)).toBe(false);
  });

  it('reports nothing to recover when there is no journal', async () => {
    const harness = await createHarness(scenario.fixture.root);
    expect(await harness.services.recoverTransaction.execute(harness.context)).toEqual({ kind: 'none' });
  });

  it('switches branches through the protected path with the same guarantees', async () => {
    const harness = await createHarness(scenario.fixture.root, new ScriptedDecisions([ 'stash' ]));
    git(scenario.fixture.root, [ 'branch', 'other-branch' ]);
    writeRepoFile(scenario.fixture.root, 'config/local.json', '{"v":7}\n');
    await registerSkip(harness, 'config/local.json');

    const outcome = await harness.services.protectedOperation.execute(harness.context, {
      kind: 'switch-branch',
      branch: 'other-branch',
    });

    expect(outcome).toMatchObject({ kind: 'completed', stashRestored: true });
    expect(git(scenario.fixture.root, [ 'branch', '--show-current' ]).trim()).toBe('other-branch');
    expect(readRepoFile(scenario.fixture.root, 'config/local.json')).toBe('{"v":7}\n');
    expect(statusLines(scenario.fixture.root)).toEqual([]);
  });
});

