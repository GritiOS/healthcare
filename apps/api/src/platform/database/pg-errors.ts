export const PG = {
  UNIQUE_VIOLATION: '23505',
  FOREIGN_KEY_VIOLATION: '23503',
  CHECK_VIOLATION: '23514',
  INSUFFICIENT_PRIVILEGE: '42501',
  RAISE_EXCEPTION: 'P0001',
} as const;

export interface PgError extends Error {
  code: string;
  constraint?: string;
  hint?: string;
}

export function isPgError(err: unknown, code?: string): err is PgError {
  const e = (err as { cause?: unknown })?.cause ?? err;
  if (typeof e !== 'object' || e === null || typeof (e as PgError).code !== 'string') return false;
  return code === undefined || (e as PgError).code === code;
}

/** Drizzle wraps driver errors; returns the underlying pg error if present. */
export function unwrapPgError(err: unknown): PgError | undefined {
  const e = (err as { cause?: unknown })?.cause ?? err;
  return isPgError(e) ? (e as PgError) : undefined;
}
