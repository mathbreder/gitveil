import { join } from 'node:path';

import { type RegistryPort } from '../../application/ports/storage';
import { type RegistryDocument, type RepositoryContext } from '../../application/types';
import { type FilterEntry } from '../../domain/filter-entry';
import { type RepositoryFilters } from '../../domain/repository-filters';
import { err, ok, type Result } from '../../domain/result';

import {
  CorruptStateError,
  gitveilStateDirectory,
  readJsonIfExists,
  writeJsonAtomic,
} from './json-files';
import { isRecord, type JsonRecord, parseEntry, readBoolean } from './validation';

const REGISTRY_FILE = 'registry.json';

const parseRepository = (root: string, value: unknown): Result<RepositoryFilters, string> => {
  if (!isRecord(value)) {
    return err('repository record must be an object');
  }
  const enabled = readBoolean(value, 'enabled');
  if (!enabled.ok) {
    return enabled;
  }
  const entriesValue = value['entries'];
  if (!Array.isArray(entriesValue)) {
    return err('entries must be an array');
  }
  const entries: FilterEntry[] = [];
  for (const item of entriesValue) {
    if (!isRecord(item)) {
      return err('entry must be an object');
    }
    const parsed = parseEntry(item);
    if (!parsed.ok) {
      return parsed;
    }
    entries.push(parsed.value);
  }

  return ok({ root, enabled: enabled.value, entries });
};

export const parseRegistryDocument = (input: unknown, filePath: string): RegistryDocument => {
  if (!isRecord(input) || input['version'] !== 1 || !isRecord(input['repositories'])) {
    throw new CorruptStateError(filePath, 'unexpected structure');
  }
  const repositories: Record<string, RepositoryFilters> = {};
  for (const [ root, record ] of Object.entries(input['repositories'])) {
    const parsed = parseRepository(root, record);
    if (!parsed.ok) {
      throw new CorruptStateError(filePath, parsed.error);
    }
    repositories[root] = parsed.value;
  }

  return { version: 1, repositories };
};

export const serializeRegistryDocument = (document: RegistryDocument): JsonRecord => {
  const repositories: Record<string, unknown> = {};
  for (const [ root, state ] of Object.entries(document.repositories)) {
    repositories[root] = {
      root,
      enabled: state.enabled,
      entries: state.entries.map((entry) => ({
        id: entry.id,
        kind: entry.target.kind,
        value: entry.target.kind === 'pattern' ? entry.target.pattern : entry.target.path,
        mechanism: entry.mechanism,
        suspended: entry.suspended,
        ownsRestriction: entry.ownsRestriction,
        ownedPaths: entry.ownedPaths,
        ...(entry.lastError === undefined ? {} : { lastError: entry.lastError }),
      })),
    };
  }

  return { version: 1, repositories };
};

export const registryPathFor = (commonDir: string): string =>
  join(gitveilStateDirectory(commonDir), REGISTRY_FILE);

export class RegistryFile implements RegistryPort {
  public async load(context: RepositoryContext): Promise<RegistryDocument> {
    const filePath = registryPathFor(context.commonDir);
    const raw = await readJsonIfExists(filePath);
    if (raw === undefined) {
      return { version: 1, repositories: {} };
    }

    return parseRegistryDocument(raw, filePath);
  }

  public async save(context: RepositoryContext, document: RegistryDocument): Promise<void> {
    await writeJsonAtomic(registryPathFor(context.commonDir), serializeRegistryDocument(document));
  }
}
