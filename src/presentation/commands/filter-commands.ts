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
import {
  pathBasename,
  repositoryDisplayNames,
  repositoryIdentityKey,
  sameRepositoryRoot,
} from '../shared/repository-identity';
import { mechanismTitle, mechanismTooltip } from '../tree/tree-items';
import { type EntryNode } from '../tree/tree-model';
import { entryStatusPresentation, statusDescription } from '../tree/tree-status';

import {
  absolutePathOf,
  CASE_INSENSITIVE,
  type CommandDeps,
  ensureRepositoriesLoaded,
  isEntryNode,
  notifyError,
  notifyInfo,
  pickRepository,
  refreshAfterChange,
  type RejectedTarget,
  resolveArguments,
} from './command-context';
import { registerCommand } from './register-command';

type EntryReference = {
  readonly context: RepositoryContext;
  readonly inspected: InspectedEntry;
};

type HideResult =
  | { readonly kind: 'failed'; readonly label: string; readonly message: string }
  | { readonly kind: 'hidden'; readonly label: string; readonly root: string }
  | { readonly kind: 'info'; readonly label: string; readonly message: string };

type LabelQualifier = {
  readonly isMultiRepo: boolean;
  readonly format: (root: string, label: string) => string;
};

const createQualifier = (
  deps: CommandDeps,
  selectedRoots: readonly string[],
): LabelQualifier => {
  const caseInsensitive = deps.caseInsensitive ?? CASE_INSENSITIVE;
  const knownRoots = deps.tree.repositoryNodes().map((node) => node.context.root);
  const names = repositoryDisplayNames([ ...knownRoots, ...selectedRoots ], caseInsensitive);
  const isMultiRepo = names.size > 1;

  return {
    isMultiRepo,
    format: (root: string, label: string): string => {
      if (!isMultiRepo) {
        return label;
      }
      const key = repositoryIdentityKey(root, caseInsensitive);
      const repoName = names.get(key) ?? pathBasename(root);

      return `${repoName}: ${label}`;
    },
  };
};

export const formatRejectedTarget = (rejected: RejectedTarget): string => {
  switch (rejected.reason) {
    case 'outside-workspace':
      return vscode.l10n.t('"{0}" is outside the current workspace.', rejected.fsPath);
    case 'outside-repository':
      return vscode.l10n.t(
        '"{0}" is outside any Git repository in this workspace.',
        rejected.fsPath,
      );
    case 'removed-repository':
      return vscode.l10n.t(
        '"{0}" belongs to a repository that was removed from the workspace.',
        rejected.fsPath,
      );
    case 'ambiguous-owner':
      return vscode.l10n.t(
        '"{0}" could not be matched unambiguously to a single Git repository.',
        rejected.fsPath,
      );
    case 'invalid-target':
      return vscode.l10n.t('"{0}" is not a valid GitVeil target.', rejected.fsPath);
  }
};

const reportFailure = (message: string): void => {
  notifyError(message);
};

const reportRejected = (rejected: readonly RejectedTarget[]): void => {
  for (const item of rejected) {
    reportFailure(formatRejectedTarget(item));
  }
};

const refreshTree = (deps: CommandDeps, affectedRoots: readonly string[] = []): Promise<void> =>
  refreshAfterChange(deps, affectedRoots);

const entryFor = (
  deps: CommandDeps,
  context: RepositoryContext,
  target: FilterTarget,
): InspectedEntry | undefined => {
  const node = deps.tree.findRepository(context);
  const key = targetKey(target);

  return node?.snapshot.entries.find((item) => targetKey(item.entry.target) === key);
};

type UnmatchedEntryTarget = {
  readonly context: RepositoryContext;
  readonly target: FilterTarget;
};

type EntryResolutionBatch = {
  readonly references: readonly EntryReference[];
  readonly rejected: readonly RejectedTarget[];
  readonly unmatched: readonly UnmatchedEntryTarget[];
};

