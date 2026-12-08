import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import { runTests } from '@vscode/test-electron';

import { createMultiRepoFixture } from './fixtures';

const WINDOWS_DEFAULT_VSCODE = 'C:\\Program Files\\Microsoft VS Code\\Code.exe';
const WATCHDOG_TIMEOUT_MS = 360_000;

const resolveVscodeExecutable = (): string | undefined => {
  const fromEnv = process.env['VSCODE_EXECUTABLE_PATH'];
  if (fromEnv !== undefined && fromEnv.trim().length > 0) {
    return fromEnv.trim();
  }
  if (
    process.platform === 'win32'
    && process.env['GITVEIL_DOWNLOAD_VSCODE'] !== '1'
    && existsSync(WINDOWS_DEFAULT_VSCODE)
  ) {
    return WINDOWS_DEFAULT_VSCODE;
  }

  return undefined;
};

const main = async (): Promise<void> => {
  const extensionDevelopmentPath = resolve(__dirname, '..', '..', '..');
  const extensionTestsPath = resolve(__dirname, 'suite.js');
  const fixture = createMultiRepoFixture();
  const vscodeExecutablePath = resolveVscodeExecutable();

  let timer: ReturnType<typeof setTimeout> | undefined;
  const watchdog = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Extension host runner timed out after ${WATCHDOG_TIMEOUT_MS}ms`));
    }, WATCHDOG_TIMEOUT_MS);
  });

  try {
    await Promise.race([
      runTests({
        ...(vscodeExecutablePath === undefined ? {} : { vscodeExecutablePath }),
        extensionDevelopmentPath,
        extensionTestsPath,
        extensionTestsEnv: {
          GITVEIL_E2E_FIXTURE: fixture.fixtureFile,
          GIT_TERMINAL_PROMPT: '0',
        },
        launchArgs: [
          fixture.workspaceFile,
          '--user-data-dir',
          fixture.userDataDir,
          '--extensions-dir',
          fixture.extensionsDir,
          '--disable-workspace-trust',
          '--disable-updates',
          '--skip-welcome',
          '--skip-release-notes',
          '--disable-telemetry',
          '--new-window',
        ],
      }),
      watchdog,
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    fixture.cleanup();
  }
};

main().catch((error: unknown) => {
  console.error('Extension host test run failed:', error);
  process.exit(1);
});
