import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { type ExcludeFilePort } from '../../application/ports/storage';
import { type RepositoryContext } from '../../application/types';

import { isNodeError } from './json-files';

export const excludePathFor = (commonDir: string): string => join(commonDir, 'info', 'exclude');

export class ExcludeFile implements ExcludeFilePort {
  public async read(context: RepositoryContext): Promise<string> {
    try {
      return await readFile(excludePathFor(context.commonDir), 'utf8');
    } catch (error) {
      if (isNodeError(error) && error.code === 'ENOENT') {
        return '';
      }
      throw error;
    }
  }

  public async write(context: RepositoryContext, content: string): Promise<void> {
    const filePath = excludePathFor(context.commonDir);
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, content, 'utf8');
  }
}
