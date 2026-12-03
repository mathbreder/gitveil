import * as vscode from 'vscode';

import { type RepositoryContext } from '../../application/types';
import { type HideOutcome, type HideTarget } from '../../application/usecases/hide-file';
import { type InspectedEntry } from '../../application/usecases/inspect-repository';
import { type FilterMechanism, SELECTABLE_MECHANISMS } from '../../domain/filter-entry';
import {
  createDirectoryTarget,
  createFileTarget,
  createPatternTarget,
  type FilterTarget,
  isInsideDirectory,
  targetKey,
  targetLabel,
} from '../../domain/filter-target';
import { useCaseFailureMessage } from '../shared/messages';
import { mechanismTitle, mechanismTooltip } from '../tree/tree-items';
import { type EntryNode } from '../tree/tree-model';
import { entryStatusPresentation, statusDescription } from '../tree/tree-status';

import {
  absolutePathOf,
  type CommandDeps,
  isEntryNode,
  notifyError,
  notifyInfo,
  pickRepository,
  refreshAfterChange,
  resolveArguments,
} from './command-context';
import { registerCommand } from './register-command';

type EntryReference = {
  readonly context: RepositoryContext;
  readonly inspected: InspectedEntry;
};

type HideResult =
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'hidden' }
  | { readonly kind: 'info'; readonly message: string };

const entryFor = (
  deps: CommandDeps,
  context: RepositoryContext,
  target: FilterTarget,
): InspectedEntry | undefined => {
  const node = deps.tree.findRepository(context);
  const key = targetKey(target);

  return node?.snapshot.entries.find((item) => targetKey(item.entry.target) === key);
};

const resolveEntry = (deps: CommandDeps, args: readonly unknown[]): Promise<EntryReference[]> => {
  const direct = args.filter(isEntryNode);
  if (direct.length > 0) {
    return Promise.resolve(
      direct.map((node: EntryNode) => ({ context: node.context, inspected: node.inspected })),
    );
  }

  return resolveArguments(deps, args).then((resolution) =>
    resolution.targets.flatMap((item): EntryReference[] => {
      const inspected = entryFor(deps, item.context, item.target);

      return inspected === undefined ? [] : [ { context: item.context, inspected } ];
    }));
};

const refreshTree = (deps: CommandDeps): Promise<void> => refreshAfterChange(deps);

const reportFailure = (message: string): void => {
  notifyError(message);
};

export const addToMechanism = async (
  deps: CommandDeps,
  mechanism: FilterMechanism,
  args: readonly unknown[],
): Promise<void> => {
  const resolution = await resolveArguments(deps, args);
  if (resolution.targets.length === 0) {
    reportFailure(
      resolution.outsideRepositories > 0
        ? vscode.l10n.t('The selected item is outside any Git repository in this workspace.')
        : vscode.l10n.t('No valid file was selected.'),
    );

    return;
  }
  const failures: string[] = [];
  let added = 0;
  for (const item of resolution.targets) {
    const outcome = await deps.services.addFilter.execute({
      context: item.context,
      target: item.target,
      mechanism,
    });
    if (outcome.ok) {
      added += 1;
      if (outcome.value.failure !== undefined) {
        failures.push(
          vscode.l10n.t(
            '"{0}" was registered but could not be applied: {1}',
            targetLabel(item.target),
            outcome.value.failure,
          ),
        );
      }
    } else {
      failures.push(useCaseFailureMessage(outcome.error));
    }
  }
  if (added > 0) {
    notifyInfo(
      deps,
      vscode.l10n.t('{0} item(s) registered in {1}.', added, mechanismTitle(mechanism)),
    );
  }
  for (const failure of failures) {
    reportFailure(failure);
  }
  await refreshTree(deps);
};

const chooseMechanism = async (
  deps: CommandDeps,
  exclude: FilterMechanism | undefined,
  placeholder: string,
): Promise<FilterMechanism | undefined> => {
  const defaultMechanism = deps.settings().defaultFilterType;
  const items = SELECTABLE_MECHANISMS
    .filter((mechanism) => mechanism !== exclude)
    .map((mechanism) => ({
      label: mechanismTitle(mechanism),
      ...(mechanism === defaultMechanism ? { description: vscode.l10n.t('default') } : {}),
      detail: mechanismTooltip(mechanism),
      mechanism,
    }));
  const picked = await vscode.window.showQuickPick(items, { placeHolder: placeholder });

  return picked?.mechanism;
};

