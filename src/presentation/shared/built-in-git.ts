import * as vscode from 'vscode';

import { errorText } from './errors';
import { HeadTracker } from './head-tracker';
import { repositoryIdentityKey } from './repository-identity';

export type BuiltInGitRepository = {
  readonly rootUri: { readonly fsPath: string };
  readonly state: {
    readonly HEAD?: { readonly name?: string };
    readonly onDidChange: vscode.Event<void>;
  };
  readonly onDidCheckout: vscode.Event<void>;
  readonly status?: () => Promise<void>;
};

export type BuiltInGitApi = {
  readonly state?: string;
  readonly repositories: readonly BuiltInGitRepository[];
  readonly onDidOpenRepository: vscode.Event<BuiltInGitRepository>;
  readonly onDidCloseRepository?: vscode.Event<BuiltInGitRepository>;
  readonly onDidChangeState?: vscode.Event<string>;
};

export type BuiltInGitExtension = {
  readonly enabled: boolean;
  readonly onDidChangeEnablement: vscode.Event<boolean>;
  getAPI(version: 1): BuiltInGitApi;
};

export const isBuiltInGitExtension = (value: unknown): value is BuiltInGitExtension =>
  typeof value === 'object'
  && value !== null
  && 'getAPI' in value
  && typeof value.getAPI === 'function'
  && 'onDidChangeEnablement' in value
  && typeof value.onDidChangeEnablement === 'function'
  && 'enabled' in value
  && typeof value.enabled === 'boolean';

export const activateBuiltInGitExtension = async (
  log?: (message: string) => void,
): Promise<BuiltInGitExtension | undefined> => {
  const extension = vscode.extensions.getExtension<unknown>('vscode.git');
  if (extension === undefined) {
    log?.('Built-in Git extension (vscode.git) not found.');

    return undefined;
  }
  try {
    const gitExports: unknown = await extension.activate();
    if (!isBuiltInGitExtension(gitExports)) {
      log?.('vscode.git exports have an unexpected shape.');

      return undefined;
    }

    return gitExports;
  } catch (error) {
    log?.(`Could not activate vscode.git: ${errorText(error)}`);

    return undefined;
  }
};

const attachCheckoutListeners = (
  repository: BuiltInGitRepository,
  log: (message: string) => void,
  onFailedCheckout: (root: string) => void,
): vscode.Disposable => {
  const root = repository.rootUri.fsPath;
  const tracker = new HeadTracker(repository.state.HEAD?.name);
  log(`Watching checkouts in ${root} (HEAD: ${repository.state.HEAD?.name ?? 'detached'}).`);

  const stateSub = repository.state.onDidChange(() =>
    tracker.recordHead(repository.state.HEAD?.name));
  const checkoutSub = repository.onDidCheckout(() => {
    const head = repository.state.HEAD?.name ?? 'detached';
    const moved = tracker.finishCheckout(repository.state.HEAD?.name);
    log(`Checkout finished in ${root}: HEAD is ${head}, moved=${String(moved)}.`);
    if (!moved) {
      onFailedCheckout(root);
    }
  });

  return {
    dispose: () => {
      stateSub.dispose();
      checkoutSub.dispose();
    },
  };
};

export const watchFailedCheckouts = async (
  log: (message: string) => void,
  onFailedCheckout: (root: string) => void,
): Promise<vscode.Disposable[]> => {
  const gitExports = await activateBuiltInGitExtension(log);
  if (gitExports === undefined) {
    log('Failed-checkout detection is off.');

    return [];
  }

  const repoSubscriptions = new Map<string, vscode.Disposable>();
  const disposables: vscode.Disposable[] = [
    {
      dispose: () => {
        for (const sub of repoSubscriptions.values()) {
          sub.dispose();
        }
        repoSubscriptions.clear();
      },
    },
  ];

  const attach = (repository: BuiltInGitRepository): void => {
    const key = repositoryIdentityKey(repository.rootUri.fsPath);
    if (repoSubscriptions.has(key)) {
      return;
    }
    repoSubscriptions.set(key, attachCheckoutListeners(repository, log, onFailedCheckout));
  };

  const detach = (repository: BuiltInGitRepository): void => {
    const key = repositoryIdentityKey(repository.rootUri.fsPath);
    repoSubscriptions.get(key)?.dispose();
    repoSubscriptions.delete(key);
  };

  let api: BuiltInGitApi | undefined;
  const connect = (): void => {
    if (api !== undefined || !gitExports.enabled) {
      return;
    }
    try {
      api = gitExports.getAPI(1);
    } catch (error) {
      log(`Could not get the Git API: ${errorText(error)}`);

      return;
    }
    log(`Git API ready with ${api.repositories.length} repository(ies).`);
    api.repositories.forEach(attach);
    disposables.push(api.onDidOpenRepository(attach));
    if (api.onDidCloseRepository !== undefined) {
      disposables.push(api.onDidCloseRepository(detach));
    }
  };

  disposables.push(
    gitExports.onDidChangeEnablement((enabled) => {
      if (enabled) {
        connect();
      }
    }),
  );
  connect();
  if (api === undefined) {
    log('Waiting for the built-in Git extension to be enabled.');
  }

  return disposables;
};
