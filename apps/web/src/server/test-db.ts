// The test Postgres setup shared by the integration tests (docs/tech/web.md 5).
import { fileURLToPath } from 'node:url';
import { runner } from 'node-pg-migrate';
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