const parseTypedTarget = (value: string): FilterTarget | undefined => {
  const isDirectory = value.endsWith('/') || value.endsWith('\\');
  if (isDirectory) {
    const directory = createDirectoryTarget(value);

    return directory.ok ? directory.value : undefined;
  }
  const file = createFileTarget(value);

  return file.ok ? file.value : undefined;
};

const asHideTarget = (target: FilterTarget): HideTarget | undefined =>
  target.kind === 'pattern' ? undefined : target;

type UnstageIntent = 'hide' | 'resume';

const confirmUnstage = async (
  label: string,
  paths: readonly string[],
  intent: UnstageIntent,
): Promise<boolean> => {
  const hideMessage = vscode.l10n.t(
    '"{0}" has staged changes ({1} file(s): {2}). Remove them from the staging area and hide it? File contents stay unchanged.',
    label,
    paths.length,
    paths.slice(0, 5).join(', '),
  );
  const resumeMessage = vscode.l10n.t(
    '"{0}" has staged changes ({1} file(s): {2}). Remove them from the staging area and resume hiding it? File contents stay unchanged.',
    label,
    paths.length,
    paths.slice(0, 5).join(', '),
  );
  const unstageAndApply = intent === 'hide'
    ? vscode.l10n.t('Unstage and hide')
    : vscode.l10n.t('Unstage and resume');
  const choice = await vscode.window.showWarningMessage(
    intent === 'hide' ? hideMessage : resumeMessage,
    { modal: true },
    unstageAndApply,
  );

  return choice === unstageAndApply;
};

const refusedResult = (label: string, reason: 'conflict' | 'ignored'): HideResult =>
  reason === 'ignored'
    ? { kind: 'info', message: vscode.l10n.t('"{0}" is already ignored by .gitignore.', label) }
    : {
      kind: 'failed',
      message: vscode.l10n.t('Resolve the merge conflict in "{0}" before hiding it.', label),
    };

const toHideResult = (label: string, outcome: HideOutcome): HideResult => {
  switch (outcome.kind) {
    case 'hidden':
      return { kind: 'hidden' };
    case 'already-hidden':
      return { kind: 'info', message: vscode.l10n.t('"{0}" is already hidden.', label) };
    case 'covered':
      return {
        kind: 'info',
        message: vscode.l10n.t('"{0}" is already hidden by the folder "{1}".', label, outcome.by),
      };
    case 'refused':
      return refusedResult(label, outcome.reason);
    case 'git-failed':
      return {
        kind: 'failed',
        message: vscode.l10n.t('Could not unstage "{0}": {1}', label, outcome.detail),
      };
    case 'not-applied':
      return {
        kind: 'failed',
        message: vscode.l10n.t(
          '"{0}" was registered but could not be applied: {1}',
          label,
          outcome.detail,
        ),
      };
    case 'use-case-failed':
      return { kind: 'failed', message: useCaseFailureMessage(outcome.failure) };
    case 'needs-confirmation':
      return {
        kind: 'failed',
        message: vscode.l10n.t('"{0}" could not be hidden. Try again.', label),
      };
  }
};

const hideOne = async (
  deps: CommandDeps,
  context: RepositoryContext,
  target: FilterTarget,
): Promise<HideResult> => {
  const hideTarget = asHideTarget(target);
  if (hideTarget === undefined) {
    return {
      kind: 'failed',
      message: vscode.l10n.t('Patterns are not hidden here. Use "Add Exclude Pattern".'),
    };
  }
  const label = targetLabel(hideTarget);
  const first = await deps.services.hideFile.hide(context, hideTarget, { confirmUnstage: false });
  if (first.kind !== 'needs-confirmation') {
    return toHideResult(label, first);
  }
  if (!(await confirmUnstage(label, first.paths, 'hide'))) {
    return { kind: 'info', message: vscode.l10n.t('"{0}" was not changed.', label) };
  }

  return toHideResult(
    label,
    await deps.services.hideFile.hide(context, hideTarget, { confirmUnstage: true }),
  );
};

const reportHideResults = async (
  deps: CommandDeps,
  results: readonly HideResult[],
): Promise<void> => {
  const hidden = results.filter((result) => result.kind === 'hidden').length;
  if (hidden > 0) {
    notifyInfo(deps, vscode.l10n.t('{0} item(s) hidden. Files were not changed.', hidden));
  }
  for (const result of results) {
    if (result.kind === 'info') {
      notifyInfo(deps, result.message);
    } else if (result.kind === 'failed') {
      reportFailure(result.message);
    }
  }
  await refreshTree(deps);
};

