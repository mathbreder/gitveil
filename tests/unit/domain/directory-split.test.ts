import { describe, expect, it } from 'vitest';

import { chainBetween, splitDirectory } from '../../../src/domain/directory-split';

describe('split a hidden folder around a revealed file', () => {
  it('lists the folders between the hidden folder and the revealed file', () => {
    expect(chainBetween('pasta', 'pasta/sub/deep/x.txt')).toEqual([
      'pasta',
      'pasta/sub',
      'pasta/sub/deep',
    ]);
  });

  it('keeps every sibling at each level and skips the revealed file and its ancestors', () => {
    const listings = new Map([
      [
        'pasta', [
          { name: 'a.txt', isDirectory: false },
          { name: 'sub', isDirectory: true },
          { name: '.git', isDirectory: true },
        ],
      ],
      [
        'pasta/sub', [
          { name: 'x.txt', isDirectory: false },
          { name: 'y.txt', isDirectory: false },
          { name: 'deep', isDirectory: true },
        ],
      ],
      [ 'pasta/sub/deep', [] ],
    ]);

    expect(splitDirectory('pasta', 'pasta/sub/x.txt', listings)).toEqual([
      { path: 'pasta/a.txt', isDirectory: false },
      { path: 'pasta/sub/y.txt', isDirectory: false },
      { path: 'pasta/sub/deep', isDirectory: true },
    ]);
  });

  it('returns nothing for a file that sits alone in the folder', () => {
    const listings = new Map([ [ 'pasta', [ { name: 'only.txt', isDirectory: false } ] ] ]);

    expect(splitDirectory('pasta', 'pasta/only.txt', listings)).toEqual([]);
  });
});
