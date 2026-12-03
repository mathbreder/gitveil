export type BranchTarget = {
  readonly branch: string;
  readonly repoPath: string;
  readonly current: boolean;
  readonly remote: boolean;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

export const branchTargetFromNode = (node: unknown): BranchTarget | undefined => {
  if (!isRecord(node) || !isRecord(node.branch)) {
    return undefined;
  }
  const { refName, repoPath, current, remote } = node.branch;
  if (typeof refName !== 'string' || typeof repoPath !== 'string') {
    return undefined;
  }

  return {
    branch: refName.replace(/^refs\/heads\//, ''),
    repoPath,
    current: current === true,
    remote: remote === true,
  };
};