const hideTargets = async (deps: CommandDeps, args: readonly unknown[]): Promise<void> => {
  const resolution = await resolveArguments(deps, args);
  if (resolution.targets.length === 0) {
    reportFailure(
      resolution.outsideRepositories > 0
        ? vscode.l10n.t('The selected item is outside any Git repository in this workspace.')
        : vscode.l10n.t('No valid file was selected.'),
    );

    return;
  }
  const results: HideResult[] = [];
  for (const item of resolution.targets) {
    results.push(await hideOne(deps, item.context, item.target));
  }
  await reportHideResults(deps, results);
};

const hideTypedPath = async (deps: CommandDeps): Promise<void> => {
  const context = await pickRepository(deps, vscode.l10n.t('Choose the repository'));
  if (context === undefined) {
    reportFailure(vscode.l10n.t('No Git repository was found in this workspace.'));

    return;
  }
  const relative = await vscode.window.showInputBox({
    prompt: vscode.l10n.t(
      'Path relative to the repository root. End with / to hide a directory.',
    ),
    placeHolder: 'src/generated/output.json',
    validateInput: (value) =>
      parseTypedTarget(value) === undefined ? vscode.l10n.t('Invalid path.') : undefined,
  });
  if (relative === undefined) {
    return;
  }
  const target = parseTypedTarget(relative);
  if (target === undefined) {
    reportFailure(vscode.l10n.t('Invalid path.'));

    return;
  }
  await reportHideResults(deps, [ await hideOne(deps, context, target) ]);
};

export const hideFiles = async (deps: CommandDeps, args: readonly unknown[]): Promise<void> => {
  if (args.length > 0) {
    await hideTargets(deps, args);

    return;
  }
  const source = await vscode.window.showQuickPick(
    [
      { label: vscode.l10n.t('$(folder-opened) Choose files or folders…'), id: 'pick' },
      { label: vscode.l10n.t('$(edit) Type a relative path…'), id: 'type' },
    ],
    { placeHolder: vscode.l10n.t('How do you want to select the items?') },
  );
  if (source === undefined) {
    return;
  }
  if (source.id === 'type') {
    await hideTypedPath(deps);

    return;
  }
  const repositories = deps.tree.repositoryNodes();
  const defaultUri =
    repositories[0] === undefined ? undefined : vscode.Uri.file(repositories[0].context.root);
  const uris = await vscode.window.showOpenDialog({
    canSelectMany: true,
    canSelectFiles: true,
    canSelectFolders: true,
    openLabel: vscode.l10n.t('Hide with GitVeil'),
    ...(defaultUri === undefined ? {} : { defaultUri }),
  });
  if (uris !== undefined) {
    await hideTargets(deps, [ uris ]);
  }
};

export const addPattern = async (deps: CommandDeps): Promise<void> => {
  const context = await pickRepository(deps, vscode.l10n.t('Choose the repository'));
  if (context === undefined) {
    reportFailure(vscode.l10n.t('No Git repository was found in this workspace.'));

    return;
  }
  const pattern = await vscode.window.showInputBox({
    prompt: vscode.l10n.t(
      'Git ignore pattern (for example: *.log or build/**). Exclude only ignores untracked files.',
    ),
    placeHolder: '*.local.json',
    validateInput: (value) =>
      createPatternTarget(value).ok ? undefined : vscode.l10n.t('Invalid pattern.'),
  });
  if (pattern === undefined) {
    return;
  }
  const target = createPatternTarget(pattern);
  if (!target.ok) {
    reportFailure(vscode.l10n.t('Invalid pattern.'));

    return;
  }
  const outcome = await deps.services.addFilter.execute({
    context,
    target: target.value,
    mechanism: 'exclude',
  });
  if (outcome.ok) {
    notifyInfo(
      deps,
      vscode.l10n.t('Pattern "{0}" registered in {1}.', pattern, mechanismTitle('exclude')),
    );
  } else {
    reportFailure(useCaseFailureMessage(outcome.error));
  }
  await refreshTree(deps);
};

