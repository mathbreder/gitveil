import {
  FILTER_MECHANISMS,
  type FilterEntry,
  type FilterMechanism,
} from '../../domain/filter-entry';
import {
  createDirectoryTarget,
  createFileTarget,
  createPatternTarget,
  type FilterTarget,
} from '../../domain/filter-target';
import { PROTECTED_OPERATION_KINDS, type ProtectedOperation } from '../../domain/protection';
import { parseRelativePath, type RelativePath } from '../../domain/relative-path';
import { err, ok, type Result } from '../../domain/result';
import {
  type ReleasedFlag,
  TRANSACTION_STAGES,
  type TransactionStage,
} from '../../domain/transaction';

export type JsonRecord = Readonly<Record<string, unknown>>;

export const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const readString = (record: JsonRecord, key: string): Result<string, string> => {
  const value = record[key];

  return typeof value === 'string' ? ok(value) : err(`${key} must be a string`);
};

export const readBoolean = (record: JsonRecord, key: string): Result<boolean, string> => {
  const value = record[key];

  return typeof value === 'boolean' ? ok(value) : err(`${key} must be a boolean`);
};

export const readOptionalString = (record: JsonRecord, key: string): string | undefined => {
  const value = record[key];

  return typeof value === 'string' ? value : undefined;
};

const isMechanism = (value: string): value is FilterMechanism =>
  (FILTER_MECHANISMS as readonly string[]).includes(value);

const isStage = (value: string): value is TransactionStage =>
  (TRANSACTION_STAGES as readonly string[]).includes(value);

const withDetail = <T>(result: Result<T, { detail: string }>): Result<T, string> =>
  result.ok ? ok(result.value) : err(result.error.detail);

export const parseTarget = (record: JsonRecord): Result<FilterTarget, string> => {
  const kind = readString(record, 'kind');
  const value = readString(record, 'value');
  if (!kind.ok) {
    return kind;
  }
  if (!value.ok) {
    return value;
  }
  switch (kind.value) {
    case 'file':
      return withDetail(createFileTarget(value.value));
    case 'directory':
      return withDetail(createDirectoryTarget(value.value));
    case 'pattern':
      return withDetail(createPatternTarget(value.value));
    default:
      return err(`unknown target kind: ${kind.value}`);
  }
};

const parseOwnedPaths = (value: unknown): Result<RelativePath[], string> => {
  if (value === undefined) {
    return ok([]);
  }
  if (!Array.isArray(value)) {
    return err('ownedPaths must be an array');
  }
  const paths: RelativePath[] = [];
  for (const item of value) {
    const parsed = typeof item === 'string' ? parseRelativePath(item) : undefined;
    if (!parsed?.ok) {
      return err('invalid owned path');
    }
    paths.push(parsed.value);
  }

  return ok(paths);
};

export const parseEntry = (record: JsonRecord): Result<FilterEntry, string> => {
  const id = readString(record, 'id');
  const target = parseTarget(record);
  const mechanism = readString(record, 'mechanism');
  const suspended = readBoolean(record, 'suspended');
  const owns = readBoolean(record, 'ownsRestriction');
  for (const result of [ id, target, mechanism, suspended, owns ]) {
    if (!result.ok) {
      return result;
    }
  }
  if (!mechanism.ok || !isMechanism(mechanism.value)) {
    return err('invalid mechanism');
  }
  if (!id.ok || !target.ok || !suspended.ok || !owns.ok) {
    return err('invalid entry');
  }
  const lastError = readOptionalString(record, 'lastError');
  const owned = parseOwnedPaths(record['ownedPaths']);
  if (!owned.ok) {
    return err(owned.error);
  }

  return ok({
    id: id.value,
    target: target.value,
    mechanism: mechanism.value,
    suspended: suspended.value,
    ownsRestriction: owns.value,
    ownedPaths: owned.value,
    lastError,
  });
};

export const parseReleasedFlags = (value: unknown): Result<ReleasedFlag[], string> => {
  if (!Array.isArray(value)) {
    return err('releasedFlags must be an array');
  }
  const flags: ReleasedFlag[] = [];
  for (const item of value) {
    if (!isRecord(item)) {
      return err('released flag must be an object');
    }
    const path = readString(item, 'path');
    const mechanism = readString(item, 'mechanism');
    if (
      !path.ok
      || !mechanism.ok
      || (mechanism.value !== 'skip-worktree' && mechanism.value !== 'assume-unchanged')
    ) {
      return err('invalid released flag');
    }
    const parsed = createFileTarget(path.value);
    if (!parsed.ok || parsed.value.kind !== 'file') {
      return err('invalid released flag path');
    }
    flags.push({ path: parsed.value.path, mechanism: mechanism.value });
  }

  return ok(flags);
};

export const parseOperation = (value: unknown): Result<ProtectedOperation, string> => {
  if (!isRecord(value)) {
    return err('operation must be an object');
  }
  const kind = readString(value, 'kind');
  if (!kind.ok || !(PROTECTED_OPERATION_KINDS as readonly string[]).includes(kind.value)) {
    return err('invalid operation kind');
  }
  switch (kind.value) {
    case 'pull':
      return ok({ kind: 'pull' });
    case 'checkout': {
      const ref = readString(value, 'ref');

      return ref.ok ? ok({ kind: 'checkout', ref: ref.value }) : err('invalid checkout ref');
    }
    case 'switch-branch': {
      const branch = readString(value, 'branch');

      return branch.ok
        ? ok({ kind: 'switch-branch', branch: branch.value })
        : err('invalid branch');
    }
    default:
      return err('invalid operation kind');
  }
};

export const parseStage = (value: unknown): Result<TransactionStage, string> =>
  typeof value === 'string' && isStage(value) ? ok(value) : err('invalid transaction stage');
