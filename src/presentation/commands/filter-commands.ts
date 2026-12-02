import * as vscode from 'vscode';

import { type RepositoryContext } from '../../application/types';
import { type InspectedEntry } from '../../application/usecases/inspect-repository';
import { FILTER_MECHANISMS, type FilterMechanism } from '../../domain/filter-entry';
import {
  createDirectoryTarget,
  createFileTarget,
  createPatternTarget,
  type FilterTarget,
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
  ensureRepositoriesLoaded,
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

const summarizeOutcome = (
  deps: CommandDeps,
  mechanism: FilterMechanism,
  added: number,
  failures: readonly string[],
): void => {
  if (added > 0) {
    notifyInfo(
      deps,
      vscode.l10n.t('{0} item(s) registered in {1}.', added, mechanismTitle(mechanism)),
    );
  }
  for (const failure of failures) {
    reportFailure(failure);
  }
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
  summarizeOutcome(deps, mechanism, added, failures);
  await refreshTree(deps);
};

const chooseMechanism = async (
  deps: CommandDeps,
  exclude: FilterMechanism | undefined,
  placeholder: string,
): Promise<FilterMechanism | undefined> => {
  const defaultMechanism = deps.settings().defaultFilterType;
  const items = FILTER_MECHANISMS.filter((mechanism) => mechanism !== exclude).map((mechanism) => ({
    label: mechanismTitle(mechanism),
    ...(mechanism === defaultMechanism ? { description: vscode.l10n.t('default') } : {}),
    detail: mechanismTooltip(mechanism),
    mechanism,
  }));
  const picked = await vscode.window.showQuickPick(items, { placeHolder: placeholder });

  return picked?.mechanism;
};

const parseTypedTarget = (value: string, mechanism: FilterMechanism): FilterTarget | undefined => {
  const isDirectory = value.endsWith('/') || value.endsWith('\\');
  if (isDirectory && mechanism === 'exclude') {
    const directory = createDirectoryTarget(value);

    return directory.ok ? directory.value : undefined;
  }
  const file = createFileTarget(value);

  return file.ok ? file.value : undefined;
};

const validateRelativeInput = (value: string, mechanism: FilterMechanism): string | undefined =>
  parseTypedTarget(value, mechanism) === undefined ? 'invalid' : undefined;

const addTypedPath = async (deps: CommandDeps, mechanism: FilterMechanism): Promise<void> => {
  const context = await pickRepository(deps, vscode.l10n.t('Choose the repository'));
  if (context === undefined) {
    reportFailure(vscode.l10n.t('No Git repository was found in this workspace.'));

    return;
  }
  const relative = await vscode.window.showInputBox({
    prompt: vscode.l10n.t(
      'Path relative to the repository root. End with / to target a directory (Exclude only).',
    ),
    placeHolder: 'src/generated/output.json',
    validateInput: (value) =>
      validateRelativeInput(value, mechanism) === undefined
        ? undefined
        : vscode.l10n.t('Invalid path.'),
  });
  if (relative === undefined) {
    return;
  }
  const target = parseTypedTarget(relative, mechanism);
  if (target === undefined) {
    reportFailure(vscode.l10n.t('Invalid path.'));

    return;
  }
  const outcome = await deps.services.addFilter.execute({ context, target, mechanism });
  if (outcome.ok) {
    notifyInfo(
      deps,
      vscode.l10n.t('"{0}" registered in {1}.', targetLabel(target), mechanismTitle(mechanism)),
    );
  } else {
    reportFailure(useCaseFailureMessage(outcome.error));
  }
  await refreshTree(deps);
};

export const addFiles = async (deps: CommandDeps): Promise<void> => {
  const mechanism = await chooseMechanism(
    deps,
    undefined,
    vscode.l10n.t('Choose the filter mechanism'),
  );
  if (mechanism === undefined) {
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
  if (source.id === 'pick') {
    const repositories = await ensureRepositoriesLoaded(deps);
    const defaultUri =
      repositories[0] === undefined ? undefined : vscode.Uri.file(repositories[0].context.root);
    const uris = await vscode.window.showOpenDialog({
      canSelectMany: true,
      canSelectFiles: true,
      canSelectFolders: mechanism === 'exclude',
      openLabel: vscode.l10n.t('Add to Git Local Filters'),
      ...(defaultUri === undefined ? {} : { defaultUri }),
    });
    if (uris !== undefined) {
      await addToMechanism(deps, mechanism, [ uris ]);
    }

    return;
  }
  await addTypedPath(deps, mechanism);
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

export const removeFilter = async (deps: CommandDeps, args: readonly unknown[]): Promise<void> => {
  const references = await resolveEntry(deps, args);
  if (references.length === 0) {
    reportFailure(vscode.l10n.t('The selected item is not registered in Git Local Filters.'));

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
    vscode.l10n.t(
      '{0} item(s) removed from Git Local Filters. Files were not changed.',
      references.length,
    ),
  );
  await refreshTree(deps);
};

export const changeFilterType = async (
  deps: CommandDeps,
  args: readonly unknown[],
): Promise<void> => {
  const [ reference ] = await resolveEntry(deps, args);
  if (reference === undefined) {
    reportFailure(vscode.l10n.t('The selected item is not registered in Git Local Filters.'));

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
    reportFailure(vscode.l10n.t('The selected item is not registered in Git Local Filters.'));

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

export const toggleItem = async (deps: CommandDeps, args: readonly unknown[]): Promise<void> => {
  const references = await resolveEntry(deps, args);
  for (const reference of references) {
    const suspended = !reference.inspected.entry.suspended;
    const outcome = await deps.services.setEntrySuspended.execute(
      reference.context,
      reference.inspected.entry.id,
      suspended,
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
    reportFailure(vscode.l10n.t('Only registered files can be opened.'));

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
    reportFailure(vscode.l10n.t('Only registered files can be revealed.'));

    return;
  }
  const uri = vscode.Uri.file(absolutePathOf(first.context, first.inspected.entry.target.path));
  await vscode.commands.executeCommand('revealFileInOS', uri);
};

export const registerFilterCommands = (
  context: vscode.ExtensionContext,
  deps: CommandDeps,
): void => {
  registerCommand(context, 'gitveil.addFiles', () => addFiles(deps));
  registerCommand(context, 'gitveil.addExcludePattern', () => addPattern(deps));
  registerCommand(context, 'gitveil.addToExclude', (...args) =>
    addToMechanism(deps, 'exclude', args));
  registerCommand(context, 'gitveil.addToSkipWorktree', (...args) =>
    addToMechanism(deps, 'skip-worktree', args));
  registerCommand(context, 'gitveil.addToAssumeUnchanged', (...args) =>
    addToMechanism(deps, 'assume-unchanged', args));
  registerCommand(context, 'gitveil.removeFilter', (...args) => removeFilter(deps, args));
  registerCommand(context, 'gitveil.changeFilterType', (...args) => changeFilterType(deps, args));
  registerCommand(context, 'gitveil.showFilterStatus', (...args) => showFilterStatus(deps, args));
  registerCommand(context, 'gitveil.toggleItem', (...args) => toggleItem(deps, args));
  registerCommand(context, 'gitveil.openFile', (...args) => openFile(deps, args));
  registerCommand(context, 'gitveil.revealInExplorer', (...args) => revealInExplorer(deps, args));
};
