import type * as FsPromises from 'node:fs/promises';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { writeJsonAtomic } from '../../../src/infrastructure/storage/json-files';

const renameMock = vi.hoisted(() => vi.fn());

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();

  return { ...actual, rename: renameMock.mockImplementation(actual.rename) };
});

const lockedError = (): NodeJS.ErrnoException =>
  Object.assign(new Error('locked'), { code: 'EPERM' });

describe('writeJsonAtomic on transient rename errors', () => {
  let dir: string;

  beforeEach(async () => {
    const actualFs = await vi.importActual<typeof FsPromises>('node:fs/promises');
    dir = await mkdtemp(join(tmpdir(), 'gitveil-json-'));
    renameMock.mockReset();
    renameMock.mockImplementation(actualFs.rename);
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('retries a rename that fails transiently and writes the file', async () => {
    renameMock.mockRejectedValueOnce(lockedError()).mockRejectedValueOnce(lockedError());

    await writeJsonAtomic(join(dir, 'state.json'), { ok: true });

    expect(JSON.parse(await readFile(join(dir, 'state.json'), 'utf8'))).toEqual({ ok: true });
    expect(renameMock).toHaveBeenCalledTimes(3);
  });

  it('throws the original error when the rename keeps failing', async () => {
    renameMock.mockRejectedValue(lockedError());

    await expect(writeJsonAtomic(join(dir, 'state.json'), { ok: true })).rejects.toThrow('locked');
    expect(renameMock).toHaveBeenCalledTimes(5);
  });
});
