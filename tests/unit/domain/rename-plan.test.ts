import { describe, expect, it } from 'vitest';

import { type FilterEntry } from '../../../src/domain/filter-entry';
import { createDirectoryTarget, createFileTarget } from '../../../src/domain/filter-target';
import { planRenameMigrations, type RenameCandidate } from '../../../src/domain/rename-plan';
import { parseNameStatusRenames } from '../../../src/infrastructure/git/git-parsers';

const fileEntry = (id: string, path: string): FilterEntry => {
  const target = createFileTarget(path);
  if (!target.ok) {
    throw new Error(`invalid path ${path}`);
  }

  return {
    id,
    target: target.value,
    mechanism: 'skip-worktree',
    suspended: false,
    ownsRestriction: false,
    ownedPaths: [],
  };
};

const directoryEntry = (id: string, path: string): FilterEntry => {
  const target = createDirectoryTarget(path);
  if (!target.ok) {
    throw new Error(`invalid path ${path}`);
  }

  return {
    id,
    target: target.value,
    mechanism: 'exclude',
    suspended: false,
    ownsRestriction: false,
    ownedPaths: [],
  };
};

const rename = (source: string, target: string, score = 100): RenameCandidate => ({
  kind: 'rename',
  score,
  source,
  target,
});

const copy = (source: string, target: string, score = 100): RenameCandidate => ({
  kind: 'copy',
  score,
  source,
  target,
});

describe('planRenameMigrations', () => {
  it('migrates the intent of a managed file on an unambiguous exact rename', () => {
    const plan = planRenameMigrations([ fileEntry('e1', 'a.txt') ], [ rename('a.txt', 'b.txt') ]);

    expect(plan).toEqual({
      migrations: [ { entryId: 'e1', from: 'a.txt', to: 'b.txt' } ],
      unmigrated: [],
    });
  });

  it('accepts a rename at the migration threshold and refuses one below it', () => {
    const atThreshold = planRenameMigrations(
      [ fileEntry('e1', 'a.txt') ],
      [ rename('a.txt', 'b.txt', 90) ],
    );
    const below = planRenameMigrations(
      [ fileEntry('e1', 'a.txt') ],
      [ rename('a.txt', 'b.txt', 89) ],
    );

    expect(atThreshold.migrations).toHaveLength(1);
    expect(below.migrations).toEqual([]);
    expect(below.unmigrated).toEqual([ { from: 'a.txt', to: 'b.txt', reason: 'low-similarity' } ]);
  });

  it('refuses to migrate when the same source is also copied', () => {
    const plan = planRenameMigrations(
      [ fileEntry('e1', 'a.txt') ],
      [ rename('a.txt', 'b.txt'), copy('a.txt', 'c.txt') ],
    );

    expect(plan.migrations).toEqual([]);
    expect(plan.unmigrated).toEqual([ { from: 'a.txt', to: 'b.txt', reason: 'ambiguous' } ]);
  });

  it('refuses to migrate when one source is split into two renames', () => {
    const plan = planRenameMigrations(
      [ fileEntry('e1', 'a.txt') ],
      [ rename('a.txt', 'b.txt'), rename('a.txt', 'c.txt') ],
    );

    expect(plan.migrations).toEqual([]);
    expect(plan.unmigrated.map((item) => item.reason)).toEqual([ 'ambiguous', 'ambiguous' ]);
  });

  it('refuses to migrate when two sources converge on one target', () => {
    const plan = planRenameMigrations(
      [ fileEntry('e1', 'a.txt') ],
      [ rename('a.txt', 'z.txt'), rename('x.txt', 'z.txt') ],
    );

    expect(plan.migrations).toEqual([]);
    expect(plan.unmigrated[0]).toMatchObject({ from: 'a.txt', reason: 'ambiguous' });
  });

  it('refuses to migrate onto a destination that already has an entry', () => {
    const plan = planRenameMigrations(
      [ fileEntry('e1', 'a.txt'), fileEntry('e2', 'b.txt') ],
      [ rename('a.txt', 'b.txt') ],
    );

    expect(plan.migrations).toEqual([]);
    expect(plan.unmigrated).toEqual([ { from: 'a.txt', to: 'b.txt', reason: 'destination-managed' } ]);
  });

  it('ignores renames whose source is not a managed file', () => {
    const plan = planRenameMigrations([ fileEntry('e1', 'a.txt') ], [ rename('x.txt', 'y.txt') ]);

    expect(plan).toEqual({ migrations: [], unmigrated: [] });
  });

  it('does not migrate for a copy alone, because the original path keeps its intent', () => {
    const plan = planRenameMigrations([ fileEntry('e1', 'a.txt') ], [ copy('a.txt', 'b.txt') ]);

    expect(plan).toEqual({ migrations: [], unmigrated: [] });
  });
});

describe('parseNameStatusRenames', () => {
  it('reads renames and copies with their scores and ignores other statuses', () => {
    const output = [ 'R095', 'a.txt', 'b.txt', 'M', 'm.txt', 'C075', 'c.txt', 'd.txt', 'A', 'e.txt', '' ]
      .join('\0');

    expect(parseNameStatusRenames(output)).toEqual([
      { kind: 'rename', score: 95, source: 'a.txt', target: 'b.txt' },
      { kind: 'copy', score: 75, source: 'c.txt', target: 'd.txt' },
    ]);
  });
});

describe('planRenameMigrations for files leaving a managed folder', () => {
  it('reports a rename that moves a file out of a managed folder', () => {
    const plan = planRenameMigrations(
      [ directoryEntry('d1', 'secret') ],
      [ rename('secret/a.txt', 'public/a.txt') ],
    );

    expect(plan.migrations).toEqual([]);
    expect(plan.unmigrated).toEqual([ { from: 'secret/a.txt', to: 'public/a.txt', reason: 'left-folder' } ]);
  });

  it('does not report a rename that stays inside the managed folder', () => {
    const plan = planRenameMigrations(
      [ directoryEntry('d1', 'secret') ],
      [ rename('secret/a.txt', 'secret/b.txt') ],
    );

    expect(plan.migrations).toEqual([]);
    expect(plan.unmigrated).toEqual([]);
  });
});
