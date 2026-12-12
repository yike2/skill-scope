import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import { runner } from 'node-pg-migrate';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDb, isUniqueViolation, loggableError, query } from './db.ts';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
// The exact message, so it can hold no URL.
const NOT_SET = /^DATABASE_URL is not set$/;
const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations', import.meta.url));

// Narrows string | undefined for runner's databaseUrl and vi.stubEnv; only called inside the
// skipIf block, so it never throws when the block runs.
function testDatabaseUrl(): string {
  if (!TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL is not set');
  return TEST_DATABASE_URL;
}

if (!TEST_DATABASE_URL) {
  console.info(
    'TEST_DATABASE_URL is not set: skipping the Postgres integration tests ' +
      '(start one with `pnpm --filter @skill-scope/web test-db`).',
  );
}

function migrate(): ReturnType<typeof runner> {
  return runner({
    databaseUrl: testDatabaseUrl(),
    dir: MIGRATIONS_DIR,
    direction: 'up',
    migrationsTable: 'pgmigrations',
    advisoryLockMode: 'wait',
    log: () => {},
  });
}

beforeEach(() => {
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it.runIf(process.env.CI)('DB-CI-01: TEST_DATABASE_URL is set in CI', () => {
  expect(TEST_DATABASE_URL).toBeTruthy();
});

describe('unit (no DB)', () => {
  beforeEach(async () => {
    vi.stubEnv('DATABASE_URL', '');
    await closeDb();
  });

  it('DB-U-02: query rejects with "DATABASE_URL is not set" when it is unset or empty', async () => {
    for (const value of [undefined, '']) {
      vi.stubEnv('DATABASE_URL', value);
      await closeDb();
      const rejection = query('SELECT 1');
      await expect(rejection).rejects.toBeInstanceOf(Error);
      await expect(rejection).rejects.toThrow(NOT_SET);
    }
  });

  it('DB-U-03: closeDb with no pool open resolves, twice in a row', async () => {
    await expect(closeDb()).resolves.toBeUndefined();
    await expect(closeDb()).resolves.toBeUndefined();
  });

  it('DB-U-04: isUniqueViolation is true only for SQLSTATE 23505', () => {
    const violation = Object.assign(new Error('duplicate key'), { code: '23505' });
    expect(isUniqueViolation({ code: '23505' })).toBe(true);
    expect(isUniqueViolation(violation)).toBe(true);
    expect(isUniqueViolation({ code: '23503' })).toBe(false);
    expect(isUniqueViolation({ code: '22021' })).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
    expect(isUniqueViolation(undefined)).toBe(false);
    expect(isUniqueViolation('23505')).toBe(false);
    expect(isUniqueViolation(new Error('no code'))).toBe(false);
  });

  it('DB-U-05: loggableError keeps only name, code, message and stack', () => {
    const detailEmail = `detail-${randomUUID()}@example.com`;
    const pgError = Object.assign(new Error('new row violates check constraint'), {
      code: '23514',
      detail: `Failing row contains (${detailEmail}).`,
      where: 'SQL statement',
      parameters: [detailEmail],
    });
    const result = loggableError(pgError);
    expect(Object.keys(result).sort()).toEqual(['code', 'message', 'name', 'stack']);
    expect(result).toEqual({
      name: pgError.name,
      code: '23514',
      message: pgError.message,
      stack: pgError.stack,
    });
    expect(inspect(result, { depth: null })).not.toContain(detailEmail);

    const thrownEmail = `thrown-${randomUUID()}@example.com`;
    for (const value of [`failed for ${thrownEmail}`, { email: thrownEmail }]) {
      const notAnError = loggableError(value);
      expect(notAnError).toEqual({ message: 'A value that is not an Error was thrown' });
      expect(inspect(notAnError, { depth: null })).not.toContain(thrownEmail);
    }
  });
});

describe.skipIf(!TEST_DATABASE_URL)('against Postgres', { timeout: 20_000 }, () => {
  beforeAll(async () => {
    await migrate();
  });

  beforeEach(() => {
    vi.stubEnv('DATABASE_URL', testDatabaseUrl());
  });

  afterAll(async () => {
    await closeDb();
  });

  async function insertUser(email = `db-${randomUUID()}@example.com`): Promise<string> {
    const id = randomUUID();
    await query(
      'INSERT INTO users (id, email, password_hash, created_at) VALUES ($1, $2, $3, now())',
      [id, email, 'not-a-real-hash'],
    );
    return id;
  }

  async function insertRuntime(userId: string): Promise<string> {
    const id = randomUUID();
    await query(
      'INSERT INTO runtimes (id, user_id, name, token_hash, created_at) VALUES ($1, $2, $3, $4, now())',
      [id, userId, 'test runtime', randomUUID()],
    );
    return id;
  }

  function insertRequest(userId: string, runtimeId: string, status: string): Promise<unknown[]> {
    return query(
      'INSERT INTO grading_requests (id, user_id, runtime_id, status, options, created_at) ' +
        'VALUES ($1, $2, $3, $4, $5, now())',
      [randomUUID(), userId, runtimeId, status, '{}'],
    );
  }

  async function rejection(promise: Promise<unknown>): Promise<unknown> {
    try {
      await promise;
    } catch (error) {
      return error;
    }
    throw new Error('expected the query to reject');
  }

  async function tableExists(name: string): Promise<boolean> {
    const rows = await query<{ found: string | null }>('SELECT to_regclass($1)::text AS found', [
      name,
    ]);
    return rows[0]?.found !== null && rows[0]?.found !== undefined;
  }

  it('DB-I-01: running the migration again answers [] and records it once', async () => {
    expect(await migrate()).toEqual([]);
    const rows = await query<{ name: string }>('SELECT name FROM pgmigrations');
    expect(rows.filter((row) => row.name.endsWith('_initial-schema'))).toHaveLength(1);
  });

  it('DB-I-02: the four tables of 1.9 exist', async () => {
    for (const table of ['users', 'runtimes', 'grading_requests', 'grade_outputs']) {
      expect(await tableExists(table), table).toBe(true);
    }
  });

  it('DB-I-03: users.email is unique', async () => {
    const email = `db-i-03-${randomUUID()}@example.com`;
    await insertUser(email);
    const error = await rejection(insertUser(email));
    expect(isUniqueViolation(error)).toBe(true);
  });

  it('DB-I-04: one_open_request_per_runtime refuses a second open request on a Runtime', async () => {
    const userId = await insertUser();
    const runtimeId = await insertRuntime(userId);
    await insertRequest(userId, runtimeId, 'waiting');
    expect(isUniqueViolation(await rejection(insertRequest(userId, runtimeId, 'waiting')))).toBe(
      true,
    );
    expect(isUniqueViolation(await rejection(insertRequest(userId, runtimeId, 'running')))).toBe(
      true,
    );
  });

  it('DB-I-05: closed requests and other Runtimes are not held back by the partial index', async () => {
    const userId = await insertUser();
    const first = await insertRuntime(userId);
    const second = await insertRuntime(userId);
    await insertRequest(userId, first, 'done');
    await insertRequest(userId, first, 'failed');
    await insertRequest(userId, first, 'waiting');
    await insertRequest(userId, second, 'waiting');
    const rows = await query<{ runtime_id: string; status: string }>(
      'SELECT runtime_id, status FROM grading_requests WHERE user_id = $1',
      [userId],
    );
    expect(rows).toHaveLength(4);
    expect(rows.filter((row) => row.runtime_id === second)).toEqual([
      { runtime_id: second, status: 'waiting' },
    ]);
  });

  it('DB-I-06: query passes values as parameters, never as SQL', async () => {
    const email = `x'; DROP TABLE users; --${randomUUID()}@example.com`;
    const id = await insertUser(email);
    const rows = await query<{ id: string; email: string }>(
      'SELECT id, email FROM users WHERE email = $1',
      [email],
    );
    expect(rows).toEqual([{ id, email }]);
    expect(await tableExists('users')).toBe(true);
  });

  it('DB-I-07: closeDb reopens the pool and reads DATABASE_URL again', async () => {
    expect(await query<{ n: number }>('SELECT 1 AS n')).toEqual([{ n: 1 }]);
    await closeDb();
    expect(await query<{ n: number }>('SELECT 1 AS n')).toEqual([{ n: 1 }]);
    await closeDb();
    vi.stubEnv('DATABASE_URL', '');
    await expect(query('SELECT 1 AS n')).rejects.toThrow(NOT_SET);
  });
});
