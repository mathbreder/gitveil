import { copyFile, mkdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { type FileSystemPort } from '../../application/ports/storage';
import { type GitFailure, type RepositoryContext } from '../../application/types';
import { err, ok, type Result } from '../../domain/result';
import { pathExists, resolveInside } from '../fs-utils';

import { isNodeError } from './json-files';

export const backupDirectoryFor = (gitDir: string, transactionId: string): string =>
  join(gitDir, 'gitveil', 'backups', transactionId);

const failureFrom = (error: unknown): GitFailure => {
  if (isNodeError(error) && (error.code === 'EACCES' || error.code === 'EPERM')) {
    return { code: 'permission-denied', message: error.message };
  }

  return { code: 'git-failed', message: error instanceof Error ? error.message : String(error) };
};

export class WorkspaceFiles implements FileSystemPort {
  public async exists(context: RepositoryContext, relativePath: string): Promise<boolean> {
    return pathExists(resolveInside(context.root, relativePath));
  }

  public async backupFiles(
    context: RepositoryContext,
    transactionId: string,
    relativePaths: readonly string[],
  ): Promise<Result<number, GitFailure>> {
    const destinationRoot = backupDirectoryFor(context.gitDir, transactionId);
    let copied = 0;
    try {
      for (const relativePath of relativePaths) {
        const source = resolveInside(context.root, relativePath);
        if (!(await pathExists(source))) {
          continue;
        }
        const destination = resolveInside(destinationRoot, relativePath);
        await mkdir(dirname(destination), { recursive: true });
        await copyFile(source, destination);
        const sourceStat = await stat(source);
        const destinationStat = await stat(destination);
        if (sourceStat.size !== destinationStat.size) {
          return err({ code: 'git-failed', message: `backup size mismatch: ${relativePath}` });
        }
        copied += 1;
      }
    } catch (error) {
      return err(failureFrom(error));
    }

    return ok(copied);
  }
}
