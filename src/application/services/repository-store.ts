import { renderExcludeFile } from '../../domain/exclude-block';
import { type FilterEntry } from '../../domain/filter-entry';
import { toExcludeLine } from '../../domain/filter-target';
import { createRepositoryFilters, type RepositoryFilters } from '../../domain/repository-filters';
import { type ExcludeFilePort, type RegistryPort } from '../ports/storage';
import { type RegistryDocument, type RepositoryContext } from '../types';

export const collectExcludeLines = (document: RegistryDocument): string[] => {
  const lines = new Set<string>();
  for (const repository of Object.values(document.repositories)) {
    if (!repository.enabled) {
      continue;
    }
    for (const entry of repository.entries) {
      if (entry.mechanism === 'exclude' && !entry.suspended) {
        lines.add(toExcludeLine(entry.target));
      }
    }
  }

  return [ ...lines ];
};

export const findEntryLines = (entries: readonly FilterEntry[]): string[] =>
  entries
    .filter((entry) => entry.mechanism === 'exclude')
    .map((entry) => toExcludeLine(entry.target));

export class RepositoryStore {
  constructor(
    private readonly registry: RegistryPort,
    private readonly excludeFile: ExcludeFilePort,
  ) {}

  public async loadDocument(context: RepositoryContext): Promise<RegistryDocument> {
    return this.registry.load(context);
  }

  public stateFor(document: RegistryDocument, root: string): RepositoryFilters {
    return document.repositories[root] ?? createRepositoryFilters(root, true);
  }

  public async save(
    context: RepositoryContext,
    document: RegistryDocument,
    state: RepositoryFilters,
  ): Promise<RegistryDocument> {
    const next: RegistryDocument = {
      version: 1,
      repositories: { ...document.repositories, [context.root]: state },
    };
    await this.registry.save(context, next);
    await this.syncExcludeFile(context, next);

    return next;
  }

  public async syncExcludeFile(
    context: RepositoryContext,
    document: RegistryDocument,
  ): Promise<void> {
    const current = await this.excludeFile.read(context);
    const rendered = renderExcludeFile(current, collectExcludeLines(document));
    if (rendered !== current) {
      await this.excludeFile.write(context, rendered);
    }
  }
}
