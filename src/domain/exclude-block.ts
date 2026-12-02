export const EXCLUDE_BLOCK_START =
  '# >>> GitVeil managed entries (changes inside this block are overwritten) >>>';
export const EXCLUDE_BLOCK_END = '# <<< GitVeil managed entries <<<';

const LINE_BREAK = /\r?\n/;

const detectEol = (text: string): string => (text.includes('\r\n') ? '\r\n' : '\n');

const splitLines = (text: string): string[] => {
  if (text.length === 0) {
    return [];
  }
  const lines = text.split(LINE_BREAK);
  if (lines.at(-1) === '') {
    lines.pop();
  }

  return lines;
};

const stripManagedBlock = (lines: readonly string[]): string[] => {
  const kept: string[] = [];
  let insideBlock = false;
  for (const line of lines) {
    if (line === EXCLUDE_BLOCK_START) {
      insideBlock = true;
      continue;
    }
    if (line === EXCLUDE_BLOCK_END && insideBlock) {
      insideBlock = false;
      continue;
    }
    if (!insideBlock) {
      kept.push(line);
    }
  }

  return kept;
};

export const renderExcludeFile = (current: string, managedLines: readonly string[]): string => {
  const eol = detectEol(current);
  const kept = stripManagedBlock(splitLines(current));
  if (managedLines.length === 0) {
    return kept.length === 0 ? '' : `${kept.join(eol)}${eol}`;
  }
  const block = [ EXCLUDE_BLOCK_START, ...managedLines, EXCLUDE_BLOCK_END ];

  return [ ...kept, ...block ].join(eol) + eol;
};

export const readManagedLines = (current: string): string[] => {
  const lines = splitLines(current);
  const managed: string[] = [];
  let insideBlock = false;
  for (const line of lines) {
    if (line === EXCLUDE_BLOCK_START) {
      insideBlock = true;
      continue;
    }
    if (line === EXCLUDE_BLOCK_END && insideBlock) {
      insideBlock = false;
      continue;
    }
    if (insideBlock) {
      managed.push(line);
    }
  }

  return managed;
};

export const readExternalLines = (current: string): string[] =>
  stripManagedBlock(splitLines(current)).filter(
    (line) => line.trim() !== '' && !line.startsWith('#'),
  );