const revealInsideDirectory = async (
  deps: CommandDeps,
  args: readonly unknown[],
): Promise<boolean> => {
  const resolution = await resolveArguments(deps, args);
  const directories = deps.tree.repositoryNodes().flatMap((node) =>
    node.snapshot.entries.flatMap(({ entry }) =>
      entry.target.kind === 'directory'
        ? [ { root: node.context.root, directory: entry.target.path, entryId: entry.id } ]
        : []));
  let matched = false;
  let revealed = 0;
  for (const item of resolution.targets) {
    if (item.target.kind !== 'file') {
      continue;
    }
    const path = item.target.path;
    const cover = directories.find(
      (candidate) =>
        candidate.root === item.context.root && isInsideDirectory(candidate.directory, path),
    );
    if (cover === undefined) {
      continue;
    }
    matched = true;
    const outcome = await deps.services.revealWithinDirectory.execute({
      context: item.context,
      entryId: cover.entryId,
      path,
    });
    if (outcome.ok) {
      revealed += 1;
    } else {
      reportFailure(useCaseFailureMessage(outcome.error));
    }
  }
  if (revealed > 0) {
    notifyInfo(deps, vscode.l10n.t('{0} item(s) revealed. Files were not changed.', revealed));
    await refreshTree(deps);
  }

  return matched;
};

export const revealFile = async (deps: CommandDeps, args: readonly unknown[]): Promise<void> => {
  const references = await resolveEntry(deps, args);
  if (references.length === 0) {
    if (!(await revealInsideDirectory(deps, args))) {
      reportFailure(vscode.l10n.t('The selected item is not hidden by GitVeil.'));
    }

    return;
  }
  for (const reference of references) {
    const outcome = await deps.services.removeFilter.execute({
      context: reference.context,
      entryId: reference.inspected.entry.id,
    });
    if (!outcome.ok) {
      reportFailure(useCaseFailureMessage(outcome.error));
    }
  }
  notifyInfo(
    deps,
    vscode.l10n.t('{0} item(s) revealed. Files were not changed.', references.length),
  );
  await refreshTree(deps);
};

export const revealAll = async (deps: CommandDeps): Promise<void> => {
  await deps.tree.refresh();
  const nodes = deps.tree.repositoryNodes();
  const total = nodes.reduce((sum, node) => sum + node.snapshot.entries.length, 0);
  if (total === 0) {
    notifyInfo(deps, vscode.l10n.t('There are no hidden files.'));

    return;
  }
  const reveal = vscode.l10n.t('Reveal all');
  const choice = await vscode.window.showWarningMessage(
    vscode.l10n.t(
      'Reveal all {0} hidden file(s)? GitVeil removes only its own rules and flags. No file content is changed.',
      total,
    ),
    { modal: true },
    reveal,
  );
  if (choice !== reveal) {
    return;
  }
  for (const node of nodes) {
    for (const item of node.snapshot.entries) {
      const outcome = await deps.services.removeFilter.execute({
        context: node.context,
        entryId: item.entry.id,
      });
      if (!outcome.ok) {
        reportFailure(useCaseFailureMessage(outcome.error));
      }
    }
  }
  notifyInfo(deps, vscode.l10n.t('{0} hidden file(s) revealed. Files were not changed.', total));
  await refreshTree(deps);
};

export const changeFilterType = async (
  deps: CommandDeps,
  args: readonly unknown[],
): Promise<void> => {
  const [ reference ] = await resolveEntry(deps, args);
  if (reference === undefined) {
    reportFailure(vscode.l10n.t('The selected item is not hidden by GitVeil.'));

    return;
  }
  const mechanism = await chooseMechanism(
    deps,
    reference.inspected.entry.mechanism,
    vscode.l10n.t('New filter mechanism'),
  );
  if (mechanism === undefined) {
    return;
  }
  const outcome = await deps.services.changeFilterType.execute({
    context: reference.context,
    entryId: reference.inspected.entry.id,
    mechanism,
  });
  if (!outcome.ok) {
    reportFailure(useCaseFailureMessage(outcome.error));
  }
  await refreshTree(deps);
};

export const showFilterStatus = async (
  deps: CommandDeps,
  args: readonly unknown[],
): Promise<void> => {
  const [ reference ] = await resolveEntry(deps, args);
  if (reference === undefined) {
    reportFailure(vscode.l10n.t('The selected item is not hidden by GitVeil.'));

    return;
  }
  const presentation = entryStatusPresentation(
    reference.inspected.status,
    reference.inspected.managedByExtension,
  );
  const message = vscode.l10n.t(
    '{0}: {1}. Mechanism: {2}. Status: {3}.',
    targetLabel(reference.inspected.entry.target),
    statusDescription(reference.inspected.status),
    mechanismTitle(reference.inspected.entry.mechanism),
    presentation.label,
  );
  void vscode.window.showInformationMessage(message);
};

