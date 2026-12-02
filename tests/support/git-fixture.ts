import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export type TempRepository = {
  readonly root: string;
  readonly cleanup: () => void;
};

export const git = (cwd: string, args: readonly string[], input?: string): string =>
  execFileSync('git', [ ...args ], {
    cwd,
    encoding: 'utf8',
    input,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_AUTHOR_NAME: 'GitVeil Tests',
      GIT_AUTHOR_EMAIL: 'tests@gitveil.invalid',
      GIT_COMMITTER_NAME: 'GitVeil Tests',
      GIT_COMMITTER_EMAIL: 'tests@gitveil.invalid',
    },
    stdio: [ 'pipe', 'pipe', 'pipe' ],
  });

export const gitOk = (cwd: string, args: readonly string[]): boolean => {
  try {
    git(cwd, args);

    return true;
  } catch {
    return false;
  }
};

export const writeRepoFile = (root: string, relativePath: string, content: string): void => {
  const target = join(root, ...relativePath.split('/'));
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, 'utf8');
};

export const createTempDirectory = (label: string): string => mkdtempSync(join(tmpdir(), `gitveil-${label}-`));

export const removeDirectory = (path: string): void => {
  rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
};

export const createRepository = (label: string): TempRepository => {
  const base = createTempDirectory(label);
  const root = join(base, 'repo');
  mkdirSync(root, { recursive: true });
  git(root, [ 'init', '-q', '-b', 'main' ]);
  git(root, [ 'config', 'user.name', 'GitVeil Tests' ]);
  git(root, [ 'config', 'user.email', 'tests@gitveil.invalid' ]);
  git(root, [ 'config', 'core.autocrlf', 'false' ]);
  writeRepoFile(root, 'README.md', '# fixture\n');
  git(root, [ 'add', '--', 'README.md' ]);
  git(root, [ 'commit', '-q', '-m', 'initial' ]);

  return { root: root.replace(/\\/g, '/'), cleanup: () => removeDirectory(base) };
};
