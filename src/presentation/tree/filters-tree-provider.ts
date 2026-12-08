import * as vscode from 'vscode';

import { type GitInspectionPort, type RepositoryLocation } from '../../application/ports/git';
import { type RepositoryContext } from '../../application/types';
import { type InspectRepositoryUseCase } from '../../application/usecases/inspect-repository';
import { type ReapplyDivergentUseCase } from '../../application/usecases/reapply-divergent';
import { FILTER_MECHANISMS } from '../../domain/filter-entry';
import { mapWithConcurrency } from '../shared/concurrency';
import { errorText } from '../shared/errors';
import {
  isCaseInsensitivePlatform,
  repositoryDisplayNames,
  repositoryIdentityKey,
  sameRepositoryRoot,
} from '../shared/repository-identity';
import { type GitVeilSettings } from '../shared/settings';

import { RefreshCoordinator } from './refresh-coordinator';
import { toTreeItem } from './tree-items';
import {
  buildHiddenChildren,
  type MessageNode,
  recoveryActionsFor,
  type RepositoryNode,
  switchWarningsFor,
  type TreeNode,
} from './tree-model';

export type FiltersTreeDependencies = {
  readonly inspection: GitInspectionPort;
  readonly inspect: InspectRepositoryUseCase;
  readonly reapplyDivergent: ReapplyDivergentUseCase;
  readonly publishContext: (nodes: readonly RepositoryNode[]) => Promise<void>;
  readonly settings: () => GitVeilSettings;
  readonly discover: () => Promise<readonly RepositoryLocation[]>;
  readonly noRepositoriesText: () => string;
  readonly disabledText: () => string;
  readonly noItemsText: () => string;
  readonly switchBlockedText: (branch: string, paths: string) => string;
  readonly readFailedText: (root: string, detail: string) => string;
  readonly onRefreshError?: (error: unknown) => void;
  readonly caseInsensitive?: boolean;
};

class HiddenFilesView implements vscode.TreeDataProvider<TreeNode> {
  public readonly onDidChangeTreeData: vscode.Event<TreeNode | undefined>;

  constructor(private readonly provider: FiltersTreeProvider) {
    this.onDidChangeTreeData = provider.onDidChangeTreeData;
  }

  public getTreeItem(element: TreeNode): vscode.TreeItem {
    return toTreeItem(element);
  }

  public getChildren(element?: TreeNode): TreeNode[] {
    if (element === undefined) {
      return this.provider.rootChildren();
    }
    if (element.kind === 'repository') {
      return this.provider.hiddenChildren(element);
    }
    if (element.kind === 'recovery') {
      return recoveryActionsFor(element);
    }
    if (element.kind === 'folder') {
      return [ ...element.children ];
    }
    if (element.kind === 'entry' && element.inspected.entry.target.kind === 'directory') {
      return [
        {
          kind: 'placeholder',
          id: `${element.context.root}:${element.inspected.entry.id}`,
          text: vscode.l10n.t('Whole folder hidden by GitVeil'),
        },
      ];
    }

    return [];
  }
}

export class FiltersTreeProvider implements vscode.Disposable {
  public readonly onDidChangeTreeData: vscode.Event<TreeNode | undefined>;
  private readonly emitter = new vscode.EventEmitter<TreeNode | undefined>();
  private readonly coordinator: RefreshCoordinator;
  private readonly caseInsensitive: boolean;
  private repositories: RepositoryNode[] = [];
  private messages: MessageNode[] = [];
  private loaded = false;

  constructor(private readonly deps: FiltersTreeDependencies) {
    this.onDidChangeTreeData = this.emitter.event;
    this.caseInsensitive = deps.caseInsensitive ?? isCaseInsensitivePlatform();
    this.coordinator = new RefreshCoordinator(
      () => this.executeRefresh(),
      (error) => deps.onRefreshError?.(error),
    );
  }

  public viewProvider(): vscode.TreeDataProvider<TreeNode> {
    return new HiddenFilesView(this);
  }

  public refresh(): Promise<void> {
    return this.coordinator.request();
  }

