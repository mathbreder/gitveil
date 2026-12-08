import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export type MultiRepoFixture = {
  readonly baseDir: string;
  readonly workspaceFile: string;
  readonly fixtureFile: string;
  readonly userDataDir: string;
  readonly extensionsDir: string;
  readonly repoAlpha: string;
  readonly repoBeta: string;
  readonly dupServiceA: string;
  readonly dupServiceB: string;
  readonly parentRepo: string;
  readonly nestedRepo: string;
  readonly siblingsParent: string;
  readonly siblingOne: string;
  readonly siblingTwo: string;
  readonly worktreeMain: string;
  readonly worktreeLinked: string;
  readonly subHost: string;
  readonly submoduleRepo: string;
  readonly faultyRepo: string;
  readonly outsideRepo: string;
  readonly extraRepo: string;
  readonly cleanup: () => void;
};

const writeFile = (root: string, relativePath: string, content: string): void => {
  const fullPath = join(root, ...relativePath.split('/'));
  mkdirSync(dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, content, 'utf8');
};

const runGit = (cwd: string, args: readonly string[], globalConfigPath: string): string =>
  execFileSync('git', [ ...args ], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: globalConfigPath,
      GIT_AUTHOR_NAME: 'GitVeil E2E',
      GIT_AUTHOR_EMAIL: 'e2e@gitveil.invalid',
      GIT_COMMITTER_NAME: 'GitVeil E2E',
      GIT_COMMITTER_EMAIL: 'e2e@gitveil.invalid',
    },
    stdio: [ 'pipe', 'pipe', 'pipe' ],
  });

const initGitRepo = (
  root: string,
  files: ReadonlyArray<readonly [string, string]>,
  globalConfigPath: string,
): string => {
  mkdirSync(root, { recursive: true });
  runGit(root, [ 'init', '-q', '-b', 'main' ], globalConfigPath);
  runGit(root, [ 'config', 'user.name', 'GitVeil E2E' ], globalConfigPath);
  runGit(root, [ 'config', 'user.email', 'e2e@gitveil.invalid' ], globalConfigPath);
  runGit(root, [ 'config', 'core.autocrlf', 'false' ], globalConfigPath);
  for (const [ relPath, content ] of files) {
    writeFile(root, relPath, content);
    runGit(root, [ 'add', '--', relPath ], globalConfigPath);
  }
  runGit(root, [ 'commit', '-q', '-m', 'initial' ], globalConfigPath);

  return root;
};

