import { parseRelativePath } from '../../domain/relative-path';
import { type GitInspectionPort } from '../ports/git';
import { type FileSystemPort } from '../ports/storage';
import { type RepositoryContext } from '../types';

export class BackupRestorer {
  constructor(
    private readonly inspection: GitInspectionPort,
    private readonly files: FileSystemPort,
  ) {}

  /**
   * Returns the backed-up paths whose local content is still not present in the working tree.
   * A backup is only discarded after its bytes are verified, so a failed restore is never lost.
   */
  public async restore(
    context: RepositoryContext,
    transactionId: string,
    backupPaths: readonly string[],
  ): Promise<readonly string[]> {
    if (backupPaths.length === 0) {
      return [];
    }
    const paths = backupPaths.flatMap((path) => {
      const parsed = parseRelativePath(path);

      return parsed.ok ? [ parsed.value ] : [];
    });
    const flags = await this.inspection.readIndexFlags(context.root, paths);
    const pending: string[] = [];
    for (const path of paths) {
      if (await this.files.backupMatches(context, transactionId, path)) {
        continue;
      }
      if (flags.get(path)?.tracked === true) {
        const restored = await this.files.restoreBackup(context, transactionId, path);
        if (restored.ok) {
          continue;
        }
      }
      pending.push(path);
    }
    if (pending.length === 0) {
      await this.files.discardBackups(context, transactionId);
    }

    return pending;
  }
}
