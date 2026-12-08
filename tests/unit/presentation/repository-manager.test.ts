import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import * as vscode from 'vscode';

import { type GitInspectionPort, type RepositoryLocation } from '../../../src/application/ports/git';
import { err, ok } from '../../../src/domain/result';
import {
  type BuiltInGitApi,
  type BuiltInGitExtension,
  type BuiltInGitRepository,
} from '../../../src/presentation/shared/built-in-git';
import {
  discoverRepositories,
  parseGitmodulesPaths,
  scanSubmoduleRepositories,
} from '../../../src/presentation/shared/repository-discovery';
import { RepositoryManager } from '../../../src/presentation/shared/repository-manager';

const fakeRepo = (root: string): BuiltInGitRepository => ({
  rootUri: { fsPath: root },
  state: { onDidChange: () => ({ dispose: () => undefined }) },
  onDidCheckout: () => ({ dispose: () => undefined }),
});

const inspectionFor = (knownRoots: Set<string>): GitInspectionPort =>
  ({
    resolveRepository: (candidate: string) => {
      const normalized = candidate.replace(/\\/g, '/').replace(/\/+$/, '');
      const matched = [ ...knownRoots ]
        .sort((a, b) => b.length - a.length)
        .find((root) => normalized === root || normalized.startsWith(`${root}/`));
      if (matched === undefined) {
        return Promise.resolve(err({ code: 'not-a-repository', message: candidate }));
      }

      const location: RepositoryLocation = {
        root: matched,
        commonDir: `${matched}/.git`,
        gitDir: `${matched}/.git`,
      };

      return Promise.resolve(ok(location));
    },
  }) as unknown as GitInspectionPort;

