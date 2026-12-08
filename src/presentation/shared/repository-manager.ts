import * as vscode from 'vscode';

import { type GitInspectionPort, type RepositoryLocation } from '../../application/ports/git';

import {
  activateBuiltInGitExtension,
  type BuiltInGitApi,
  type BuiltInGitExtension,
  type BuiltInGitRepository,
} from './built-in-git';
import { errorText } from './errors';
import { discoverRepositories, scanImmediateChildRepositories } from './repository-discovery';
import { isCaseInsensitivePlatform, repositoryIdentityKey } from './repository-identity';

export type RepositoryInventory = {
  discover(): Promise<readonly RepositoryLocation[]>;
  workspaceFolderPaths(): readonly string[];
  liveRepositories(): readonly RepositoryLocation[];
  nativeRepositories(): readonly BuiltInGitRepository[] | undefined;
};

export type RepositoryEnvironment = {
  readonly getWorkspaceFolderPaths: () => readonly string[];
  readonly onDidChangeWorkspaceFolders: vscode.Event<vscode.WorkspaceFoldersChangeEvent>;
  readonly getGitExtension: () => Promise<BuiltInGitExtension | undefined>;
  readonly scanChildRepositories: (folderPath: string) => Promise<readonly string[]>;
  readonly caseInsensitive: boolean;
  readonly log: (message: string) => void;
};

const safeNativeRepositories = (
  api: BuiltInGitApi | undefined,
  enabled: boolean,
): readonly BuiltInGitRepository[] | undefined => {
  if (api === undefined || !enabled) {
    return undefined;
  }
  try {
    return api.repositories;
  } catch {
    return undefined;
  }
};

export class RepositoryManager implements vscode.Disposable, RepositoryInventory {
  public readonly onDidChangeRepositories: vscode.Event<void>;
  private readonly emitter = new vscode.EventEmitter<void>();
  private readonly rootSubscriptions: vscode.Disposable[] = [];
  private apiSubscriptions: vscode.Disposable[] = [];
  private gitExtension: BuiltInGitExtension | undefined;
  private gitApi: BuiltInGitApi | undefined;
  private cachedRepositories: readonly RepositoryLocation[] = [];
  private started = false;
  private disposed = false;

  constructor(
    private readonly inspection: GitInspectionPort,
    private readonly env: RepositoryEnvironment,
  ) {
    this.onDidChangeRepositories = this.emitter.event;
  }

  public async start(): Promise<void> {
    if (this.started || this.disposed) {
      return;
    }
    this.started = true;
    this.rootSubscriptions.push(
      this.env.onDidChangeWorkspaceFolders(() => {
        this.emitChange();
      }),
    );

    try {
      this.gitExtension = await this.env.getGitExtension();
    } catch (error) {
      this.env.log(`Git extension discovery unavailable: ${errorText(error)}`);
      this.gitExtension = undefined;
    }
    if (this.disposed || this.gitExtension === undefined) {
      return;
    }

    this.rootSubscriptions.push(
      this.gitExtension.onDidChangeEnablement((enabled) => {
        if (enabled) {
          this.connectGitApi();
        } else {
          this.disconnectGitApi();
        }
        this.emitChange();
      }),
    );

    if (this.gitExtension.enabled) {
      this.connectGitApi();
    }
  }

  public workspaceFolderPaths(): readonly string[] {
    return this.env.getWorkspaceFolderPaths();
  }

  public nativeRepositories(): readonly BuiltInGitRepository[] | undefined {
    return safeNativeRepositories(this.gitApi, this.gitExtension?.enabled ?? false);
  }

  public liveRepositories(): readonly RepositoryLocation[] {
    return this.cachedRepositories;
  }

  public async candidatePaths(): Promise<string[]> {
    const folders = this.env.getWorkspaceFolderPaths();
    const childGroups = await Promise.all(
      folders.map(async (folder) => {
        try {
          return await this.env.scanChildRepositories(folder);
        } catch {
          return [];
        }
      }),
    );
    const native = (this.nativeRepositories() ?? []).map((repo) => repo.rootUri.fsPath);
    const unique = new Map<string, string>();
    for (const candidate of [ ...folders, ...childGroups.flat(), ...native ]) {
      const key = repositoryIdentityKey(candidate, this.env.caseInsensitive);
      if (!unique.has(key)) {
        unique.set(key, candidate);
      }
    }

    return [ ...unique.values() ];
  }

  public async discover(): Promise<readonly RepositoryLocation[]> {
    const candidates = await this.candidatePaths();
    const locations = await discoverRepositories(
      this.inspection,
      candidates,
      this.env.caseInsensitive,
    );
    this.cachedRepositories = locations;

    return locations;
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.disconnectGitApi();
    for (const sub of this.rootSubscriptions) {
      sub.dispose();
    }
    this.rootSubscriptions.length = 0;
    this.emitter.dispose();
  }

  private emitChange(): void {
    if (!this.disposed) {
      this.emitter.fire();
    }
  }

  private connectGitApi(): void {
    if (this.disposed || this.gitApi !== undefined || this.gitExtension === undefined) {
      return;
    }
    if (!this.gitExtension.enabled) {
      return;
    }
    try {
      this.gitApi = this.gitExtension.getAPI(1);
    } catch (error) {
      this.env.log(`Could not get Git API for repository discovery: ${errorText(error)}`);

      return;
    }

    this.apiSubscriptions = [ this.gitApi.onDidOpenRepository(() => this.emitChange()) ];
    if (this.gitApi.onDidCloseRepository !== undefined) {
      this.apiSubscriptions.push(this.gitApi.onDidCloseRepository(() => this.emitChange()));
    }
    if (this.gitApi.onDidChangeState !== undefined) {
      this.apiSubscriptions.push(this.gitApi.onDidChangeState(() => this.emitChange()));
    }
  }

  private disconnectGitApi(): void {
    for (const sub of this.apiSubscriptions) {
      sub.dispose();
    }
    this.apiSubscriptions = [];
    this.gitApi = undefined;
  }
}

export const createWorkspaceRepositoryManager = (
  inspection: GitInspectionPort,
  log: (message: string) => void,
): RepositoryManager =>
  new RepositoryManager(inspection, {
    getWorkspaceFolderPaths: () =>
      (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath),
    onDidChangeWorkspaceFolders: vscode.workspace.onDidChangeWorkspaceFolders,
    getGitExtension: () => activateBuiltInGitExtension(log),
    scanChildRepositories: scanImmediateChildRepositories,
    caseInsensitive: isCaseInsensitivePlatform(),
    log,
  });
