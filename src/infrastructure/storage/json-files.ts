import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export class CorruptStateError extends Error {
  constructor(
    public readonly filePath: string,
    reason: string,
  ) {
    super(`GitVeil state file is invalid (${reason}): ${filePath}`);
    this.name = 'CorruptStateError';
  }
}

export const isNodeError = (error: unknown): error is NodeJS.ErrnoException =>
  error instanceof Error && 'code' in error;

export const readJsonIfExists = async (filePath: string): Promise<unknown> => {
  let content: string;
  try {
    content = await readFile(filePath, 'utf8');
  } catch (error) {
    if (isNodeError(error) && error.code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
  try {
    return JSON.parse(content) as unknown;
  } catch {
    throw new CorruptStateError(filePath, 'invalid JSON');
  }
};

const TRANSIENT_RENAME_ERRORS = new Set([ 'EPERM', 'EACCES', 'EBUSY' ]);
const RENAME_ATTEMPTS = 5;

const renameWithRetry = async (from: string, to: string): Promise<void> => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await rename(from, to);

      return;
    } catch (error) {
      const transient = isNodeError(error) && TRANSIENT_RENAME_ERRORS.has(error.code ?? '');
      if (!transient || attempt >= RENAME_ATTEMPTS) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 20 * attempt));
    }
  }
};

export const writeJsonAtomic = async (filePath: string, value: unknown): Promise<void> => {
  await mkdir(dirname(filePath), { recursive: true });
  const temporary = join(dirname(filePath), `.${randomUUID()}.tmp`);
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await renameWithRetry(temporary, filePath);
};

export const gitveilStateDirectory = (commonDir: string): string => join(commonDir, 'gitveil');
