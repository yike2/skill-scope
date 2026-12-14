// The test Postgres setup shared by the integration tests (docs/tech/web.md 5).
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runner } from 'node-pg-migrate';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { closeDb } from './db.ts';

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations', import.meta.url));

if (!TEST_DATABASE_URL) {
  console.info(
    'TEST_DATABASE_URL is not set: skipping the Postgres integration tests ' +
      '(start one with `pnpm --filter @skill-scope/web test-db`).',
  );
}

/**
 * Narrows string | undefined for runner's databaseUrl and vi.stubEnv; only called inside a
 * skipIf block, so it never throws when the block runs.
 */
export function testDatabaseUrl(): string {
  if (!TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL is not set');
  return TEST_DATABASE_URL;
}

/**
 * The node-pg-migrate runner, up, over apps/web/migrations, with the advisory lock and no log;
 * into the test database, or the one given (a throwaway database).
 */
export function migrate(databaseUrl = testDatabaseUrl()): ReturnType<typeof runner> {
  return runner({
    databaseUrl,
    dir: MIGRATIONS_DIR,
    direction: 'up',
    migrationsTable: 'pgmigrations',
    advisoryLockMode: 'wait',
    log: () => {},
  });
}

/** Registers the CI test `<id>: TEST_DATABASE_URL is set in CI` (runs only when CI is set). */
export function testDatabaseInCi(id: string): void {
  it.runIf(process.env.CI)(`${id}: TEST_DATABASE_URL is set in CI`, () => {
    expect(TEST_DATABASE_URL).toBeTruthy();
  });
}

/**
 * beforeAll migrate, beforeEach stubEnv DATABASE_URL, afterAll closeDb: the setup of each
 * "against Postgres" block.
 */
export function usePostgres(): void {
  beforeAll(async () => {
    await migrate();
  });

  beforeEach(() => {
    vi.stubEnv('DATABASE_URL', testDatabaseUrl());
  });

  afterAll(async () => {
    await closeDb();
  });
}

/** A migrated database of its own, made for one test or block and dropped after it. */
export interface ThrowawayDatabase {
  name: string;
  url: string;
  /** Drops it with FORCE and throws when it is still there. */
  drop(): Promise<void>;
}

/** Runs `work` with an admin client on the test database, closed afterwards. */
async function asAdmin<T>(work: (admin: Client) => Promise<T>): Promise<T> {
  const admin = new Client({ connectionString: testDatabaseUrl() });
  await admin.connect();
  try {
    return await work(admin);
  } finally {
    await admin.end();
  }
}

/**
 * Creates `<prefix>_<16 random hex>` on the test Postgres and migrates it. The name is built from
 * a fixed prefix of lower-case letters and underscores and random bytes only, never from input.
 */
export async function createThrowawayDatabase(prefix: string): Promise<ThrowawayDatabase> {
  if (!/^[a-z_]+$/.test(prefix)) throw new Error('The prefix must be lower-case letters and _');
  const name = `${prefix}_${randomBytes(8).toString('hex')}`;
  await asAdmin((admin) => admin.query(`CREATE DATABASE "${name}"`));
  const url = new URL(testDatabaseUrl());
  url.pathname = `/${name}`;
  try {
    await migrate(url.toString());
  } catch (cause) {
    // No handle is returned, so drop it here or it is left behind.
    await asAdmin((admin) => admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`));
    throw cause;
  }
  return {
    name,
    url: url.toString(),
    drop: () =>
      asAdmin(async (admin) => {
        await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
        const left = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
        if (left.rows.length > 0) throw new Error(`The database ${name} was not dropped`);
      }),
  };
}
