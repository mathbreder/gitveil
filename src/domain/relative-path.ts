import { type DomainFailure, domainFailure } from './errors';
import { err, ok, type Result } from './result';

declare const relativePathBrand: unique symbol;

export type RelativePath = string & { readonly [relativePathBrand]: true };

const RESERVED_ROOT_SEGMENT = '.git';

export const parseRelativePath = (input: string): Result<RelativePath, DomainFailure> => {
  const normalized = input.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (normalized.length === 0) {
    return err(domainFailure('invalid-path', 'empty path'));
  }
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
    return err(domainFailure('invalid-path', 'path must be relative to the repository root'));
  }
  const segments = normalized.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return err(domainFailure('invalid-path', 'path contains empty or traversal segments'));
  }
  if (segments[0] === RESERVED_ROOT_SEGMENT) {
    return err(domainFailure('invalid-path', 'paths inside .git cannot be managed'));
  }
  if (/[\0\r\n]/.test(normalized)) {
    return err(domainFailure('invalid-path', 'path contains control characters'));
  }

  return ok(normalized as RelativePath);
};

export const samePath = (
  left: RelativePath,
  right: RelativePath,
  caseInsensitive: boolean,
): boolean => (caseInsensitive ? left.toLowerCase() === right.toLowerCase() : left === right);
