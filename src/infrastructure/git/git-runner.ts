import { execFile, type ExecFileException } from 'node:child_process';

import { type GitFailureCode } from '../../application/types';

export type GitRunOptions = {
  readonly input?: string;
  readonly okExitCodes?: readonly number[];
};

export type GitRunResult = {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
};

export class GitCommandError extends Error {
  constructor(
    public readonly code: GitFailureCode,
    message: string,
    public readonly args: readonly string[],
  ) {
    super(message);
    this.name = 'GitCommandError';
  }
}

const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const COMMAND_TIMEOUT_MS = 180_000;

const PERMISSION_PATTERN = /permission denied|access is denied|operation not permitted/i;
const NOT_REPOSITORY_PATTERN = /not a git repository/i;

export const classifyGitFailure = (stderr: string): GitFailureCode => {
  if (PERMISSION_PATTERN.test(stderr)) {
    return 'permission-denied';
  }
  if (NOT_REPOSITORY_PATTERN.test(stderr)) {
    return 'not-a-repository';
  }

  return 'git-failed';
};

const exitCodeOf = (error: ExecFileException | null): number => {
  if (error === null) {
    return 0;
  }

  return typeof error.code === 'number' ? error.code : 1;
};

export class GitRunner {
  constructor(private readonly executable: string = 'git') {}

  public run(
    cwd: string,
    args: readonly string[],
    options: GitRunOptions = {},
  ): Promise<GitRunResult> {
    const okExitCodes = options.okExitCodes ?? [ 0 ];

    return new Promise<GitRunResult>((resolve, reject) => {
      const child = execFile(
        this.executable,
        [ ...args ],
        {
          cwd,
          encoding: 'utf8',
          maxBuffer: MAX_OUTPUT_BYTES,
          timeout: COMMAND_TIMEOUT_MS,
          windowsHide: true,
          env: {
            ...process.env,
            GIT_TERMINAL_PROMPT: '0',
            GCM_INTERACTIVE: 'never',
            GIT_EDITOR: 'true',
          },
        },
        (error, stdout, stderr) => {
          const exitCode = exitCodeOf(error);
          if (error !== null && !okExitCodes.includes(exitCode)) {
            reject(
              new GitCommandError(
                classifyGitFailure(stderr || error.message),
                stderr.trim() || error.message,
                args,
              ),
            );

            return;
          }
          resolve({ stdout, stderr, exitCode });
        },
      );
      if (options.input !== undefined) {
        child.stdin?.end(options.input);
      } else {
        child.stdin?.end();
      }
    });
  }
}
