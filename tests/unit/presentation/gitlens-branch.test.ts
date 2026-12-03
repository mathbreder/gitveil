import { describe, expect, it } from 'vitest';

import { branchTargetFromNode } from '../../../src/presentation/commands/gitlens-branch-target';

describe('branchTargetFromNode', () => {
  it('reads the local branch name and repository from a GitLens branch node', () => {
    const node = { branch: { refName: 'feature/auth', repoPath: '/repo', current: false, remote: false } };

    expect(branchTargetFromNode(node)).toEqual({
      branch: 'feature/auth',
      repoPath: '/repo',
      current: false,
      remote: false,
    });
  });

  it('strips the refs/heads prefix that GitLens uses for local branch references', () => {
    const node = {
      branch: { refName: 'refs/heads/feature/auth', repoPath: '/repo', current: false, remote: false },
    };

    expect(branchTargetFromNode(node)?.branch).toBe('feature/auth');
  });

  it('marks the branch that is already checked out', () => {
    const node = { branch: { refName: 'main', repoPath: '/repo', current: true, remote: false } };

    expect(branchTargetFromNode(node)?.current).toBe(true);
  });

  it('returns undefined when the item does not have the expected shape', () => {
    expect(branchTargetFromNode({})).toBeUndefined();
    expect(branchTargetFromNode({ branch: { refName: 'main' } })).toBeUndefined();
    expect(branchTargetFromNode(undefined)).toBeUndefined();
    expect(branchTargetFromNode('feature/auth')).toBeUndefined();
  });
});