const resolveEntryBatch = async (
  deps: CommandDeps,
  args: readonly unknown[],
): Promise<EntryResolutionBatch> => {
  const direct = args.filter(isEntryNode);
  if (direct.length > 0) {
    return {
      references: direct.map((node: EntryNode) => ({
        context: node.context,
        inspected: node.inspected,
      })),
      rejected: [],
      unmatched: [],
    };
  }

  const resolution = await resolveArguments(deps, args);
  await ensureRepositoriesLoaded(deps);
  const references: EntryReference[] = [];
  const unmatched: UnmatchedEntryTarget[] = [];

  for (const item of resolution.targets) {
    const inspected = entryFor(deps, item.context, item.target);
    if (inspected === undefined) {
      unmatched.push({ context: item.context, target: item.target });
    } else {
      references.push({ context: item.context, inspected });
    }
  }

  return { references, rejected: resolution.rejected, unmatched };
};

const resolveEntry = async (
  deps: CommandDeps,
  args: readonly unknown[],
): Promise<EntryReference[]> => [ ...(await resolveEntryBatch(deps, args)).references ];

const reportAddBatch = async (
  deps: CommandDeps,
  mechanism: FilterMechanism,
  batch: {
    readonly addedLabels: readonly string[];
    readonly failures: readonly string[];
    readonly mutatedRoots: readonly string[];
  },
  options: { readonly qualifySummary: boolean; readonly hasRejections: boolean },
): Promise<void> => {
  if (batch.addedLabels.length > 0) {
    const partial =
      options.qualifySummary || batch.failures.length > 0 || options.hasRejections;
    notifyInfo(
      deps,
      partial
        ? vscode.l10n.t(
          '{0} item(s) registered in {1}: {2}.',
          batch.addedLabels.length,
          mechanismTitle(mechanism),
          batch.addedLabels.join(', '),
        )
        : vscode.l10n.t(
          '{0} item(s) registered in {1}.',
          batch.addedLabels.length,
          mechanismTitle(mechanism),
        ),
    );
  }
  for (const failure of batch.failures) {
    reportFailure(failure);
  }
  if (batch.mutatedRoots.length > 0) {
    await refreshTree(deps, batch.mutatedRoots);
  }
};

