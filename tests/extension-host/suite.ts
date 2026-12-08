import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import * as vscode from 'vscode';

type FixtureManifest = {
  readonly repoAlpha: string;
  readonly repoBeta: string;
  readonly dupServiceA: string;
  readonly dupServiceB: string;
  readonly parentRepo: string;
  readonly nestedRepo: string;
  readonly siblingOne: string;
  readonly siblingTwo: string;
  readonly worktreeMain: string;
  readonly worktreeLinked: string;
  readonly subHost: string;
  readonly submoduleRepo: string;
  readonly faultyRepo: string;
  readonly outsideRepo: string;
  readonly extraRepo: string;
};

type RepositoryNodeLike = {
  readonly kind: 'repository';
  readonly context: { readonly root: string };
  readonly displayLabel?: string;
};

type MessageNodeLike = {
  readonly kind: 'message';
  readonly text: string;
  readonly tone: string;
};

type GitVeilApi = {
  readonly getRepositories: () => readonly RepositoryNodeLike[];
  readonly getTreeSnapshot: () => ReadonlyArray<MessageNodeLike | RepositoryNodeLike>;
  readonly refresh: () => Promise<void>;
  readonly waitForIdle: () => Promise<void>;
};

const SUITE_TIMEOUT_MS = 300_000;

const normalize = (path: string): string => path.replace(/\\/g, '/').replace(/\/+$/, '');

const samePath = (left: string, right: string): boolean =>
  process.platform === 'win32'
    ? normalize(left).toLowerCase() === normalize(right).toLowerCase()
    : normalize(left) === normalize(right);

const loadFixture = (): FixtureManifest => {
  const path = process.env['GITVEIL_E2E_FIXTURE'];
  assert.ok(path !== undefined && path.length > 0, 'GITVEIL_E2E_FIXTURE must be set');

  return JSON.parse(readFileSync(path, 'utf8')) as FixtureManifest;
};

const gitLsFlag = (repoRoot: string, relativePath: string): string => {
  const out = execFileSync('git', [ 'ls-files', '-v', '--', relativePath ], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }).trim();
  assert.ok(out.length > 0, `Expected tracked file ${relativePath} in ${repoRoot}`);

  return out[0] ?? '';
};

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const waitFor = async (
  predicate: () => boolean,
  timeoutMs: number,
  message: string,
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await delay(100);
  }
  assert.fail(message);
};

const hasRepo = (api: GitVeilApi, root: string): boolean =>
  api.getRepositories().some((node) => samePath(node.context.root, root));

const verifyDiscoveryAndFaultIsolation = async (
  api: GitVeilApi,
  fixture: FixtureManifest,
): Promise<void> => {
  const expectedHealthy = [
    fixture.repoAlpha,
    fixture.repoBeta,
    fixture.dupServiceA,
    fixture.dupServiceB,
    fixture.parentRepo,
    fixture.nestedRepo,
    fixture.siblingOne,
    fixture.siblingTwo,
    fixture.worktreeMain,
    fixture.worktreeLinked,
    fixture.subHost,
    fixture.submoduleRepo,
  ];

  await waitFor(
    () => expectedHealthy.every((root) => hasRepo(api, root)),
    15_000,
    `Missing expected repositories in initial discovery: ${JSON.stringify(
      api.getRepositories().map((r) => r.context.root),
    )}`,
  );

  const dupA = api.getRepositories().find((r) => samePath(r.context.root, fixture.dupServiceA));
  const dupB = api.getRepositories().find((r) => samePath(r.context.root, fixture.dupServiceB));
  assert.equal(dupA?.displayLabel, 'dup-a/service');
  assert.equal(dupB?.displayLabel, 'dup-b/service');

  const errors = api
    .getTreeSnapshot()
    .filter((node): node is MessageNodeLike => node.kind === 'message' && node.tone === 'error');
  assert.ok(
    errors.some((msg) => samePath(msg.text, fixture.faultyRepo) || msg.text.includes('faulty-repo')),
    'Expected error message node for faulty-repo',
  );
  assert.equal(hasRepo(api, fixture.outsideRepo), false);
};

