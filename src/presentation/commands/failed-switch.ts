import * as vscode from 'vscode';

import { type SwitchBlocker } from '../../application/usecases/inspect-repository';
import { sameRepositoryRoot } from '../shared/repository-identity';

import { CASE_INSENSITIVE, type CommandDeps } from './command-context';
import { runProtectedOperation } from './protected-commands';

const pickBlockedBranch = async (
  blockers: readonly SwitchBlocker[],
): Promise<string | undefined> => {
  if (blockers.length === 1) {
    return blockers[0]?.branch;
  }
  const picked = await vscode.window.showQuickPick(
    blockers.map((blocker) => ({
      label: blocker.branch,
      description: blocker.paths.join(', '),
    })),
    { placeHolder: vscode.l10n.t('Choose the branch to switch to with GitVeil') },
  );

  return picked?.label;
};

export const offerProtectedSwitch = async (deps: CommandDeps, root: string): Promise<void> => {
  await deps.tree.refresh();
  const caseInsensitive = deps.caseInsensitive ?? CASE_INSENSITIVE;
  const node = deps.tree
    .repositoryNodes()
    .find((candidate) => sameRepositoryRoot(candidate.context.root, root, caseInsensitive));
  if (node === undefined) {
    deps.log(`Failed checkout in ${root}: repository not found in the tree after refresh.`);

    return;
  }
  const blockers = node.snapshot.switchBlockers;
  if (blockers.length === 0) {
    deps.log(`Failed checkout in ${root}: no GitVeil blockers found, nothing to offer.`);

    return;
  }
  if (!deps.settings().showNotifications) {
    deps.log(`Failed checkout in ${root}: ${blockers.length} blocker(s), but showNotifications is off.`);

    return;
  }
  deps.log(
    `Failed checkout in ${root}: offering protected switch to ${blockers.map((b) => b.branch).join(', ')}.`,
  );
  const retry = vscode.l10n.t('Switch with GitVeil');
  const choice = await vscode.window.showWarningMessage(
    vscode.l10n.t(
      'The branch switch failed. Local changes in files managed by GitVeil may be blocking it.',
    ),
    retry,
  );
  if (choice !== retry) {
    deps.log('Protected switch offer dismissed.');

    return;
  }
  const branch = await pickBlockedBranch(blockers);
  if (branch === undefined) {
    deps.log('Protected switch cancelled before choosing a branch.');

    return;
  }
  deps.log(`Running protected switch to ${branch}.`);
  await runProtectedOperation(deps, node.context, { kind: 'switch-branch', branch });
};
