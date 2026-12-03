import { type DomainFailure, domainFailure } from './errors';
import { parseRelativePath, type RelativePath } from './relative-path';
import { err, ok, type Result } from './result';

export type FilterTarget =
  | { readonly kind: 'directory'; readonly path: RelativePath }
  | { readonly kind: 'file'; readonly path: RelativePath }
  | { readonly kind: 'pattern'; readonly pattern: string };

export type FilterTargetKind = FilterTarget['kind'];

export const createFileTarget = (input: string): Result<FilterTarget, DomainFailure> => {
  const path = parseRelativePath(input);

  return path.ok ? ok({ kind: 'file', path: path.value }) : path;
};

export const createDirectoryTarget = (input: string): Result<FilterTarget, DomainFailure> => {
  const path = parseRelativePath(input);

  return path.ok ? ok({ kind: 'directory', path: path.value }) : path;
};

export const createPatternTarget = (input: string): Result<FilterTarget, DomainFailure> => {
  const pattern = input.trim();
  if (pattern.length === 0) {
    return err(domainFailure('invalid-pattern', 'empty pattern'));
  }
  if (/[\0\r\n]/.test(pattern)) {
    return err(domainFailure('invalid-pattern', 'pattern must be a single line'));
  }

  return ok({ kind: 'pattern', pattern });
};

export const isInsideDirectory = (directory: string, path: string): boolean =>
  path.startsWith(`${directory}/`);

export const targetKey = (target: FilterTarget): string =>
  target.kind === 'pattern' ? `pattern:${target.pattern}` : `${target.kind}:${target.path}`;

export const targetLabel = (target: FilterTarget): string =>
  target.kind === 'pattern' ? target.pattern : target.path;

const GITIGNORE_SPECIAL = /[\\*?[\]]/g;

export const escapeGitignoreLiteral = (text: string): string => {
  const escaped = text.replace(GITIGNORE_SPECIAL, (char) => `\\${char}`);

  return escaped.endsWith(' ') ? `${escaped.slice(0, -1)}\\ ` : escaped;
};

export const toExcludeLine = (target: FilterTarget): string => {
  switch (target.kind) {
    case 'file':
      return `/${escapeGitignoreLiteral(target.path)}`;
    case 'directory':
      return `/${escapeGitignoreLiteral(target.path)}/`;
    case 'pattern':
      return target.pattern.startsWith('#') ? `\\${target.pattern}` : target.pattern;
  }
};
