import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createDirectoryTarget, createFileTarget } from '../../src/domain/filter-target';

import { git } from './git-fixture';

export const fileTarget = (path: string) => {
  const target = createFileTarget(path);
  if (!target.ok || target.value.kind !== 'file') {
    throw new Error(`invalid fixture file ${path}`);
  }

  return target.value;
};

export const directoryTarget = (path: string) => {
  const target = createDirectoryTarget(path);
  if (!target.ok || target.value.kind !== 'directory') {
    throw new Error(`invalid fixture directory ${path}`);
  }

  return target.value;
};

export const flagOf = (root: string, path: string): string =>
  git(root, [ 'ls-files', '-v', '--', path ]).charAt(0);

export const isTracked = (root: string, path: string): boolean =>
  git(root, [ 'ls-files', '--', path ]).trim().length > 0;

export const stashCount = (root: string): number =>
  git(root, [ 'stash', 'list' ]).split('\n').filter((line) => line.length > 0).length;

export const porcelain = (root: string): string[] =>
  git(root, [ 'status', '--porcelain=v1', '--untracked-files=all' ])
    .split('\n')
    .filter((line) => line.length > 0);

export const excludeContains = (root: string, line: string): boolean =>
  readFileSync(join(root, '.git', 'info', 'exclude'), 'utf8')
    .split('\n')
    .includes(line);

export const readBytes = (root: string, path: string): Buffer =>
  readFileSync(join(root, path));

export const readText = (root: string, path: string): string =>
  readFileSync(join(root, path), 'utf8');
