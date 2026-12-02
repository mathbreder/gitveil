export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
export type Result<T, E> =
  { readonly ok: false; readonly error: E } | { readonly ok: true; readonly value: T };

export const err = <E>(error: E): Result<never, E> => ({ ok: false, error });
