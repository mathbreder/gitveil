export const DOMAIN_ERROR_CODES = [
  'invalid-path',
  'invalid-pattern',
  'duplicate-entry',
  'entry-not-found',
  'unsupported-mechanism',
  'invalid-transition',
] as const;

export type DomainErrorCode = (typeof DOMAIN_ERROR_CODES)[number];

export type DomainFailure = {
  readonly code: DomainErrorCode;
  readonly detail: string;
};

export const domainFailure = (code: DomainErrorCode, detail: string): DomainFailure => ({
  code,
  detail,
});
