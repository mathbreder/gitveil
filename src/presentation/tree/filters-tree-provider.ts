import * as vscode from 'vscode';

import { type GitInspectionPort } from '../../application/ports/git';
import { type RepositoryContext } from '../../application/types';
import { type InspectRepositoryUseCase } from '../../application/usecases/inspect-repository';
import { type FilterMechanism } from '../../domain/filter-entry';
import { errorText } from '../shared/errors';
import { discoverRepositories } from '../shared/repository-discovery';
import { type GitVeilSettings } from '../shared/settings';

import { toTreeItem } from './tree-items';
import {
  buildMechanismChildren,
  type MessageNode,
  type RepositoryNode,
  switchBlockerKeys,
  switchWarningsFor,
  type TreeNode,
} from './tree-model';

export type FiltersTreeDependencies = {
  readonly inspection: GitInspectionPort;
  readonly inspect: InspectRepositoryUseCase;
  readonly settings: () => GitVeilSettings;
  readonly candidates: () => Promise<string[]>;
  readonly noRepositoriesText: () => string;
  readonly disabledText: () => string;
  readonly noItemsText: () => string;
  readonly switchBlockedText: (branch: string, paths: string) => string;
  readonly notifySwitchBlocked: (message: string) => void;
  readonly readFailedText: (root: string, detail: string) => string;
};

class MechanismTreeView implements vscode.TreeDataProvider<TreeNode> {
  public readonly onDidChangeTreeData: vscode.Event<TreeNode | undefined>;

  constructor(
    private readonly provider: FiltersTreeProvider,
    private readonly mechanism: FilterMechanism,
  ) {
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
      return this.provider.mechanismChildren(element, this.mechanism);
    }

    return [];
  }
}

export class FiltersTreeProvider {
  public readonly onDidChangeTreeData: vscode.Event<TreeNode | undefined>;
  private readonly emitter = new vscode.EventEmitter<TreeNode | undefined>();
  private repositories: RepositoryNode[] = [];
  private messages: MessageNode[] = [];
  private loaded = false;
  private knownBlockers = new Set<string>();

  constructor(private readonly deps: FiltersTreeDependencies) {
    this.onDidChangeTreeData = this.emitter.event;
  }

  public viewFor(mechanism: FilterMechanism): vscode.TreeDataProvider<TreeNode> {
    return new MechanismTreeView(this, mechanism);
  }

  public async refresh(): Promise<void> {
    const locations = await discoverRepositories(
      this.deps.inspection,
      await this.deps.candidates(),
    );
    const nodes: RepositoryNode[] = [];
    const messages: MessageNode[] = [];
    for (const location of locations) {
      try {
        nodes.push(await this.buildRepositoryNode(location));
      } catch (error) {
        messages.push({
          kind: 'message',
          text: this.deps.readFailedText(location.root, errorText(error)),
          tone: 'error',
        });
      }
    }
    this.announceNewBlockers(nodes);
    this.repositories = nodes;
    this.messages = messages;
    this.loaded = true;
    this.emitter.fire(undefined);
  }

  public repositoryNodes(): readonly RepositoryNode[] {
    return this.repositories;
  }

  public findRepository(context: RepositoryContext): RepositoryNode | undefined {
    return this.repositories.find((node) => node.context.root === context.root);
  }

  public rootChildren(): TreeNode[] {
    if (!this.deps.settings().enabled) {
      return [ { kind: 'message', text: this.deps.disabledText(), tone: 'info' } ];
    }
    if (!this.loaded || this.repositories.length === 0) {
      return [
        ...this.messages,
        { kind: 'message', text: this.deps.noRepositoriesText(), tone: 'info' },
      ];
    }

    return [ ...this.repositories, ...this.messages ];
  }

  public mechanismChildren(node: RepositoryNode, mechanism: FilterMechanism): TreeNode[] {
    const warnings: TreeNode[] = switchWarningsFor(node.snapshot, mechanism).map((warning) => ({
      kind: 'message',
      text: this.deps.switchBlockedText(warning.branch, warning.paths.join(', ')),
      tone: 'warning',
    }));
    const children = buildMechanismChildren(
      node,
      mechanism,
      this.deps.settings().showExternalFlags,
    );
    if (children.length === 0 && warnings.length === 0) {
      return [ { kind: 'message', text: this.deps.noItemsText(), tone: 'info' } ];
    }

    return [ ...warnings, ...children ];
  }

  private announceNewBlockers(nodes: readonly RepositoryNode[]): void {
    const current = new Set<string>();
    for (const node of nodes) {
      const keys = switchBlockerKeys(node.snapshot);
      for (const [ index, blocker ] of node.snapshot.switchBlockers.entries()) {
        const key = keys[index] ?? '';
        current.add(key);
        if (!this.knownBlockers.has(key)) {
          this.deps.notifySwitchBlocked(
            this.deps.switchBlockedText(blocker.branch, blocker.paths.join(', ')),
          );
        }
      }
    }
    this.knownBlockers = current;
  }

  private async buildRepositoryNode(context: RepositoryContext): Promise<RepositoryNode> {
    const snapshot = await this.deps.inspect.execute(context);

    return { kind: 'repository', context, snapshot };
  }
}