export const addToMechanism = async (
  deps: CommandDeps,
  mechanism: FilterMechanism,
  args: readonly unknown[],
): Promise<void> => {
  const resolution = await resolveArguments(deps, args);
  reportRejected(resolution.rejected);
  if (resolution.targets.length === 0) {
    if (resolution.rejected.length === 0) {
      reportFailure(vscode.l10n.t('No valid file was selected.'));
    }

    return;
  }

  const qualifier = createQualifier(
    deps,
    resolution.targets.map((item) => item.context.root),
  );
  const addedLabels: string[] = [];
  const failures: string[] = [];
  const mutatedRoots: string[] = [];

  for (const item of resolution.targets) {
    const label = qualifier.format(item.context.root, targetLabel(item.target));
    const outcome = await deps.services.addFilter.execute({
      context: item.context,
      target: item.target,
      mechanism,
    });
    if (!outcome.ok) {
      failures.push(`${label}: ${useCaseFailureMessage(outcome.error)}`);
      continue;
    }
    addedLabels.push(label);
    mutatedRoots.push(item.context.root);
    if (outcome.value.failure !== undefined) {
      failures.push(
        vscode.l10n.t(
          '"{0}" was registered but could not be applied: {1}',
          label,
          outcome.value.failure,
        ),
      );
    }
  }

  await reportAddBatch(
    deps,
    mechanism,
    { addedLabels, failures, mutatedRoots },
    { qualifySummary: qualifier.isMultiRepo, hasRejections: resolution.rejected.length > 0 },
  );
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

const refusedResult = (
  label: string,
  reason: 'conflict' | 'ignored',
): HideResult =>
  reason === 'ignored'
    ? {
      kind: 'info',
      label,
      message: vscode.l10n.t('"{0}" is already ignored by .gitignore.', label),
    }
    : {
      kind: 'failed',
      label,
      message: vscode.l10n.t('Resolve the merge conflict in "{0}" before hiding it.', label),
    };

const toHideResult = (
  root: string,
  label: string,
  outcome: HideOutcome,
): HideResult => {
  switch (outcome.kind) {
    case 'hidden':
      return { kind: 'hidden', label, root };
    case 'already-hidden':
      return {
        kind: 'info',
        label,
        message: vscode.l10n.t('"{0}" is already hidden.', label),
      };
    case 'covered':
      return {
        kind: 'info',
        label,
        message: vscode.l10n.t('"{0}" is already hidden by the folder "{1}".', label, outcome.by),
      };
    case 'refused':
      return refusedResult(label, outcome.reason);
    case 'git-failed':
      return {
        kind: 'failed',
        label,
        message: vscode.l10n.t('Could not unstage "{0}": {1}', label, outcome.detail),
      };
    case 'not-applied':
      return {
        kind: 'failed',
        label,
        message: vscode.l10n.t(
          '"{0}" was registered but could not be applied: {1}',
          label,
          outcome.detail,
        ),
      };
    case 'use-case-failed':
      return { kind: 'failed', label, message: `${label}: ${useCaseFailureMessage(outcome.failure)}` };
    case 'needs-confirmation':
      return {
        kind: 'failed',
        label,
        message: vscode.l10n.t('"{0}" could not be hidden. Try again.', label),
      };
  }
};

const hideOne = async (
  deps: CommandDeps,
  context: RepositoryContext,
  target: FilterTarget,
  qualifiedLabel: string,
): Promise<HideResult> => {
  const hideTarget = asHideTarget(target);
  if (hideTarget === undefined) {
    return {
      kind: 'failed',
      label: qualifiedLabel,
      message: vscode.l10n.t('Patterns are not hidden here. Use "Add Exclude Pattern".'),
    };
  }
  const first = await deps.services.hideFile.hide(context, hideTarget, { confirmUnstage: false });
  if (first.kind !== 'needs-confirmation') {
    return toHideResult(context.root, qualifiedLabel, first);
  }
  if (!(await confirmUnstage(qualifiedLabel, first.paths, 'hide'))) {
    return {
      kind: 'info',
      label: qualifiedLabel,
      message: vscode.l10n.t('"{0}" was not changed.', qualifiedLabel),
    };
  }

  return toHideResult(
    context.root,
    qualifiedLabel,
    await deps.services.hideFile.hide(context, hideTarget, { confirmUnstage: true }),
  );
};

const reportHideResults = async (
  deps: CommandDeps,
  results: readonly HideResult[],
  options: { readonly qualifySummary: boolean; readonly hasRejections: boolean },
): Promise<void> => {
  const hidden = results.filter((result) => result.kind === 'hidden');
  if (hidden.length > 0) {
    const partial =
      options.qualifySummary
      || options.hasRejections
      || hidden.length < results.length;
    notifyInfo(
      deps,
      partial
        ? vscode.l10n.t(
          '{0} item(s) hidden ({1}). Files were not changed.',
          hidden.length,
          hidden.map((item) => item.label).join(', '),
        )
        : vscode.l10n.t('{0} item(s) hidden. Files were not changed.', hidden.length),
    );
  }
  for (const result of results) {
    if (result.kind === 'info') {
      notifyInfo(deps, result.message);
    } else if (result.kind === 'failed') {
      reportFailure(result.message);
    }
  }
  const mutatedRoots = hidden.map((result) => result.root);
  if (mutatedRoots.length > 0) {
    await refreshTree(deps, mutatedRoots);
  }
};

const hideTargets = async (deps: CommandDeps, args: readonly unknown[]): Promise<void> => {
  const resolution = await resolveArguments(deps, args);
  reportRejected(resolution.rejected);
  if (resolution.targets.length === 0) {
    if (resolution.rejected.length === 0) {
      reportFailure(vscode.l10n.t('No valid file was selected.'));
    }

    return;
  }

  const qualifier = createQualifier(
    deps,
    resolution.targets.map((item) => item.context.root),
  );
  const results: HideResult[] = [];
  for (const item of resolution.targets) {
    const label = qualifier.format(item.context.root, targetLabel(item.target));
    results.push(await hideOne(deps, item.context, item.target, label));
  }
  await reportHideResults(deps, results, {
    qualifySummary: qualifier.isMultiRepo,
    hasRejections: resolution.rejected.length > 0,
  });
};

const validateTypedOwnership = async (
  deps: CommandDeps,
  pickedContext: RepositoryContext,
  target: HideTarget,
): Promise<undefined | { readonly context: RepositoryContext; readonly target: FilterTarget }> => {
  const caseInsensitive = deps.caseInsensitive ?? CASE_INSENSITIVE;
  const absPath = absolutePathOf(pickedContext, target.path);
  const resolution = await resolveArguments(deps, [ vscode.Uri.file(absPath) ]);
  reportRejected(resolution.rejected);
  if (resolution.rejected.length > 0) {
    return undefined;
  }

  const [ resolved ] = resolution.targets;
  if (resolved === undefined) {
    reportFailure(vscode.l10n.t('Invalid path.'));

    return undefined;
  }
  if (!sameRepositoryRoot(resolved.context.root, pickedContext.root, caseInsensitive)) {
    const names = repositoryDisplayNames(
      [ pickedContext.root, resolved.context.root ],
      caseInsensitive,
    );
    const pickedName =
      names.get(repositoryIdentityKey(pickedContext.root, caseInsensitive))
      ?? pathBasename(pickedContext.root);
    const actualName =
      names.get(repositoryIdentityKey(resolved.context.root, caseInsensitive))
      ?? pathBasename(resolved.context.root);
    reportFailure(
      vscode.l10n.t(
        '"{0}" belongs to another repository ({1}), not {2}.',
        targetLabel(target),
        actualName,
        pickedName,
      ),
    );

    return undefined;
  }

  if (target.kind === 'file' && resolved.target.kind === 'directory') {
    reportFailure(
      vscode.l10n.t(
        '"{0}" is a folder. End the path with / to hide a directory.',
        targetLabel(target),
      ),
    );

    return undefined;
  }

  return { context: resolved.context, target };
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
  const parsed = parseTypedTarget(relative);
  const hideTarget = parsed === undefined ? undefined : asHideTarget(parsed);
  if (hideTarget === undefined) {
    reportFailure(vscode.l10n.t('Invalid path.'));

    return;
  }

  const verified = await validateTypedOwnership(deps, context, hideTarget);
  if (verified === undefined) {
    return;
  }

  const qualifier = createQualifier(deps, [ verified.context.root ]);
  const label = qualifier.format(verified.context.root, targetLabel(verified.target));
  await reportHideResults(deps, [ await hideOne(deps, verified.context, verified.target, label) ], {
    qualifySummary: qualifier.isMultiRepo,
    hasRejections: false,
  });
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
    await refreshTree(deps, [ context.root ]);
  } else {
    reportFailure(useCaseFailureMessage(outcome.error));
  }
};

