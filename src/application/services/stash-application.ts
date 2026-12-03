import { parseRelativePath, type RelativePath } from '../../domain/relative-path';
import { type GitInspectionPort, type GitMutationPort } from '../ports/git';
import { type FileSystemPort } from '../ports/storage';
import { type RepositoryContext } from '../types';

import { resolveTargetDeletions } from './target-deletions';

export type StashApplication =
  | { readonly kind: 'applied'; readonly localPrevailed: readonly string[] }
  | { readonly kind: 'conflicts'; readonly conflictedPaths: readonly string[] }
  | { readonly kind: 'failed'; readonly detail: string };

export type StashApplicationDeps = {
  readonly inspection: GitInspectionPort;
  readonly mutation: GitMutationPort;
  readonly files: FileSystemPort;
};

type ConflictResolution = {
  readonly context: RepositoryContext;
  readonly commit: string;
  readonly conflictedPaths: readonly string[];
  readonly managed: ReadonlySet<string>;
  readonly staged: ReadonlySet<string>;
  readonly unstageable: readonly string[];
};

const isContentConflict = (index: string, worktree: string): boolean =>
  index === worktree && (index === 'U' || index === 'A');

export class StashApplier {
  constructor(private readonly deps: StashApplicationDeps) {}

  public async apply(
    context: RepositoryContext,
    commit: string,
    managed: ReadonlySet<string>,
  ): Promise<StashApplication> {
    const changed = await this.deps.inspection.listChangedPaths(context.root, `${commit}^1`, commit);
    const staged = new Set(
      await this.deps.inspection.listChangedPaths(context.root, `${commit}^1`, `${commit}^2`),
    );
    const applied = await this.deps.mutation.applyStash(context.root, commit, staged.size > 0);
    if (!applied.ok) {
      return { kind: 'failed', detail: applied.error.message };
    }
    const unstageable = changed.filter((path) => managed.has(path) && !staged.has(path));
    if (applied.value.status === 'applied') {
      return this.finishClean(context, unstageable);
    }

    return this.resolveConflicts({
      context,
      commit,
      conflictedPaths: applied.value.conflictedPaths,
      managed,
      staged,
      unstageable,
    });
  }

  private async finishClean(
    context: RepositoryContext,
    unstageable: readonly string[],
  ): Promise<StashApplication> {
    const failure = await this.unstageToHead(context, unstageable);
    if (failure !== undefined) {
      return { kind: 'failed', detail: failure };
    }

    return { kind: 'applied', localPrevailed: [] };
  }

  private async resolveConflicts(resolution: ConflictResolution): Promise<StashApplication> {
    const { context, commit, managed, staged, unstageable } = resolution;
    const remaining = await resolveTargetDeletions(this.deps, context, resolution.conflictedPaths);
    const unresolved: string[] = [];
    const localPrevailed: string[] = [];
    for (const path of remaining) {
      const resolvable = managed.has(path) && !staged.has(path)
        && await this.isContentConflictPath(context, path);
      if (resolvable && await this.restoreLocalVersion(context, commit, path)) {
        localPrevailed.push(path);
      } else {
        unresolved.push(path);
      }
    }
    if (unresolved.length > 0) {
      return { kind: 'conflicts', conflictedPaths: unresolved };
    }
    const unmerged = await this.deps.inspection.readConflictedPaths(context.root);
    if (unmerged.length > 0) {
      return { kind: 'conflicts', conflictedPaths: unmerged };
    }
    const failure = await this.unstageToHead(context, unstageable);
    if (failure !== undefined) {
      return { kind: 'failed', detail: failure };
    }

    return { kind: 'applied', localPrevailed };
  }

  private async isContentConflictPath(context: RepositoryContext, path: string): Promise<boolean> {
    const parsed = parseRelativePath(path);
    if (!parsed.ok) {
      return false;
    }
    const statuses = await this.deps.inspection.readPathStatus(context.root, parsed.value);
    const status = statuses.find((entry) => entry.path === path);

    return status !== undefined && isContentConflict(status.index, status.worktree);
  }

  private async restoreLocalVersion(
    context: RepositoryContext,
    commit: string,
    path: string,
  ): Promise<boolean> {
    const parsed = parseRelativePath(path);
    if (!parsed.ok) {
      return false;
    }
    const restored = await this.deps.mutation.restoreStashWorktree(
      context.root,
      commit,
      parsed.value,
    );
    if (!restored.ok) {
      return false;
    }

    return this.verifyLocalVersion(context, commit, parsed.value);
  }

  private async verifyLocalVersion(
    context: RepositoryContext,
    commit: string,
    path: RelativePath,
  ): Promise<boolean> {
    const [ worktree, local, index, official ] = await Promise.all([
      this.deps.inspection.hashWorktreeFile(context.root, path),
      this.deps.inspection.readBlobAt(context.root, commit, path),
      this.deps.inspection.readIndexBlob(context.root, path),
      this.deps.inspection.readBlobAt(context.root, 'HEAD', path),
    ]);

    return worktree !== undefined
      && worktree === local
      && index !== undefined
      && index === official;
  }

  private async unstageToHead(
    context: RepositoryContext,
    paths: readonly string[],
  ): Promise<string | undefined> {
    for (const path of paths) {
      const parsed = parseRelativePath(path);
      if (!parsed.ok) {
        continue;
      }
      const [ before, official ] = await Promise.all([
        this.deps.inspection.readIndexBlob(context.root, parsed.value),
        this.deps.inspection.readBlobAt(context.root, 'HEAD', parsed.value),
      ]);
      if (before === official) {
        continue;
      }
      const unstaged = await this.deps.mutation.unstagePath(context.root, parsed.value);
      if (!unstaged.ok) {
        return unstaged.error.message;
      }
      const after = await this.deps.inspection.readIndexBlob(context.root, parsed.value);
      if (after !== official) {
        return `index differs from HEAD after unstaging: ${path}`;
      }
    }

    return undefined;
  }
}
