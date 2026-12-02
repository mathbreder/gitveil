import { type FilterMechanism, requiresTrackedFile } from '../../domain/filter-entry';
import { type FilterTarget } from '../../domain/filter-target';
import { err, ok, type Result } from '../../domain/result';
import { type GitInspectionPort } from '../ports/git';
import { type RepositoryContext } from '../types';

import { type UseCaseFailure, useCaseFailure } from './failures';

export const ensureEligible = async (
  inspection: GitInspectionPort,
  context: RepositoryContext,
  target: FilterTarget,
  mechanism: FilterMechanism,
): Promise<Result<void, UseCaseFailure>> => {
  if (!requiresTrackedFile(mechanism) || target.kind !== 'file') {
    return ok(undefined);
  }
  const flags = await inspection.readIndexFlags(context.root, [ target.path ]);
  if (!flags.has(target.path)) {
    return err(useCaseFailure('not-tracked', target.path));
  }

  return ok(undefined);
};
