import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import { type JournalPort } from '../../application/ports/storage';
import { type RepositoryContext } from '../../application/types';
import { type Transaction } from '../../domain/transaction';

import { CorruptStateError, readJsonIfExists, writeJsonAtomic } from './json-files';
import {
  isRecord,
  parseOperation,
  parseReleasedFlags,
  parseStage,
  readOptionalString,
  readString,
} from './validation';

const JOURNAL_FILE = 'gitveil-transaction.json';

export const journalPathFor = (gitDir: string): string => join(gitDir, JOURNAL_FILE);

export const serializeTransaction = (transaction: Transaction): Record<string, unknown> => ({
  id: transaction.id,
  operation: transaction.operation,
  stage: transaction.stage,
  startedAt: transaction.startedAt,
  releasedFlags: transaction.releasedFlags.map((flag) => ({
    path: flag.path,
    mechanism: flag.mechanism,
  })),
  conflictedPaths: transaction.conflictedPaths,
  backupPaths: transaction.backupPaths,
  ...(transaction.conflictFingerprints === undefined
    ? {}
    : { conflictFingerprints: transaction.conflictFingerprints }),
  ...(transaction.baseHead === undefined ? {} : { baseHead: transaction.baseHead }),
  ...(transaction.stashCommit === undefined ? {} : { stashCommit: transaction.stashCommit }),
  ...(transaction.failure === undefined ? {} : { failure: transaction.failure }),
});

const parseBackupPaths = (value: unknown, filePath: string): string[] => {
  const backups = value ?? [];
  if (
    !Array.isArray(backups)
    || !backups.every((item): item is string => typeof item === 'string')
  ) {
    throw new CorruptStateError(filePath, 'backupPaths must be a string array');
  }

  return backups;
};

const parseFingerprints = (
  value: unknown,
  filePath: string,
): Record<string, string> | undefined => {
  if (value === undefined) {
    return undefined;
  }
  if (!isRecord(value) || !Object.values(value).every((item) => typeof item === 'string')) {
    throw new CorruptStateError(filePath, 'conflictFingerprints must map paths to strings');
  }

  return value as Record<string, string>;
};

export const parseTransaction = (input: unknown, filePath: string): Transaction => {
  if (!isRecord(input)) {
    throw new CorruptStateError(filePath, 'transaction must be an object');
  }
  const id = readString(input, 'id');
  const startedAt = readString(input, 'startedAt');
  const operation = parseOperation(input['operation']);
  const stage = parseStage(input['stage']);
  const flags = parseReleasedFlags(input['releasedFlags']);
  const conflicted = input['conflictedPaths'];
  if (!id.ok || !startedAt.ok || !operation.ok || !stage.ok || !flags.ok) {
    throw new CorruptStateError(filePath, 'transaction fields are invalid');
  }
  if (
    !Array.isArray(conflicted)
    || !conflicted.every((item): item is string => typeof item === 'string')
  ) {
    throw new CorruptStateError(filePath, 'conflictedPaths must be a string array');
  }
  const backups = parseBackupPaths(input['backupPaths'], filePath);

  return {
    id: id.value,
    operation: operation.value,
    stage: stage.value,
    startedAt: startedAt.value,
    releasedFlags: flags.value,
    conflictedPaths: conflicted,
    backupPaths: backups,
    baseHead: readOptionalString(input, 'baseHead'),
    stashCommit: readOptionalString(input, 'stashCommit'),
    failure: readOptionalString(input, 'failure'),
    conflictFingerprints: parseFingerprints(input['conflictFingerprints'], filePath),
  };
};

export class JournalFile implements JournalPort {
  public async read(context: RepositoryContext): Promise<Transaction | undefined> {
    const filePath = journalPathFor(context.gitDir);
    const raw = await readJsonIfExists(filePath);

    return raw === undefined ? undefined : parseTransaction(raw, filePath);
  }

  public async write(context: RepositoryContext, transaction: Transaction): Promise<void> {
    await writeJsonAtomic(journalPathFor(context.gitDir), serializeTransaction(transaction));
  }

  public async clear(context: RepositoryContext): Promise<void> {
    await rm(journalPathFor(context.gitDir), { force: true });
  }
}
