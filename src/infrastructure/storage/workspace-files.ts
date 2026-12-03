import { copyFile, lstat, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { type FileSystemPort } from '../../application/ports/storage';
import { type GitFailure, type RepositoryContext } from '../../application/types';
import { type DirectoryChild } from '../../domain/directory-split';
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

  public async readText(
    context: RepositoryContext,
    relativePath: string,
  ): Promise<string | undefined> {
    try {
      return await readFile(resolveInside(context.root, relativePath), 'utf8');
    } catch (error) {
      if (isNodeError(error) && error.code === 'ENOENT') {
        return undefined;
      }
      throw error;
    }
  }

  public async listDirectory(
    context: RepositoryContext,
    relativePath: string,
  ): Promise<Result<DirectoryChild[], string>> {
    try {
      const directory = resolveInside(context.root, relativePath);
      const entries = await readdir(directory, { withFileTypes: true });

      return ok(entries.map((entry) => ({ name: entry.name, isDirectory: entry.isDirectory() })));
    } catch (error) {
      return err(failureFrom(error).message);
    }
  }

  public backupDirectory(context: RepositoryContext, transactionId: string): string {
    return backupDirectoryFor(context.gitDir, transactionId);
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
        if ((await lstat(source)).isSymbolicLink()) {
          return err({
            code: 'git-failed',
            message: `symbolic links cannot be backed up safely: ${relativePath}`,
          });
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

  public async backupMatches(
    context: RepositoryContext,
    transactionId: string,
    relativePath: string,
  ): Promise<boolean> {
    const worktreeFile = resolveInside(context.root, relativePath);
    const backup = resolveInside(backupDirectoryFor(context.gitDir, transactionId), relativePath);
    if (!(await pathExists(worktreeFile)) || !(await pathExists(backup))) {
      return false;
    }
    const [ current, saved ] = await Promise.all([ readFile(worktreeFile), readFile(backup) ]);

    return current.equals(saved);
  }

  public async restoreBackup(
    context: RepositoryContext,
    transactionId: string,
    relativePath: string,
  ): Promise<Result<void, GitFailure>> {
    try {
      const backup = resolveInside(backupDirectoryFor(context.gitDir, transactionId), relativePath);
      const target = resolveInside(context.root, relativePath);
      await mkdir(dirname(target), { recursive: true });
      await copyFile(backup, target);
    } catch (error) {
      return err(failureFrom(error));
    }
    if (!(await this.backupMatches(context, transactionId, relativePath))) {
      return err({ code: 'git-failed', message: `restored content differs: ${relativePath}` });
    }

    return ok(undefined);
  }

  public async discardBackups(context: RepositoryContext, transactionId: string): Promise<void> {
    await rm(backupDirectoryFor(context.gitDir, transactionId), { recursive: true, force: true });
  }
}
