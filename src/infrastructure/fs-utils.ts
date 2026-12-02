import { access, constants } from 'node:fs/promises';
import { join } from 'node:path';

export const pathExists = async (absolutePath: string): Promise<boolean> => {
  try {
    await access(absolutePath, constants.F_OK);

    return true;
  } catch {
    return false;
  }
};

export const resolveInside = (root: string, relativePath: string): string =>
  join(root, ...relativePath.split('/'));