const resumeWithConfirmation = async (
  deps: CommandDeps,
  reference: { readonly context: RepositoryContext; readonly id: string; readonly label: string },
): Promise<void> => {
  const first = await deps.services.setEntrySuspended.execute(
    reference.context,
    reference.id,
    false,
  );
  if (!first.ok) {
    reportFailure(useCaseFailureMessage(first.error));

    return;
  }
  if (first.value.kind === 'changed') {
    return;
  }
  if (!(await confirmUnstage(reference.label, first.value.paths, 'resume'))) {
    notifyInfo(deps, vscode.l10n.t('"{0}" was not changed.', reference.label));

    return;
  }
  const confirmed = await deps.services.setEntrySuspended.execute(
    reference.context,
    reference.id,
    false,
    { confirmUnstage: true },
  );
  if (!confirmed.ok) {
    reportFailure(useCaseFailureMessage(confirmed.error));
  }
};

export const toggleItem = async (deps: CommandDeps, args: readonly unknown[]): Promise<void> => {
  const references = await resolveEntry(deps, args);
  for (const reference of references) {
    if (reference.inspected.entry.suspended) {
      await resumeWithConfirmation(deps, {
        context: reference.context,
        id: reference.inspected.entry.id,
        label: targetLabel(reference.inspected.entry.target),
      });
      continue;
    }
    const outcome = await deps.services.setEntrySuspended.execute(
      reference.context,
      reference.inspected.entry.id,
      true,
    );
    if (!outcome.ok) {
      reportFailure(useCaseFailureMessage(outcome.error));
    }
  }
  await refreshTree(deps);
};

const fileExists = async (uri: vscode.Uri): Promise<boolean> => {
  try {
    await vscode.workspace.fs.stat(uri);

    return true;
  } catch {
    return false;
  }
};

export const openFile = async (deps: CommandDeps, args: readonly unknown[]): Promise<void> => {
  const references = await resolveEntry(deps, args);
  const [ first ] = references;
  if (first?.inspected.entry.target.kind !== 'file') {
    reportFailure(vscode.l10n.t('Only hidden files can be opened.'));

    return;
  }
  const uri = vscode.Uri.file(absolutePathOf(first.context, first.inspected.entry.target.path));
  if (!(await fileExists(uri))) {
    reportFailure(vscode.l10n.t('The file does not exist in the working tree.'));

    return;
  }
  await vscode.window.showTextDocument(uri, { preview: true });
};

export const revealInExplorer = async (
  deps: CommandDeps,
  args: readonly unknown[],
): Promise<void> => {
  const [ first ] = await resolveEntry(deps, args);
  if (first?.inspected.entry.target.kind !== 'file') {
    reportFailure(vscode.l10n.t('Only hidden files can be revealed.'));

    return;
  }
  const uri = vscode.Uri.file(absolutePathOf(first.context, first.inspected.entry.target.path));
  await vscode.commands.executeCommand('revealFileInOS', uri);
};

export const registerFilterCommands = (
  context: vscode.ExtensionContext,
  deps: CommandDeps,
): void => {
  registerCommand(context, 'gitveil.hideFile', (...args) => hideFiles(deps, args));
  registerCommand(context, 'gitveil.addFiles', (...args) => hideFiles(deps, args));
  registerCommand(context, 'gitveil.revealFile', (...args) => revealFile(deps, args));
  registerCommand(context, 'gitveil.hideFolder', (...args) => hideFiles(deps, args));
  registerCommand(context, 'gitveil.revealFolder', (...args) => revealFile(deps, args));
  registerCommand(context, 'gitveil.revealAll', () => revealAll(deps));
  registerCommand(context, 'gitveil.addExcludePattern', () => addPattern(deps));
  registerCommand(context, 'gitveil.addToExclude', (...args) =>
    addToMechanism(deps, 'exclude', args));
  registerCommand(context, 'gitveil.addToSkipWorktree', (...args) =>
    addToMechanism(deps, 'skip-worktree', args));
  registerCommand(context, 'gitveil.removeFilter', (...args) => revealFile(deps, args));
  registerCommand(context, 'gitveil.changeFilterType', (...args) => changeFilterType(deps, args));
  registerCommand(context, 'gitveil.showFilterStatus', (...args) => showFilterStatus(deps, args));
  registerCommand(context, 'gitveil.toggleItem', (...args) => toggleItem(deps, args));
  registerCommand(context, 'gitveil.openFile', (...args) => openFile(deps, args));
  registerCommand(context, 'gitveil.revealInExplorer', (...args) => revealInExplorer(deps, args));
};