describe('RepositoryManager reactive lifecycle', () => {
  it('discovers workspace folders, sibling child repos, nested repos and reacts to open/close/workspace/enablement events', async () => {
    const knownRoots = new Set<string>([
      '/ws/parent',
      '/ws/parent/nested',
      '/ws/siblings/one',
      '/ws/siblings/two',
      '/ws/late',
      '/ws/extra',
    ]);
    let workspaceFolders = [ '/ws/parent', '/ws/siblings' ];

    const workspaceEmitter = new vscode.EventEmitter<vscode.WorkspaceFoldersChangeEvent>();
    const enablementEmitter = new vscode.EventEmitter<boolean>();
    const openEmitter = new vscode.EventEmitter<BuiltInGitRepository>();
    const closeEmitter = new vscode.EventEmitter<BuiltInGitRepository>();
    const stateEmitter = new vscode.EventEmitter<string>();

    const nativeRepos: BuiltInGitRepository[] = [ fakeRepo('/ws/parent'), fakeRepo('/ws/parent/nested') ];
    let gitEnabled = false;

    const api: BuiltInGitApi = {
      state: 'uninitialized',
      get repositories() {
        return nativeRepos;
      },
      onDidOpenRepository: openEmitter.event,
      onDidCloseRepository: closeEmitter.event,
      onDidChangeState: stateEmitter.event,
    };

    const gitExtension: BuiltInGitExtension = {
      get enabled() {
        return gitEnabled;
      },
      onDidChangeEnablement: enablementEmitter.event,
      getAPI: () => api,
    };

    const manager = new RepositoryManager(inspectionFor(knownRoots), {
      getWorkspaceFolderPaths: () => workspaceFolders,
      onDidChangeWorkspaceFolders: workspaceEmitter.event,
      getGitExtension: () => Promise.resolve(gitExtension),
      scanChildRepositories: (folder) =>
        Promise.resolve(
          folder === '/ws/siblings' ? [ '/ws/siblings/one', '/ws/siblings/two' ] : [],
        ),
      caseInsensitive: false,
      log: () => undefined,
    });

    let changes = 0;
    const sub = manager.onDidChangeRepositories(() => {
      changes += 1;
    });

    await manager.start();

    // Even with vscode.git disabled, explicit workspace folders and sibling child repos are found.
    const initial = await manager.discover();
    expect(initial.map((r) => r.root)).toEqual([
      '/ws/parent',
      '/ws/siblings/one',
      '/ws/siblings/two',
    ]);
    expect(manager.nativeRepositories()).toBeUndefined();

    // Late Git activation discovers nested repository.
    gitEnabled = true;
    enablementEmitter.fire(true);
    expect(changes).toBe(1);
    const afterEnable = await manager.discover();
    expect(afterEnable.map((r) => r.root)).toEqual([
      '/ws/parent',
      '/ws/parent/nested',
      '/ws/siblings/one',
      '/ws/siblings/two',
    ]);
    expect(manager.nativeRepositories()?.length).toBe(2);

    // Late repository open event.
    nativeRepos.push(fakeRepo('/ws/late'));
    openEmitter.fire(fakeRepo('/ws/late'));
    expect(changes).toBe(2);
    expect((await manager.discover()).map((r) => r.root)).toContain('/ws/late');

    // Close repository removes it from native snapshot and discovery.
    nativeRepos.pop();
    closeEmitter.fire(fakeRepo('/ws/late'));
    expect(changes).toBe(3);
    expect((await manager.discover()).map((r) => r.root)).not.toContain('/ws/late');

    // Workspace folder add & remove.
    workspaceFolders = [ '/ws/parent', '/ws/siblings', '/ws/extra' ];
    workspaceEmitter.fire({ added: [], removed: [] });
    expect(changes).toBe(4);
    expect((await manager.discover()).map((r) => r.root)).toContain('/ws/extra');

    workspaceFolders = [ '/ws/parent' ];
    workspaceEmitter.fire({ added: [], removed: [] });
    expect(changes).toBe(5);
    expect((await manager.discover()).map((r) => r.root)).toEqual([
      '/ws/parent',
      '/ws/parent/nested',
    ]);

    // Git disabled clears native API repositories while retaining workspace folders.
    gitEnabled = false;
    enablementEmitter.fire(false);
    expect(changes).toBe(6);
    expect(manager.nativeRepositories()).toBeUndefined();
    expect((await manager.discover()).map((r) => r.root)).toEqual([ '/ws/parent' ]);

    // Dispose stops all event forwarding.
    sub.dispose();
    manager.dispose();
    workspaceEmitter.fire({ added: [], removed: [] });
    enablementEmitter.fire(true);
    openEmitter.fire(fakeRepo('/ws/late'));
    expect(changes).toBe(6);
  });

  it('preserves explicit workspace folders when vscode.git is unavailable or throws', async () => {
    const knownRoots = new Set<string>([ '/ws/alpha' ]);
    const workspaceEmitter = new vscode.EventEmitter<vscode.WorkspaceFoldersChangeEvent>();

    const manager = new RepositoryManager(inspectionFor(knownRoots), {
      getWorkspaceFolderPaths: () => [ '/ws/alpha' ],
      onDidChangeWorkspaceFolders: workspaceEmitter.event,
      getGitExtension: () => Promise.reject(new Error('git extension broken')),
      scanChildRepositories: () => Promise.resolve([]),
      caseInsensitive: false,
      log: () => undefined,
    });

    await manager.start();
    const discovered = await manager.discover();
    expect(discovered.map((r) => r.root)).toEqual([ '/ws/alpha' ]);
    manager.dispose();
  });

  it('deduplicates Windows case/separator variants while preserving Linux case-distinct roots', async () => {
    const inspection = {
      resolveRepository: (candidate: string) =>
        Promise.resolve(
          ok({
            root: candidate.replace(/\\/g, '/').replace(/\/+$/, ''),
            commonDir: `${candidate}/.git`,
            gitDir: `${candidate}/.git`,
          }),
        ),
    } as unknown as GitInspectionPort;

    const win = await discoverRepositories(inspection, [ 'C:\\Repo', 'c:/repo/' ], true);
    expect(win.map((r) => r.root)).toEqual([ 'C:/Repo' ]);

    const linux = await discoverRepositories(inspection, [ '/Repo', '/repo' ], false);
    expect(linux.map((r) => r.root)).toEqual([ '/repo', '/Repo' ]);
  });

  it('parses .gitmodules paths and discovers initialized submodules while rejecting escaping paths', async () => {
    const parsed = parseGitmodulesPaths([
      '# comment line',
      '; another comment',
      '[submodule "libs/submod"]',
      '  path = libs/submod',
      '  url = ../origin',
      '[submodule "vendor/quoted"]',
      '  path = "vendor/with spaces"',
      '  path = ../escape',
    ].join('\n'));
    expect(parsed).toEqual([ 'libs/submod', 'vendor/with spaces', '../escape' ]);

    const base = mkdtempSync(join(tmpdir(), 'gitveil-submod-scan-'));
    try {
      const host = join(base, 'host');
      const submod = join(host, 'libs', 'submod');
      const uninit = join(host, 'libs', 'uninit');
      const outside = join(base, 'escape');
      mkdirSync(submod, { recursive: true });
      mkdirSync(uninit, { recursive: true });
      mkdirSync(join(outside, '.git'), { recursive: true });
      writeFileSync(join(submod, '.git'), 'gitdir: ../../.git/modules/libs/submod\n', 'utf8');
      writeFileSync(
        join(host, '.gitmodules'),
        [
          '[submodule "libs/submod"]',
          '  path = libs/submod',
          '[submodule "libs/uninit"]',
          '  path = libs/uninit',
          '[submodule "escape"]',
          '  path = ../escape',
        ].join('\n'),
        'utf8',
      );

      const found = await scanSubmoduleRepositories(host);
      expect(found).toEqual([ submod ]);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