type RevealBatchOutcome = {
  readonly revealedLabels: string[];
  readonly failures: string[];
  readonly notHidden: string[];
  readonly mutatedRoots: string[];
};

const reportRevealBatch = async (
  deps: CommandDeps,
  outcome: RevealBatchOutcome,
  options: { readonly qualifySummary: boolean; readonly hasRejections: boolean },
): Promise<void> => {
  if (outcome.revealedLabels.length > 0) {
    const partial =
      options.qualifySummary
      || options.hasRejections
      || outcome.failures.length > 0
      || outcome.notHidden.length > 0;
    notifyInfo(
      deps,
      partial
        ? vscode.l10n.t(
          '{0} item(s) revealed ({1}). Files were not changed.',
          outcome.revealedLabels.length,
          outcome.revealedLabels.join(', '),
        )
        : vscode.l10n.t(
          '{0} item(s) revealed. Files were not changed.',
          outcome.revealedLabels.length,
        ),
    );
  }
  for (const failure of outcome.failures) {
    reportFailure(failure);
  }
  for (const message of outcome.notHidden) {
    reportFailure(message);
  }
  if (outcome.mutatedRoots.length > 0) {
    await refreshTree(deps, outcome.mutatedRoots);
  }
};

const revealDirectEntries = async (
  deps: CommandDeps,
  nodes: readonly EntryNode[],
): Promise<void> => {
  const qualifier = createQualifier(
    deps,
    nodes.map((node) => node.context.root),
  );
  const batch: RevealBatchOutcome = {
    revealedLabels: [],
    failures: [],
    notHidden: [],
    mutatedRoots: [],
  };

  for (const node of nodes) {
    const label = qualifier.format(node.context.root, targetLabel(node.inspected.entry.target));
    const outcome = await deps.services.removeFilter.execute({
      context: node.context,
      entryId: node.inspected.entry.id,
    });
    if (outcome.ok) {
      batch.revealedLabels.push(label);
      batch.mutatedRoots.push(node.context.root);
    } else {
      batch.failures.push(`${label}: ${useCaseFailureMessage(outcome.error)}`);
    }
  }

  await reportRevealBatch(deps, batch, {
    qualifySummary: qualifier.isMultiRepo,
    hasRejections: false,
  });
};

