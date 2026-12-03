import * as vscode from 'vscode';

import { type GitInspectionPort } from '../../application/ports/git';
import { type RepositoryContext } from '../../application/types';
import { type InspectRepositoryUseCase } from '../../application/usecases/inspect-repository';
import { type ReapplyDivergentUseCase } from '../../application/usecases/reapply-divergent';
import { FILTER_MECHANISMS } from '../../domain/filter-entry';
import { errorText } from '../shared/errors';
import { discoverRepositories } from '../shared/repository-discovery';
import { type GitVeilSettings } from '../shared/settings';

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
  readonly candidates: () => Promise<string[]>;
  readonly noRepositoriesText: () => string;
  readonly disabledText: () => string;
  readonly noItemsText: () => string;
  readonly switchBlockedText: (branch: string, paths: string) => string;
  readonly readFailedText: (root: string, detail: string) => string;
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
      return [ { kind: 'placeholder', text: vscode.l10n.t('Whole folder hidden by GitVeil') } ];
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

  constructor(private readonly deps: FiltersTreeDependencies) {
    this.onDidChangeTreeData = this.emitter.event;
  }

  public viewProvider(): vscode.TreeDataProvider<TreeNode> {
    return new HiddenFilesView(this);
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
        await this.deps.reapplyDivergent.execute(location);
        nodes.push(await this.buildRepositoryNode(location));
      } catch (error) {
        messages.push({
          kind: 'message',
          text: this.deps.readFailedText(location.root, errorText(error)),
          tone: 'error',
        });
      }
    }
    this.repositories = nodes;
    this.messages = messages;
    this.loaded = true;
    await this.deps.publishContext(nodes);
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

  public hiddenChildren(node: RepositoryNode): TreeNode[] {
    const warnings: TreeNode[] = FILTER_MECHANISMS.flatMap((mechanism) =>
      switchWarningsFor(node.snapshot, mechanism)).map((warning) => ({
      kind: 'message',
      text: this.deps.switchBlockedText(warning.branch, warning.paths.join(', ')),
      tone: 'warning',
    }));
    const children = buildHiddenChildren(node, this.deps.settings().showExternalFlags);
    if (children.length === 0 && warnings.length === 0) {
      return [ { kind: 'message', text: this.deps.noItemsText(), tone: 'info' } ];
    }

    return [ ...warnings, ...children ];
  }

  private async buildRepositoryNode(context: RepositoryContext): Promise<RepositoryNode> {
    const snapshot = await this.deps.inspect.execute(context);

    return { kind: 'repository', context, snapshot };
  }
}
