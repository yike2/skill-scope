// Postgres access for the real server (docs/tech/web.md 1.9). Stub: implemented in the feat commit.
import type { QueryResultRow } from 'pg';

/** Runs one parameterized query and answers its rows. Reads DATABASE_URL on first use. */
export async function query<R extends QueryResultRow>(
  text: string,
  values?: unknown[],
): Promise<R[]> {
  void text;
  void values;
  throw new Error('not implemented');
}

/** Ends the pool; the next query opens a new one and reads DATABASE_URL again. For tests. */
export async function closeDb(): Promise<void> {
  throw new Error('not implemented');
}

/** True for a Postgres unique violation (SQLSTATE 23505). */
export function isUniqueViolation(error: unknown): boolean {
  void error;
  throw new Error('not implemented');
}