const verifySamePathIsolation = async (
  api: GitVeilApi,
  fixture: FixtureManifest,
  setPhase: (phase: string) => void,
): Promise<void> => {
  const alphaConfig = vscode.Uri.file(join(fixture.repoAlpha, 'config.json'));
  const betaConfig = vscode.Uri.file(join(fixture.repoBeta, 'config.json'));

  setPhase('same-path:hide-alpha');
  await vscode.commands.executeCommand('gitveil.hideFile', alphaConfig);
  setPhase('same-path:hide-alpha-idle');
  await api.waitForIdle();
  assert.equal(gitLsFlag(fixture.repoAlpha, 'config.json'), 'S');
  assert.equal(gitLsFlag(fixture.repoBeta, 'config.json'), 'H');

  setPhase('same-path:hide-beta');
  await vscode.commands.executeCommand('gitveil.hideFile', betaConfig);
  setPhase('same-path:hide-beta-idle');
  await api.waitForIdle();
  assert.equal(gitLsFlag(fixture.repoBeta, 'config.json'), 'S');

  setPhase('same-path:reveal-alpha');
  await vscode.commands.executeCommand('gitveil.revealFile', alphaConfig);
  setPhase('same-path:reveal-alpha-idle');
  await api.waitForIdle();
  assert.equal(gitLsFlag(fixture.repoAlpha, 'config.json'), 'H');
  assert.equal(gitLsFlag(fixture.repoBeta, 'config.json'), 'S');
};

const verifyNestedWorktreeSubmoduleAndMixedSelection = async (
  api: GitVeilApi,
  fixture: FixtureManifest,
): Promise<void> => {
  await vscode.commands.executeCommand(
    'gitveil.hideFile',
    vscode.Uri.file(join(fixture.nestedRepo, 'shared.txt')),
  );
  await api.waitForIdle();
  assert.equal(gitLsFlag(fixture.nestedRepo, 'shared.txt'), 'S');
  assert.equal(gitLsFlag(fixture.parentRepo, 'shared.txt'), 'H');

  await vscode.commands.executeCommand(
    'gitveil.hideFile',
    vscode.Uri.file(join(fixture.worktreeLinked, 'wt.txt')),
  );
  await api.waitForIdle();
  assert.equal(gitLsFlag(fixture.worktreeLinked, 'wt.txt'), 'S');
  assert.equal(gitLsFlag(fixture.worktreeMain, 'wt.txt'), 'H');

  await vscode.commands.executeCommand(
    'gitveil.hideFile',
    vscode.Uri.file(join(fixture.submoduleRepo, 'mod.txt')),
  );
  await api.waitForIdle();
  assert.equal(gitLsFlag(fixture.submoduleRepo, 'mod.txt'), 'S');
  assert.equal(gitLsFlag(fixture.subHost, 'host.txt'), 'H');

  const mixedSelection = [
    vscode.Uri.file(join(fixture.repoAlpha, 'local.env')),
    vscode.Uri.file(join(fixture.repoBeta, 'local.env')),
    vscode.Uri.file(join(fixture.outsideRepo, 'outside.txt')),
  ];
  await vscode.commands.executeCommand('gitveil.hideFile', mixedSelection[0], mixedSelection);
  await api.waitForIdle();

  assert.ok(
    readFileSync(join(fixture.repoAlpha, '.git', 'info', 'exclude'), 'utf8').includes('/local.env'),
  );
  assert.ok(
    readFileSync(join(fixture.repoBeta, '.git', 'info', 'exclude'), 'utf8').includes('/local.env'),
  );
  assert.equal(existsSync(join(fixture.outsideRepo, '.git', 'gitveil', 'registry.json')), false);
};