  public scheduleRefresh(): void {
    this.coordinator.schedule();
  }

  public waitForIdle(): Promise<void> {
    return this.coordinator.waitForIdle();
  }

  public hasLoaded(): boolean {
    return this.loaded;
  }

  public repositoryNodes(): readonly RepositoryNode[] {
    return this.repositories;
  }

  public findRepository(context: RepositoryContext): RepositoryNode | undefined {
    return this.repositories.find((node) =>
      sameRepositoryRoot(node.context.root, context.root, this.caseInsensitive));
  }

  public rootChildren(): TreeNode[] {
    if (!this.deps.settings().enabled) {
      const disabled: MessageNode = {
        kind: 'message',
        id: 'root:disabled',
        text: this.deps.disabledText(),
        tone: 'info',
      };

      return [ disabled ];
    }
    if (!this.loaded || this.repositories.length === 0) {
      return [
        ...this.messages,
        {
          kind: 'message',
          id: 'root:no-repositories',
          text: this.deps.noRepositoriesText(),
          tone: 'info',
        },
      ];
    }

    return [ ...this.repositories, ...this.messages ];
  }

  public hiddenChildren(node: RepositoryNode): TreeNode[] {
    const repoKey = repositoryIdentityKey(node.context.root, this.caseInsensitive);
    const warnings: TreeNode[] = FILTER_MECHANISMS.flatMap((mechanism) =>
      switchWarningsFor(node.snapshot, mechanism)).map((warning) => ({
      kind: 'message',
      id: `switch-warning:${repoKey}:${warning.branch}:${warning.paths.join(',')}`,
      text: this.deps.switchBlockedText(warning.branch, warning.paths.join(', ')),
      tone: 'warning',
    }));
    const children = buildHiddenChildren(node, this.deps.settings().showExternalFlags);
    if (children.length === 0 && warnings.length === 0) {
      return [
        {
          kind: 'message',
          id: `empty:${repoKey}`,
          text: this.deps.noItemsText(),
          tone: 'info',
        },
      ];
    }

    return [ ...warnings, ...children ];
  }

  public dispose(): void {
    this.coordinator.dispose();
    this.emitter.dispose();
  }

  private async executeRefresh(): Promise<void> {
    const locations = await this.deps.discover();
    type InspectOutcome =
      | { readonly ok: false; readonly message: MessageNode }
      | { readonly ok: true; readonly node: RepositoryNode };

    const outcomes = await mapWithConcurrency(
      locations,
      6,
      async (location): Promise<InspectOutcome> => {
        try {
          await this.deps.reapplyDivergent.execute(location);

          return { ok: true, node: await this.buildRepositoryNode(location) };
        } catch (error) {
          const key = repositoryIdentityKey(location.root, this.caseInsensitive);

          return {
            ok: false,
            message: {
              kind: 'message',
              id: `read-error:${key}`,
              text: this.deps.readFailedText(location.root, errorText(error)),
              tone: 'error',
            },
          };
        }
      },
    );

    const rawNodes: RepositoryNode[] = [];
    const messages: MessageNode[] = [];
    for (const outcome of outcomes) {
      if (outcome.ok) {
        rawNodes.push(outcome.node);
      } else {
        messages.push(outcome.message);
      }
    }

    const displayNames = repositoryDisplayNames(
      rawNodes.map((node) => node.context.root),
      this.caseInsensitive,
    );
    const nodes = rawNodes.map((node): RepositoryNode => {
      const displayLabel = displayNames.get(
        repositoryIdentityKey(node.context.root, this.caseInsensitive),
      );

      return displayLabel === undefined ? node : { ...node, displayLabel };
    });

    this.repositories = nodes;
    this.messages = messages;
    this.loaded = true;
    await this.deps.publishContext(nodes);
    this.emitter.fire(undefined);
  }

  private async buildRepositoryNode(context: RepositoryContext): Promise<RepositoryNode> {
    const snapshot = await this.deps.inspect.execute(context);

    return { kind: 'repository', context, snapshot };
  }
}
