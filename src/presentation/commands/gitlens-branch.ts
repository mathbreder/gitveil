import * as vscode from 'vscode';

import { type RepositoryNode } from '../tree/tree-model';

import { CASE_INSENSITIVE, type CommandDeps, notifyError, notifyInfo } from './command-context';
import { type BranchTarget, branchTargetFromNode } from './gitlens-branch-target';
import { runProtectedOperation } from './protected-commands';
import { registerCommand } from './register-command';

const normalizePath = (path: string): string => {
  const slashes = path.replace(/\\/g, '/').replace(/\/+$/, '');

  return CASE_INSENSITIVE ? slashes.toLowerCase() : slashes;
};

const checkoutFromGitLens = async (deps: CommandDeps, node: unknown): Promise<void> => {
  const target: BranchTarget | undefined = branchTargetFromNode(node);
  if (target === undefined) {
    deps.log('GitLens checkout: the selected item does not have the expected branch shape.');
    notifyError(
      vscode.l10n.t(
        'Could not read the branch from this GitLens item. GitLens may have changed its structure.',
      ),
    );

    return;
  }
  if (target.remote) {
    notifyError(
      vscode.l10n.t('Remote branches are not supported yet. Create a local branch first.'),
    );

    return;
  }
  if (target.current) {
    notifyInfo(deps, vscode.l10n.t('This branch is already checked out.'));

    return;
  }
  const findRepository = (): RepositoryNode | undefined =>
    deps.tree
      .repositoryNodes()
      .find((candidate) =>
        normalizePath(candidate.context.root) === normalizePath(target.repoPath));
  let repository = findRepository();
  if (repository === undefined) {
    await deps.tree.refresh();
    repository = findRepository();
  }
  if (repository === undefined) {
    deps.log(`GitLens checkout: no GitVeil repository matches ${target.repoPath}.`);
    notifyError(vscode.l10n.t('No Git repository was found in this workspace.'));

    return;
  }
  deps.log(`GitLens checkout: protected switch to ${target.branch} in ${target.repoPath}.`);
  await runProtectedOperation(deps, repository.context, {
    kind: 'switch-branch',
    branch: target.branch,
  });
};

export const registerGitLensBranchCommand = (
  context: vscode.ExtensionContext,
  deps: CommandDeps,
): void => {
  registerCommand(context, 'gitveil.checkoutBranch', (...args) =>
    checkoutFromGitLens(deps, args[0]));
};
