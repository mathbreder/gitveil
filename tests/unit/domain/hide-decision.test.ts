import { describe, expect, it } from 'vitest';

import {
  decideDirectoryHide,
  decideHide,
  type FileHideFacts,
  isStagedStatus,
  isUnmergedStatus,
} from '../../../src/domain/hide-decision';

const clean: FileHideFacts = { tracked: false, ignored: false, conflicted: false, stagedPaths: [] };

describe('decideHide', () => {
  it('uses Exclude for an untracked file that is not ignored', () => {
    expect(decideHide(clean)).toEqual({ kind: 'apply', mechanism: 'exclude' });
  });

  it('uses Skip Worktree for a tracked file, modified or not', () => {
    expect(decideHide({ ...clean, tracked: true })).toEqual({
      kind: 'apply',
      mechanism: 'skip-worktree',
    });
  });

  it('asks before unstaging, listing every staged path', () => {
    expect(decideHide({ ...clean, tracked: true, stagedPaths: [ 'a.txt' ] })).toEqual({
      kind: 'confirm-unstage',
      paths: [ 'a.txt' ],
    });
  });

  it('asks to unstage a staged deletion even though the path is no longer in the index', () => {
    expect(decideHide({ ...clean, tracked: false, stagedPaths: [ 'gone.txt' ] })).toEqual({
      kind: 'confirm-unstage',
      paths: [ 'gone.txt' ],
    });
  });

  it('refuses an untracked file that git already ignores', () => {
    expect(decideHide({ ...clean, ignored: true })).toEqual({
      kind: 'refuse',
      reason: 'ignored',
      paths: [],
    });
  });

  it('refuses a file in a conflict before anything else', () => {
    expect(decideHide({ ...clean, tracked: true, conflicted: true, stagedPaths: [ 'x' ] })).toEqual({
      kind: 'refuse',
      reason: 'conflict',
      paths: [],
    });
  });
});

describe('decideDirectoryHide', () => {
  it('applies Exclude when nothing inside the folder is staged or conflicted', () => {
    expect(decideDirectoryHide({ conflictedPaths: [], stagedPaths: [] })).toEqual({
      kind: 'apply',
      mechanism: 'exclude',
    });
  });

  it('asks before unstaging anything staged inside the folder', () => {
    expect(decideDirectoryHide({ conflictedPaths: [], stagedPaths: [ 'd/a', 'd/b' ] })).toEqual({
      kind: 'confirm-unstage',
      paths: [ 'd/a', 'd/b' ],
    });
  });

  it('refuses the whole folder when any file inside it is in a conflict', () => {
    expect(decideDirectoryHide({ conflictedPaths: [ 'd/c' ], stagedPaths: [ 'd/a' ] })).toEqual({
      kind: 'refuse',
      reason: 'conflict',
      paths: [ 'd/c' ],
    });
  });
});

describe('status classification', () => {
  it('treats both-added and both-deleted pairs as conflicts, not staged changes', () => {
    expect(isUnmergedStatus({ index: 'A', worktree: 'A' })).toBe(true);
    expect(isUnmergedStatus({ index: 'D', worktree: 'D' })).toBe(true);
    expect(isUnmergedStatus({ index: 'U', worktree: ' ' })).toBe(true);
    expect(isStagedStatus({ index: 'A', worktree: 'A' })).toBe(false);
  });

  it('treats any index change as staged and ignores untracked or ignored entries', () => {
    expect(isStagedStatus({ index: 'M', worktree: 'M' })).toBe(true);
    expect(isStagedStatus({ index: 'D', worktree: ' ' })).toBe(true);
    expect(isStagedStatus({ index: 'R', worktree: ' ' })).toBe(true);
    expect(isStagedStatus({ index: '?', worktree: '?' })).toBe(false);
    expect(isStagedStatus({ index: '!', worktree: '!' })).toBe(false);
    expect(isStagedStatus({ index: ' ', worktree: 'M' })).toBe(false);
  });
});
