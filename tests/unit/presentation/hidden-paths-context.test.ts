import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';

import { type GitInspectionPort } from '../../../src/application/ports/git';
import { type IndexFlagSnapshot } from '../../../src/application/types';
import { createFileTarget } from '../../../src/domain/filter-target';
import {
  CANDIDATE_PATHS_CONTEXT,
  HIDDEN_PATHS_CONTEXT,
  publishMenuContext,
} from '../../../src/presentation/shared/hidden-paths-context';
import { type RepositoryNode } from '../../../src/presentation/tree/tree-model';

const makeNode = (root: string, hiddenRelative: string): RepositoryNode => {
  const target = createFileTarget(hiddenRelative);
  if (!target.ok) {
    throw new Error(hiddenRelative);
  }
  const context = { root, commonDir: `${root}/.git`, gitDir: `${root}/.git` };

  return {
    kind: 'repository',
    context,
    snapshot: {
      context,
      enabled: true,
      recovery: undefined,
      entries: [
        {
          entry: {
            id: '1',
            target: target.value,
            mechanism: 'skip-worktree',
            suspended: false,
            ownsRestriction: true,
            ownedPaths: [],
          },
          status: 'active',
          observed: { exists: true, tracked: true, applied: true },
          managedByExtension: true,
        },
      ],
      externalFlags: [],
      externalExcludeLines: [],
      switchBlockers: [],
    },
  };
};

describe('per-repository menu context isolation', () => {
  it('publishes healthy repositories even when another repository fails, and clears stale context keys', async () => {
    const contextState = new Map<string, unknown>([
      [ HIDDEN_PATHS_CONTEXT, [ join('/stale', 'old.txt') ] ],
      [ CANDIDATE_PATHS_CONTEXT, [ join('/stale', 'old-candidate.txt') ] ],
    ]);
    const executeSpy = vi
      .spyOn(vscode.commands, 'executeCommand')
      .mockImplementation((command: string, key?: unknown, value?: unknown) => {
        if (command === 'setContext' && typeof key === 'string') {
          contextState.set(key, value);
        }

        return Promise.resolve(undefined);
      });

    const repoA = '/ws/repo-a';
    const repoBad = '/ws/repo-bad';
    const repoB = '/ws/repo-b';

    const inspection = {
      readIndexFlags: (root: string): Promise<ReadonlyMap<string, IndexFlagSnapshot>> => {
        if (root === repoBad) {
          return Promise.reject(new Error('git ls-files failed'));
        }

        const flag: IndexFlagSnapshot = {
          tracked: true,
          skipWorktree: true,
          assumeUnchanged: false,
        };

        return Promise.resolve(new Map<string, IndexFlagSnapshot>([ [ 'config.json', flag ] ]));
      },
      listVisiblePaths: (root: string): Promise<readonly string[]> => {
        if (root === repoA) {
          return Promise.resolve([ 'src/visible.ts' ]);
        }
        if (root === repoB) {
          return Promise.resolve([ 'src/visible.ts' ]);
        }

        return Promise.resolve([]);
      },
    } as unknown as GitInspectionPort;

    const reported: Array<{ root: string; detail: string }> = [];
    const result = await publishMenuContext(
      inspection,
      [
        makeNode(repoA, 'config.json'),
        makeNode(repoBad, 'config.json'),
        makeNode(repoB, 'config.json'),
      ],
      {
        onError: (root, error) =>
          reported.push({ root, detail: error instanceof Error ? error.message : String(error) }),
      },
    );

    expect(result.failedRoots).toEqual([ repoBad ]);
    expect(reported).toEqual([ { root: repoBad, detail: 'git ls-files failed' } ]);
    expect(result.hiddenPaths).toEqual([ join(repoA, 'config.json'), join(repoB, 'config.json') ]);
    expect(result.candidatePaths).toEqual([
      join(repoA, 'src'),
      join(repoA, 'src/visible.ts'),
      join(repoB, 'src'),
      join(repoB, 'src/visible.ts'),
    ]);
    expect(contextState.get(HIDDEN_PATHS_CONTEXT)).toEqual(result.hiddenPaths);
    expect(contextState.get(CANDIDATE_PATHS_CONTEXT)).toEqual(result.candidatePaths);

    // Clearing when no healthy repos remain removes stale keys.
    const emptyResult = await publishMenuContext(inspection, []);
    expect(emptyResult.hiddenPaths).toEqual([]);
    expect(emptyResult.candidatePaths).toEqual([]);
    expect(contextState.get(HIDDEN_PATHS_CONTEXT)).toEqual([]);
    expect(contextState.get(CANDIDATE_PATHS_CONTEXT)).toEqual([]);

    executeSpy.mockRestore();
  });

  it('commits no partial paths from a repository when listVisiblePaths throws after readIndexFlags succeeds', async () => {
    const executeSpy = vi
      .spyOn(vscode.commands, 'executeCommand')
      .mockResolvedValue(undefined);

    const repoGood = '/ws/good';
    const repoMidFail = '/ws/mid-fail';

    const inspection = {
      readIndexFlags: (): Promise<ReadonlyMap<string, IndexFlagSnapshot>> =>
        Promise.resolve(new Map()),
      listVisiblePaths: (root: string): Promise<readonly string[]> => {
        if (root === repoMidFail) {
          return Promise.reject(new Error('listVisiblePaths crashed'));
        }

        return Promise.resolve([ 'app.ts' ]);
      },
    } as unknown as GitInspectionPort;

    const result = await publishMenuContext(inspection, [
      makeNode(repoMidFail, 'secret.json'),
      makeNode(repoGood, 'secret.json'),
    ]);

    expect(result.failedRoots).toEqual([ repoMidFail ]);
    expect(result.hiddenPaths).toEqual([ join(repoGood, 'secret.json') ]);
    expect(result.candidatePaths).toEqual([ join(repoGood, 'app.ts') ]);

    executeSpy.mockRestore();
  });
});