const revealResolvedTarget = async (
  deps: CommandDeps,
  context: RepositoryContext,
  target: FilterTarget,
  label: string,
  batch: RevealBatchOutcome,
): Promise<void> => {
  const direct = entryFor(deps, context, target);
  if (direct !== undefined) {
    const outcome = await deps.services.removeFilter.execute({
      context,
      entryId: direct.entry.id,
    });
    if (outcome.ok) {
      batch.revealedLabels.push(label);
      batch.mutatedRoots.push(context.root);
    } else {
      batch.failures.push(`${label}: ${useCaseFailureMessage(outcome.error)}`);
    }

    return;
  }

  if (target.kind === 'file') {
    const repoNode = deps.tree.findRepository(context);
    const cover = repoNode?.snapshot.entries.find(
      ({ entry }) =>
        entry.target.kind === 'directory' && isInsideDirectory(entry.target.path, target.path),
    );
    if (cover !== undefined) {
      const outcome = await deps.services.revealWithinDirectory.execute({
        context,
        entryId: cover.entry.id,
        path: target.path,
      });
      if (outcome.ok) {
        batch.revealedLabels.push(label);
        batch.mutatedRoots.push(context.root);
      } else {
        batch.failures.push(`${label}: ${useCaseFailureMessage(outcome.error)}`);
      }

      return;
    }
  }

  batch.notHidden.push(vscode.l10n.t('"{0}" is not hidden by GitVeil.', label));
};

