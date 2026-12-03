import { parseRelativePath } from '../../domain/relative-path';
import { stashMarkerFor } from '../../domain/transaction';
import { type GitInspectionPort, type GitMutationPort } from '../ports/git';
import { type JournalPort } from '../ports/storage';
import { type RepositoryLock } from '../services/repository-lock';
import { restoreFlags } from '../services/temporary-flags';
import { type RepositoryContext } from '../types';

export type RevertOutcome =
  | { readonly kind: 'failed'; readonly detail: string }
  | { readonly kind: 'none' }
  | { readonly kind: 'refused'; readonly paths: readonly string[] }
  | { readonly kind: 'reverted'; readonly stashMarker: string };

export type RevertDeps = {
  readonly inspection: GitInspectionPort;
  readonly mutation: GitMutationPort;
  readonly journal: JournalPort;
  readonly lock: RepositoryLock;
};

type PathState = 'changed' | 'conflicted' | 'reverted';

export class RevertConflictedStashUseCase {
  constructor(private readonly deps: RevertDeps) {}

  public execute(context: RepositoryContext): Promise<RevertOutcome> {
    return this.deps.lock.run(context.commonDir, () => this.run(context));
  }

  private async run(context: RepositoryContext): Promise<RevertOutcome> {
    const transaction = await this.deps.journal.read(context);
    if (transaction === undefined || transaction.conflictedPaths.length === 0) {
      return { kind: 'none' };
    }
    const fingerprints = transaction.conflictFingerprints ?? {};
    const states = await Promise.all(
      transaction.conflictedPaths.map(async (path) => ({
        path,
        state: await this.stateOf(context, path, fingerprints[path]),
      })),
    );
    const changed = states.filter((item) => item.state === 'changed').map((item) => item.path);
    if (changed.length > 0) {
      return { kind: 'refused', paths: changed };
    }
    for (const { path, state } of states) {
      if (state !== 'conflicted') {
        continue;
      }
      const parsed = parseRelativePath(path);
      if (!parsed.ok) {
        return { kind: 'failed', detail: `invalid path: ${path}` };
      }
      const restored = await this.deps.mutation.restoreFromHead(context.root, parsed.value);
      if (!restored.ok) {
        return { kind: 'failed', detail: restored.error.message };
      }
    }
    await this.deps.journal.write(context, {
      ...transaction,
      conflictedPaths: [],
      conflictFingerprints: undefined,
    });
    const flags = await restoreFlags(this.deps.mutation, context, transaction.releasedFlags);
    if (!flags.ok) {
      return { kind: 'failed', detail: flags.error.message };
    }

    return { kind: 'reverted', stashMarker: stashMarkerFor(transaction.id) };
  }

  private async stateOf(
    context: RepositoryContext,
    path: string,
    fingerprint: string | undefined,
  ): Promise<PathState> {
    const parsed = parseRelativePath(path);
    if (!parsed.ok) {
      return 'changed';
    }
    const [ index, official, worktree ] = await Promise.all([
      this.deps.inspection.readIndexBlob(context.root, parsed.value),
      this.deps.inspection.readBlobAt(context.root, 'HEAD', parsed.value),
      this.deps.inspection.hashWorktreeFile(context.root, parsed.value),
    ]);
    if (index !== undefined && index === official && worktree === official) {
      return 'reverted';
    }
    if (fingerprint !== undefined && worktree === fingerprint) {
      return 'conflicted';
    }

    return 'changed';
  }
}
