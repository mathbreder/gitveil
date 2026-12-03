import { parseRelativePath } from '../../domain/relative-path';
import { type GitMutationPort } from '../ports/git';
import { type RepositoryContext } from '../types';

export const unstagePaths = async (
  mutation: GitMutationPort,
  context: RepositoryContext,
  paths: readonly string[],
): Promise<string | undefined> => {
  for (const path of paths) {
    const parsed = parseRelativePath(path);
    if (!parsed.ok) {
      return `invalid path: ${path}`;
    }
    const result = await mutation.unstagePath(context.root, parsed.value);
    if (!result.ok) {
      return result.error.message;
    }
  }

  return undefined;
};
