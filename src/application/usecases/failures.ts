import { type DomainErrorCode, type DomainFailure } from '../../domain/errors';
import { type GitFailure, type GitFailureCode } from '../types';

export type UseCaseFailureCode =
  | 'backup-failed'
  | 'conflicts-present'
  | 'listing-failed'
  | 'not-covered'
  | 'nothing-to-do'
  | 'operation-in-progress'
  | 'transaction-pending'
  | DomainErrorCode
  | GitFailureCode;

export type UseCaseFailure = {
  readonly code: UseCaseFailureCode;
  readonly detail: string;
};

export const fromDomain = (failure: DomainFailure): UseCaseFailure => ({
  code: failure.code,
  detail: failure.detail,
});

export const fromGit = (failure: GitFailure): UseCaseFailure => ({
  code: failure.code,
  detail: failure.message,
});

export const useCaseFailure = (code: UseCaseFailureCode, detail: string): UseCaseFailure => ({
  code,
  detail,
});
