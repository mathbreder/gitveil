import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { type UnsavedEditorPort } from '../../src/application/ports/interaction';
import { type RepositoryContext } from '../../src/application/types';
import {
  createServices,
  type GitVeilServices,
  type ServiceOverrides,
} from '../../src/composition/container';

import { git, writeRepoFile } from './git-fixture';

export class FixedEditor implements UnsavedEditorPort {
  constructor(private readonly dirty: readonly string[] = []) {}

  public listDirtyFiles(): readonly string[] {
    return this.dirty;
  }
}

export type Harness = {
  readonly services: GitVeilServices;
  readonly context: RepositoryContext;
};

export const createHarness = async (
  root: string,
  editor: UnsavedEditorPort = new FixedEditor(),
  overrides: ServiceOverrides = {},
): Promise<Harness> => {
  const services = createServices({ editor }, overrides);
  const resolved = await services.inspection.resolveRepository(root);
  if (!resolved.ok) {
    throw new Error(`not a repository: ${root}`);
  }

  return { services, context: resolved.value };
};

export const readRepoFile = (root: string, relativePath: string): string =>
  readFileSync(join(root, ...relativePath.split('/')), 'utf8');

export const excludeFileOf = (root: string): string => {
  const gitDir = join(root, '.git');

  return join(gitDir, 'info', 'exclude');
};

export const writeExcludeLine = (root: string, line: string): void => {
  const path = excludeFileOf(root);
  const current = existsSync(path) ? readFileSync(path, 'utf8') : '';
  writeRepoFile(root, '.git/info/exclude', `${current}${line}\n`);
};

export const statusLines = (root: string): string[] =>
  git(root, [ 'status', '--porcelain=v1', '--untracked-files=all' ])
    .split('\n')
    .filter((line) => line.length > 0);

export const flagLines = (root: string): string[] =>
  git(root, [ 'ls-files', '-v' ])
    .split('\n')
    .filter((line) => line.length > 0);

export type RemoteFixture = {
  readonly remote: string;
  readonly upstream: string;
  readonly publish: (relativePath: string, content: string, message: string) => void;
};

export const createRemoteFixture = (repoRoot: string): RemoteFixture => {
  const base = dirname(repoRoot);
  const remote = join(base, 'remote.git').replace(/\\/g, '/');
  const upstream = join(base, 'upstream').replace(/\\/g, '/');
  git(base, [ 'init', '-q', '--bare', '-b', 'main', remote ]);
  git(repoRoot, [ 'remote', 'add', 'origin', remote ]);
  git(repoRoot, [ 'push', '-q', '-u', 'origin', 'main' ]);
  git(base, [ 'clone', '-q', remote, upstream ]);
  git(upstream, [ 'config', 'user.name', 'Upstream' ]);
  git(upstream, [ 'config', 'user.email', 'upstream@gitveil.invalid' ]);

  return {
    remote,
    upstream,
    publish: (relativePath, content, message) => {
      writeRepoFile(upstream, relativePath, content);
      git(upstream, [ 'add', '--', relativePath ]);
      git(upstream, [ 'commit', '-q', '-m', message ]);
      git(upstream, [ 'push', '-q', 'origin', 'main' ]);
    },
  };
};