const verifyDynamicLifecycleAndConcurrency = async (
  api: GitVeilApi,
  fixture: FixtureManifest,
  setPhase: (phase: string) => void,
): Promise<void> => {
  setPhase('dynamic-add');
  const folderCount = vscode.workspace.workspaceFolders?.length ?? 0;
  assert.ok(folderCount > 0, 'Workspace folders must be loaded before dynamic update');

  const added = vscode.workspace.updateWorkspaceFolders(folderCount, 0, {
    uri: vscode.Uri.file(fixture.extraRepo),
  });
  assert.equal(added, true, 'Appending extra-repo workspace folder should succeed');

  await waitFor(
    () => hasRepo(api, fixture.extraRepo),
    30_000,
    'extra-repo should be discovered reactively after workspace folder addition',
  );

  await vscode.commands.executeCommand(
    'gitveil.hideFile',
    vscode.Uri.file(join(fixture.extraRepo, 'extra.txt')),
  );
  await api.waitForIdle();
  assert.equal(gitLsFlag(fixture.extraRepo, 'extra.txt'), 'S');

  setPhase('dynamic-remove');
  const removeIndex = (vscode.workspace.workspaceFolders ?? []).findIndex((folder) =>
    samePath(folder.uri.fsPath, fixture.extraRepo));
  assert.ok(removeIndex > 0, 'extra-repo should be removable at a non-zero workspace index');
  const removed = vscode.workspace.updateWorkspaceFolders(removeIndex, 1);
  assert.equal(removed, true, 'Removing extra-repo workspace folder should succeed');

  await waitFor(
    () => !hasRepo(api, fixture.extraRepo),
    30_000,
    'extra-repo should disappear after workspace folder removal',
  );

  await vscode.commands.executeCommand(
    'gitveil.hideFile',
    vscode.Uri.file(join(fixture.extraRepo, 'after-remove.txt')),
  );
  await api.waitForIdle();
  assert.equal(gitLsFlag(fixture.extraRepo, 'after-remove.txt'), 'H');

  setPhase('concurrent-refresh');
  await Promise.all([
    vscode.commands.executeCommand('gitveil.refresh'),
    vscode.commands.executeCommand('gitveil.refresh'),
    vscode.commands.executeCommand('gitveil.refresh'),
    vscode.commands.executeCommand('gitveil.refresh'),
    vscode.commands.executeCommand('gitveil.refresh'),
  ]);
  await api.waitForIdle();
  assert.equal(hasRepo(api, fixture.repoAlpha), true);
  assert.equal(hasRepo(api, fixture.repoBeta), true);
};

const runSuite = async (setPhase: (phase: string) => void): Promise<void> => {
  const fixture = loadFixture();
  setPhase('activation');
  const gitveil = vscode.extensions.getExtension<GitVeilApi>('brederdev.gitveil');
  assert.ok(gitveil !== undefined, 'GitVeil extension should be installed in extension host');
  const api = await gitveil.activate();
  assert.equal(gitveil.isActive, true, 'GitVeil should be active');

  const gitExt = vscode.extensions.getExtension('vscode.git');
  assert.ok(gitExt !== undefined, 'Built-in vscode.git extension should be available');
  await gitExt.activate();

  setPhase('initial-refresh');
  await api.refresh();
  await api.waitForIdle();

  setPhase('discovery-and-fault-isolation');
  await verifyDiscoveryAndFaultIsolation(api, fixture);

  setPhase('same-path-isolation');
  await verifySamePathIsolation(api, fixture, setPhase);

  setPhase('nested-worktree-submodule-mixed');
  await verifyNestedWorktreeSubmoduleAndMixedSelection(api, fixture);

  await verifyDynamicLifecycleAndConcurrency(api, fixture, setPhase);
  setPhase('complete');
};

export const run = async (): Promise<void> => {
  let currentPhase = 'starting';
  const setPhase = (phase: string): void => {
    currentPhase = phase;
    process.stdout.write(`[e2e] phase=${phase}\n`);
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Extension host suite timed out after ${SUITE_TIMEOUT_MS}ms (last phase: ${currentPhase})`));
    }, SUITE_TIMEOUT_MS);
  });

  try {
    await Promise.race([ runSuite(setPhase), timeout ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
};
