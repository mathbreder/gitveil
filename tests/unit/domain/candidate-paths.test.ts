import { describe, expect, it } from 'vitest';

import { candidatePaths, withAncestorDirectories } from '../../../src/domain/candidate-paths';

describe('menu candidate paths', () => {
  it('drops tracked files whose skip-worktree or assume-unchanged flag is set', () => {
    const flags = new Map([
      [ 'owned.ts', { tracked: true, skipWorktree: true, assumeUnchanged: false } ],
      [ 'assumed.ts', { tracked: true, skipWorktree: false, assumeUnchanged: true } ],
      [ 'plain.ts', { tracked: true, skipWorktree: false, assumeUnchanged: false } ],
    ]);

    expect(candidatePaths([ 'owned.ts', 'assumed.ts', 'plain.ts', 'new.ts' ], flags)).toEqual([
      'plain.ts',
      'new.ts',
    ]);
  });

  it('adds every ancestor directory of a candidate file, once', () => {
    expect(withAncestorDirectories([ 'src/app/a.ts', 'src/b.ts' ])).toEqual([
      'src',
      'src/app',
      'src/app/a.ts',
      'src/b.ts',
    ]);
  });
});