export const revealFile = async (deps: CommandDeps, args: readonly unknown[]): Promise<void> => {
  const directNodes = args.filter(isEntryNode);
  if (directNodes.length > 0) {
    await revealDirectEntries(deps, directNodes);

    return;
  }

  const resolution = await resolveArguments(deps, args);
  reportRejected(resolution.rejected);
  if (resolution.targets.length === 0) {
    if (resolution.rejected.length === 0) {
      reportFailure(vscode.l10n.t('The selected item is not hidden by GitVeil.'));
    }

    return;
  }

  await ensureRepositoriesLoaded(deps);
  const qualifier = createQualifier(
    deps,
    resolution.targets.map((item) => item.context.root),
  );
  const batch: RevealBatchOutcome = {
    revealedLabels: [],
    failures: [],
    notHidden: [],
    mutatedRoots: [],
  };
  for (const item of resolution.targets) {
    const label = qualifier.format(item.context.root, targetLabel(item.target));
    await revealResolvedTarget(deps, item.context, item.target, label, batch);
  }

  await reportRevealBatch(deps, batch, {
    qualifySummary: qualifier.isMultiRepo,
    hasRejections: resolution.rejected.length > 0,
  });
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
  let revealedCount = 0;
  const mutatedRoots: string[] = [];
  for (const node of nodes) {
    for (const item of node.snapshot.entries) {
      const outcome = await deps.services.removeFilter.execute({
        context: node.context,
        entryId: item.entry.id,
      });
      if (outcome.ok) {
        revealedCount += 1;
        mutatedRoots.push(node.context.root);
      } else {
        reportFailure(useCaseFailureMessage(outcome.error));
      }
    }
  }
  if (revealedCount > 0) {
    notifyInfo(
      deps,
      vscode.l10n.t('{0} hidden file(s) revealed. Files were not changed.', revealedCount),
    );
  }
  if (mutatedRoots.length > 0) {
    await refreshTree(deps, mutatedRoots);
  }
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
  if (outcome.ok) {
    await refreshTree(deps, [ reference.context.root ]);
  } else {
    reportFailure(useCaseFailureMessage(outcome.error));
  }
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
): Promise<boolean> => {
  const first = await deps.services.setEntrySuspended.execute(
    reference.context,
    reference.id,
    false,
  );
  if (!first.ok) {
    reportFailure(`${reference.label}: ${useCaseFailureMessage(first.error)}`);

    return false;
  }
  if (first.value.kind === 'changed') {
    return true;
  }
  if (!(await confirmUnstage(reference.label, first.value.paths, 'resume'))) {
    notifyInfo(deps, vscode.l10n.t('"{0}" was not changed.', reference.label));

    return false;
  }
  const confirmed = await deps.services.setEntrySuspended.execute(
    reference.context,
    reference.id,
    false,
    { confirmUnstage: true },
  );
  if (!confirmed.ok) {
    reportFailure(`${reference.label}: ${useCaseFailureMessage(confirmed.error)}`);

    return false;
  }

  return true;
};

export const toggleItem = async (deps: CommandDeps, args: readonly unknown[]): Promise<void> => {
  const batch = await resolveEntryBatch(deps, args);
  reportRejected(batch.rejected);

  const qualifier = createQualifier(deps, [
    ...batch.references.map((reference) => reference.context.root),
    ...batch.unmatched.map((item) => item.context.root),
  ]);
  for (const item of batch.unmatched) {
    const label = qualifier.format(item.context.root, targetLabel(item.target));
    reportFailure(vscode.l10n.t('"{0}" is not hidden by GitVeil.', label));
  }

  if (batch.references.length === 0) {
    if (batch.rejected.length === 0 && batch.unmatched.length === 0) {
      reportFailure(vscode.l10n.t('The selected item is not hidden by GitVeil.'));
    }

    return;
  }
  const mutatedRoots: string[] = [];

  for (const reference of batch.references) {
    const label = qualifier.format(
      reference.context.root,
      targetLabel(reference.inspected.entry.target),
    );
    if (reference.inspected.entry.suspended) {
      if (
        await resumeWithConfirmation(deps, {
          context: reference.context,
          id: reference.inspected.entry.id,
          label,
        })
      ) {
        mutatedRoots.push(reference.context.root);
      }
      continue;
    }
    const outcome = await deps.services.setEntrySuspended.execute(
      reference.context,
      reference.inspected.entry.id,
      true,
    );
    if (outcome.ok) {
      mutatedRoots.push(reference.context.root);
    } else {
      reportFailure(`${label}: ${useCaseFailureMessage(outcome.error)}`);
    }
  }
  if (mutatedRoots.length > 0) {
    await refreshTree(deps, mutatedRoots);
  }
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