export const createMultiRepoFixture = (): MultiRepoFixture => {
  const baseDir = mkdtempSync(join(tmpdir(), 'gitveil-e2e-'));
  const globalConfigPath = join(baseDir, 'empty.gitconfig');
  writeFileSync(globalConfigPath, '', 'utf8');

  const userDataDir = join(baseDir, 'vscode-user-data');
  const extensionsDir = join(baseDir, 'vscode-extensions');
  mkdirSync(userDataDir, { recursive: true });
  mkdirSync(extensionsDir, { recursive: true });

  const wsRoot = join(baseDir, 'workspace');
  const externalRoot = join(baseDir, 'external');
  mkdirSync(wsRoot, { recursive: true });
  mkdirSync(externalRoot, { recursive: true });

  const repoAlpha = initGitRepo(
    join(wsRoot, 'repo-alpha'),
    [
      [ 'README.md', '# alpha\n' ],
      [ 'config.json', '{"env":"alpha"}\n' ],
    ],
    globalConfigPath,
  );
  writeFile(repoAlpha, 'local.env', 'SECRET=alpha\n');

  const repoBeta = initGitRepo(
    join(wsRoot, 'repo-beta'),
    [
      [ 'README.md', '# beta\n' ],
      [ 'config.json', '{"env":"beta"}\n' ],
    ],
    globalConfigPath,
  );
  writeFile(repoBeta, 'local.env', 'SECRET=beta\n');

  const dupServiceA = initGitRepo(
    join(wsRoot, 'dup-a', 'service'),
    [ [ 'service.json', '{"team":"a"}\n' ] ],
    globalConfigPath,
  );
  const dupServiceB = initGitRepo(
    join(wsRoot, 'dup-b', 'service'),
    [ [ 'service.json', '{"team":"b"}\n' ] ],
    globalConfigPath,
  );

  const parentRepo = initGitRepo(
    join(wsRoot, 'parent-repo'),
    [ [ 'shared.txt', 'parent\n' ] ],
    globalConfigPath,
  );
  const nestedRepo = initGitRepo(
    join(parentRepo, 'nested-repo'),
    [ [ 'shared.txt', 'nested\n' ] ],
    globalConfigPath,
  );
  // Ignore nested-repo in parent-repo so Git status stays clean in parent.
  writeFile(parentRepo, '.gitignore', 'nested-repo/\n');
  runGit(parentRepo, [ 'add', '.gitignore' ], globalConfigPath);
  runGit(parentRepo, [ 'commit', '-q', '-m', 'ignore nested repo' ], globalConfigPath);

  const siblingsParent = join(wsRoot, 'siblings-parent');
  mkdirSync(siblingsParent, { recursive: true });
  const siblingOne = initGitRepo(
    join(siblingsParent, 'sibling-one'),
    [ [ 'app.txt', 'one\n' ] ],
    globalConfigPath,
  );
  const siblingTwo = initGitRepo(
    join(siblingsParent, 'sibling-two'),
    [ [ 'app.txt', 'two\n' ] ],
    globalConfigPath,
  );

  const worktreeMain = initGitRepo(
    join(wsRoot, 'worktree-main'),
    [ [ 'wt.txt', 'main\n' ] ],
    globalConfigPath,
  );
  const worktreeLinked = join(wsRoot, 'worktree-linked');
  runGit(
    worktreeMain,
    [ 'worktree', 'add', '-q', '-b', 'feature', worktreeLinked ],
    globalConfigPath,
  );

  const subOrigin = initGitRepo(
    join(externalRoot, 'submod-origin'),
    [ [ 'mod.txt', 'submodule\n' ] ],
    globalConfigPath,
  );
  const subHost = initGitRepo(
    join(wsRoot, 'sub-host'),
    [ [ 'host.txt', 'host\n' ] ],
    globalConfigPath,
  );
  runGit(
    subHost,
    [ '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', subOrigin, 'libs/submod' ],
    globalConfigPath,
  );
  runGit(subHost, [ 'commit', '-q', '-m', 'add submodule' ], globalConfigPath);
  const submoduleRepo = join(subHost, 'libs', 'submod');

  const faultyRepo = initGitRepo(
    join(wsRoot, 'faulty-repo'),
    [ [ 'ok.txt', 'faulty\n' ] ],
    globalConfigPath,
  );
  writeFile(faultyRepo, '.git/gitveil/registry.json', '{invalid json');

  const outsideRepo = initGitRepo(
    join(externalRoot, 'outside-repo'),
    [
      [ 'outside.txt', 'outside\n' ],
      [ 'config.json', '{"env":"outside"}\n' ],
    ],
    globalConfigPath,
  );

  const extraRepo = initGitRepo(
    join(externalRoot, 'extra-repo'),
    [
      [ 'extra.txt', 'extra\n' ],
      [ 'after-remove.txt', 'after-remove\n' ],
    ],
    globalConfigPath,
  );

  const workspaceFile = join(baseDir, 'multi-root.code-workspace');
  const workspaceSpec = {
    folders: [
      { path: repoAlpha },
      { path: repoBeta },
      { path: dupServiceA },
      { path: dupServiceB },
      { path: parentRepo },
      { path: siblingsParent },
      { path: worktreeMain },
      { path: worktreeLinked },
      { path: subHost },
      { path: faultyRepo },
    ],
    settings: {
      'git.openRepositoryInParentFolders': 'always',
      'git.autoRepositoryDetection': true,
      'gitveil.showNotifications': false,
    },
  };
  writeFileSync(workspaceFile, JSON.stringify(workspaceSpec, null, 2), 'utf8');

  const fixtureFile = join(baseDir, 'fixture.json');
  const fixture: MultiRepoFixture = {
    baseDir,
    workspaceFile,
    fixtureFile,
    userDataDir,
    extensionsDir,
    repoAlpha,
    repoBeta,
    dupServiceA,
    dupServiceB,
    parentRepo,
    nestedRepo,
    siblingsParent,
    siblingOne,
    siblingTwo,
    worktreeMain,
    worktreeLinked,
    subHost,
    submoduleRepo,
    faultyRepo,
    outsideRepo,
    extraRepo,
    cleanup: () => {
      rmSync(baseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    },
  };
  writeFileSync(fixtureFile, JSON.stringify(fixture, null, 2), 'utf8');

  return fixture;
};
