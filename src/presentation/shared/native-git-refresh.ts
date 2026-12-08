import { errorText } from './errors';
import {
  isCaseInsensitivePlatform,
  repositoryIdentityKey,
  sameRepositoryRoot,
} from './repository-identity';

const DEFAULT_STATUS_TIMEOUT_MS = 10_000;

export type NativeGitRepositoryLike = {
  readonly rootUri: { readonly fsPath: string };
  readonly status?: () => Promise<void>;
};

export type NativeRefreshFailure = {
  readonly root: string;
  readonly error: unknown;
};

export type NativeRefreshResult = {
  readonly refreshedRoots: readonly string[];
  readonly failedRoots: readonly NativeRefreshFailure[];
  readonly usedFallback: boolean;
};

export type NativeGitRefresher = {
  refreshRepositories(roots: readonly string[]): Promise<NativeRefreshResult>;
};

export type NativeGitRefresherOptions = {
  readonly getRepositories: () => readonly NativeGitRepositoryLike[] | undefined;
  readonly executeFallback: () => Promise<void>;
  readonly log: (message: string) => void;
  readonly caseInsensitive?: boolean;
  readonly statusTimeoutMs?: number;
};

const dedupeRoots = (roots: readonly string[], caseInsensitive: boolean): string[] => {
  const unique = new Map<string, string>();
  for (const root of roots) {
    const key = repositoryIdentityKey(root, caseInsensitive);
    if (!unique.has(key)) {
      unique.set(key, root);
    }
  }

  return [ ...unique.values() ];
};

const withTimeout = async (
  task: Promise<void>,
  timeoutMs: number,
  root: string,
): Promise<void> => {
  if (timeoutMs <= 0) {
    await task;

    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Native Git status timed out after ${timeoutMs}ms for ${root}`));
    }, timeoutMs);
  });
  try {
    await Promise.race([ task, timeout ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
};

const safeFallback = async (
  executeFallback: () => Promise<void>,
  log: (message: string) => void,
): Promise<boolean> => {
  try {
    await executeFallback();

    return true;
  } catch (error) {
    log(`Native Git fallback refresh failed: ${errorText(error)}`);

    return false;
  }
};

type RefreshOutcomeCollector = {
  readonly timeoutMs: number;
  readonly log: (message: string) => void;
  readonly refreshedRoots: string[];
  readonly failedRoots: NativeRefreshFailure[];
};

const refreshRepoStatus = async (
  repo: NativeGitRepositoryLike,
  root: string,
  collector: RefreshOutcomeCollector,
): Promise<boolean> => {
  if (typeof repo.status !== 'function') {
    return false;
  }
  try {
    await withTimeout(repo.status(), collector.timeoutMs, root);
    collector.refreshedRoots.push(root);
  } catch (error) {
    collector.failedRoots.push({ root, error });
    collector.log(`Native Git refresh failed for ${root}: ${errorText(error)}`);
  }

  return true;
};

const refreshAllNative = async (
  native: readonly NativeGitRepositoryLike[],
  timeoutMs: number,
  options: NativeGitRefresherOptions,
): Promise<NativeRefreshResult> => {
  const collector: RefreshOutcomeCollector = {
    timeoutMs,
    log: options.log,
    refreshedRoots: [],
    failedRoots: [],
  };
  let missingStatus = false;

  for (const repo of native) {
    const handled = await refreshRepoStatus(repo, repo.rootUri.fsPath, collector);
    if (!handled) {
      missingStatus = true;
    }
  }

  const shouldFallback = missingStatus && native.length > 0;
  const usedFallback = shouldFallback
    ? await safeFallback(options.executeFallback, options.log)
    : false;

  return {
    refreshedRoots: collector.refreshedRoots,
    failedRoots: collector.failedRoots,
    usedFallback,
  };
};

export const createNativeGitRefresher = (
  options: NativeGitRefresherOptions,
): NativeGitRefresher => {
  const caseInsensitive = options.caseInsensitive ?? isCaseInsensitivePlatform();
  const timeoutMs = options.statusTimeoutMs ?? DEFAULT_STATUS_TIMEOUT_MS;

  return {
    refreshRepositories: async (roots: readonly string[]): Promise<NativeRefreshResult> => {
      const native = options.getRepositories();
      if (native === undefined) {
        const usedFallback = await safeFallback(options.executeFallback, options.log);

        return { refreshedRoots: [], failedRoots: [], usedFallback };
      }

      const uniqueRoots = dedupeRoots(roots, caseInsensitive);
      if (uniqueRoots.length === 0) {
        return refreshAllNative(native, timeoutMs, options);
      }

      const collector: RefreshOutcomeCollector = {
        timeoutMs,
        log: options.log,
        refreshedRoots: [],
        failedRoots: [],
      };
      let needsFallback = false;

      for (const root of uniqueRoots) {
        const matched = native.find((repo) =>
          sameRepositoryRoot(repo.rootUri.fsPath, root, caseInsensitive));
        if (matched === undefined) {
          needsFallback = true;
          continue;
        }
        const handled = await refreshRepoStatus(matched, root, collector);
        if (!handled) {
          needsFallback = true;
        }
      }

      const usedFallback = needsFallback
        ? await safeFallback(options.executeFallback, options.log)
        : false;

      return {
        refreshedRoots: collector.refreshedRoots,
        failedRoots: collector.failedRoots,
        usedFallback,
      };
    },
  };
};
