import * as vscode from 'vscode';

import { errorText } from './errors';
import { HeadTracker } from './head-tracker';

type BuiltInRepository = {
  readonly rootUri: { readonly fsPath: string };
  readonly state: {
    readonly HEAD?: { readonly name?: string };
    readonly onDidChange: vscode.Event<void>;
  };
  readonly onDidCheckout: vscode.Event<void>;
};

type BuiltInApi = {
  readonly repositories: readonly BuiltInRepository[];
  readonly onDidOpenRepository: vscode.Event<BuiltInRepository>;
};

type BuiltInExtension = {
  readonly enabled: boolean;
  readonly onDidChangeEnablement: vscode.Event<boolean>;
  getAPI(version: 1): BuiltInApi;
};

const isBuiltInExtension = (value: unknown): value is BuiltInExtension =>
  typeof value === 'object'
  && value !== null
  && 'getAPI' in value
  && typeof value.getAPI === 'function'
  && 'onDidChangeEnablement' in value
  && 'enabled' in value;

export const watchFailedCheckouts = async (
  log: (message: string) => void,
  onFailedCheckout: (root: string) => void,
): Promise<vscode.Disposable[]> => {
  const extension = vscode.extensions.getExtension<unknown>('vscode.git');
  if (extension === undefined) {
    log('Built-in Git extension (vscode.git) not found: failed-checkout detection is off.');

    return [];
  }
  const exports: unknown = await extension.activate();
  if (!isBuiltInExtension(exports)) {
    log('vscode.git exports have an unexpected shape: failed-checkout detection is off.');

    return [];
  }
  const disposables: vscode.Disposable[] = [];
  const attach = (repository: BuiltInRepository): void => {
    const root = repository.rootUri.fsPath;
    const tracker = new HeadTracker(repository.state.HEAD?.name);
    log(`Watching checkouts in ${root} (HEAD: ${repository.state.HEAD?.name ?? 'detached'}).`);
    disposables.push(
      repository.state.onDidChange(() => tracker.recordHead(repository.state.HEAD?.name)),
      repository.onDidCheckout(() => {
        const head = repository.state.HEAD?.name ?? 'detached';
        const moved = tracker.finishCheckout(repository.state.HEAD?.name);
        log(`Checkout finished in ${root}: HEAD is ${head}, moved=${String(moved)}.`);
        if (!moved) {
          onFailedCheckout(root);
        }
      }),
    );
  };
  let api: BuiltInApi | undefined;
  const connect = (): void => {
    if (api !== undefined || !exports.enabled) {
      return;
    }
    try {
      api = exports.getAPI(1);
    } catch (error) {
      log(`Could not get the Git API: ${errorText(error)}`);

      return;
    }
    log(`Git API ready with ${api.repositories.length} repository(ies).`);
    api.repositories.forEach(attach);
    disposables.push(api.onDidOpenRepository(attach));
  };
  disposables.push(
    exports.onDidChangeEnablement((enabled) => {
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
