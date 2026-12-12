// Postgres access for the real server (docs/tech/web.md 1.9).
import { Pool } from 'pg';
import type { QueryResultRow } from 'pg';

let pool: Pool | undefined;

// Opens the pool on first use, so importing this file needs no environment.
function getPool(): Pool {
  if (pool !== undefined) return pool;
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is not set');
  pool = new Pool({ connectionString });
  // An idle client's error is logged instead of crashing the process.
  pool.on('error', (error) => console.error('Postgres pool error', loggableError(error)));
  return pool;
}

/** Runs one parameterized query and answers its rows. Reads DATABASE_URL on first use. */
export async function query<R extends QueryResultRow>(
  text: string,
  values?: unknown[],
): Promise<R[]> {
  const result = await getPool().query<R>(text, values);
  return result.rows;
}

/** Ends the pool; the next query opens a new one and reads DATABASE_URL again. For tests. */
export async function closeDb(): Promise<void> {
  const open = pool;
  pool = undefined;
  await open?.end();
}

/** True for a Postgres unique violation (SQLSTATE 23505). */
export function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505';
}

/** True for a Postgres foreign-key violation (SQLSTATE 23503). */
export function isForeignKeyViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23503';
}

/** The name, code, message and stack of an error: never a pg error's `detail`, which can hold row values. */
export function loggableError(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { message: 'A value that is not an Error was thrown' };
  const code = 'code' in error ? error.code : undefined;
  return { name: error.name, code, message: error.message, stack: error.stack };
}
