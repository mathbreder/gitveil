import { parseRelativePath } from '../../domain/relative-path';
import { type GitInspectionPort } from '../ports/git';
import { type RepositoryContext } from '../types';

const CONFLICT_MARKER = /^(?:<{7}|={7}|>{7})(?: |$)/m;

export const hasConflictMarkers = (text: string): boolean => CONFLICT_MARKER.test(text);

export const fingerprintConflicts = async (
  inspection: GitInspectionPort,
  context: RepositoryContext,
  paths: readonly string[],
): Promise<Record<string, string>> => {
  const fingerprints: Record<string, string> = {};
  for (const path of paths) {
    const parsed = parseRelativePath(path);
    if (!parsed.ok) {
      continue;
    }
    const hash = await inspection.hashWorktreeFile(context.root, parsed.value);
    if (hash !== undefined) {
      fingerprints[path] = hash;
    }
  }

  return fingerprints;
};
