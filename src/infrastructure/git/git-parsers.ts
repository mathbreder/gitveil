import { type IndexFlagSnapshot, type StatusCode, type StatusEntry } from '../../application/types';
import { type RenameCandidate } from '../../domain/rename-plan';

export const splitNul = (output: string): string[] =>
  output.split('\0').filter((token) => token.length > 0);

export const parseLsFilesVerbose = (output: string): Map<string, IndexFlagSnapshot> => {
  const flags = new Map<string, IndexFlagSnapshot>();
  for (const token of splitNul(output)) {
    const tag = token.charAt(0);
    const path = token.slice(2);
    if (path.length === 0) {
      continue;
    }
    const skipWorktree = tag === 'S' || tag === 's';
    const assumeUnchanged = tag >= 'a' && tag <= 'z';
    flags.set(path, { tracked: true, skipWorktree, assumeUnchanged });
  }

  return flags;
};

export const parseLsFilesStage = (output: string): Map<string, string> => {
  const blobs = new Map<string, string>();
  for (const token of splitNul(output)) {
    const tabIndex = token.indexOf('\t');
    if (tabIndex < 0) {
      continue;
    }
    const [ , sha = '' ] = token.slice(0, tabIndex).split(' ');
    const path = token.slice(tabIndex + 1);
    if (sha.length > 0) {
      blobs.set(path, sha);
    }
  }

  return blobs;
};

const STATUS_CODES: readonly StatusCode[] = [ 'M', 'A', 'D', 'R', 'C', 'U', '?', '!', ' ' ];

const toStatusCode = (char: string): StatusCode =>
  STATUS_CODES.find((code) => code === char) ?? ' ';

export const parseStatusPorcelain = (output: string): StatusEntry[] => {
  const tokens = splitNul(output);
  const entries: StatusEntry[] = [];
  for (let position = 0; position < tokens.length; position += 1) {
    const token = tokens[position] ?? '';
    if (token.length < 4) {
      continue;
    }
    const index = toStatusCode(token.charAt(0));
    const worktree = toStatusCode(token.charAt(1));
    const path = token.slice(3);
    entries.push({ path, index, worktree });
    if (index === 'R' || index === 'C') {
      position += 1;
    }
  }

  return entries;
};

export const parseNameStatusRenames = (output: string): RenameCandidate[] => {
  const tokens = splitNul(output);
  const candidates: RenameCandidate[] = [];
  for (let position = 0; position < tokens.length; position += 1) {
    const status = tokens[position] ?? '';
    const kind = status.charAt(0);
    if (kind === 'R' || kind === 'C') {
      const source = tokens[position + 1];
      const target = tokens[position + 2];
      if (source !== undefined && target !== undefined) {
        candidates.push({
          kind: kind === 'R' ? 'rename' : 'copy',
          score: Number.parseInt(status.slice(1), 10),
          source,
          target,
        });
      }
      position += 2;
    } else {
      position += 1;
    }
  }

  return candidates;
};

export const parseBranchList = (output: string): string[] =>
  output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

export const parseWorktreeRoots = (output: string): string[] =>
  output
    .split(/\r?\n/)
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length));

export type StashListEntry = {
  readonly commit: string;
  readonly subject: string;
};

export const parseStashList = (output: string): StashListEntry[] =>
  output
    .split(/\r?\n/)
    .filter((line) => line.includes('\t'))
    .map((line) => {
      const tabIndex = line.indexOf('\t');

      return { commit: line.slice(0, tabIndex), subject: line.slice(tabIndex + 1) };
    });
