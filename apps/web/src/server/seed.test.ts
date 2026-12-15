import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';
import { compare } from 'bcryptjs';
import { NextRequest } from 'next/server';
import type { NextResponse } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import type { Report } from '@skill-scope/report';
import type { GradingRequest, Runtime, Upload, User } from '../api.ts';
import { LOGIN_COOKIE } from '../login-check.ts';
import { login as mockLogin } from '../mock/auth.ts';
import { report as mockReport } from '../mock/report.ts';
import {
  listGradingRequests as mockListGradingRequests,
  listRuntimes as mockListRuntimes,
} from '../mock/runtimes.ts';
import testAccounts from '../mock/test-accounts.json';
import { listUploads as mockListUploads } from '../mock/uploads.ts';
import { login, register } from './auth.ts';
import { closeDb, query } from './db.ts';
import { listGradingRequests } from './grading-requests.ts';
import { listRuntimes } from './runtimes.ts';
import { seed } from './seed.ts';
import { createThrowawayDatabase, TEST_DATABASE_URL, testDatabaseInCi } from './test-db.ts';
import type { ThrowawayDatabase } from './test-db.ts';
import { listUploads, readOutputs, report } from './uploads.ts';

const BASE = 'http://localhost/api';
const FULL = 'full@example.com';
const EMPTY = 'empty@example.com';
const NO_CONSENT = 'no-consent@example.com';
const EMAILS = testAccounts.map((a) => a.email);
const PRODUCTION_REFUSAL = 'The seed refuses to run with NODE_ENV=production';
const LOCAL_ONLY_REFUSAL =
  'The seed runs only against a database on this machine (localhost, 127.0.0.1 or [::1])';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TABLES = [
  'users',
  'runtimes',
  'grading_requests',
  'grade_outputs',
  'authorization_requests',
] as const;

const mockStore = globalThis as typeof globalThis & { skillScopeMockRuntimes?: unknown };

let logs: MockInstance[];

beforeEach(() => {
  vi.stubEnv('AUTH_SECRET', randomBytes(32).toString('base64url'));
  logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => {}),
  );
  delete mockStore.skillScopeMockRuntimes;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

testDatabaseInCi('SEED-CI-01');

// --- Helpers ---

function passwordOf(email: string): string {
  const found = testAccounts.find((a) => a.email === email);
  if (found === undefined) throw new Error(`test account ${email} missing`);
  return found.password;
}

function credentials(path: string, email: string, password: string): NextRequest {
  return new NextRequest(`${BASE}/auth/${path}`, {
    method: 'POST',
    body: JSON.stringify({ email, password }),
    headers: { 'content-type': 'application/json' },
  });
}

function get(path: string, cookie: string): NextRequest {
  return new NextRequest(`${BASE}/${path}`, { headers: { cookie: `${LOGIN_COOKIE}=${cookie}` } });
}

function cookieOf(response: NextResponse, who: string): string {
  const value = response.cookies.get(LOGIN_COOKIE)?.value;
  if (value === undefined || value === '') throw new Error(`no login cookie for ${who}`);
  return value;
}

/** A login cookie (a JWT) from the server's login with the test password. */
async function serverCookie(email: string): Promise<string> {
  const response = await login(credentials('login', email, passwordOf(email)));
  expect(response.status, `server login of ${email}`).toBe(200);
  return cookieOf(response, email);
}

/** A login cookie of the mock, with the mock's own seed. */
async function mockCookie(email: string): Promise<string> {
  return cookieOf(await mockLogin(credentials('login', email, passwordOf(email))), email);
}

async function bodyOf<T>(response: NextResponse | Promise<NextResponse>): Promise<T> {
  const answered = await response;
  expect(answered.status).toBe(200);
  return (await answered.json()) as T;
}

async function serverRuntimes(cookie: string): Promise<Runtime[]> {
  return (await bodyOf<{ runtimes: Runtime[] }>(listRuntimes(get('runtimes', cookie)))).runtimes;
}

async function mockRuntimes(cookie: string): Promise<Runtime[]> {
  return (await bodyOf<{ runtimes: Runtime[] }>(mockListRuntimes(get('runtimes', cookie))))
    .runtimes;
}

async function serverRequests(cookie: string): Promise<GradingRequest[]> {
  return (
    await bodyOf<{ requests: GradingRequest[] }>(
      listGradingRequests(get('grading-requests', cookie)),
    )
  ).requests;
}

async function mockRequests(cookie: string): Promise<GradingRequest[]> {
  return (
    await bodyOf<{ requests: GradingRequest[] }>(
      mockListGradingRequests(get('grading-requests', cookie)),
    )
  ).requests;
}

async function count(table: (typeof TABLES)[number], email?: string): Promise<number> {
  const [row] =
    email === undefined
      ? await query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)
      : table === 'users'
        ? await query<{ n: number }>('SELECT count(*)::int AS n FROM users WHERE email = $1', [
            email,
          ])
        : await query<{ n: number }>(
            `SELECT count(*)::int AS n FROM ${table} t JOIN users u ON u.id = t.user_id ` +
              'WHERE u.email = $1',
            [email],
          );
  return row?.n ?? -1;
}

/** Every row of the four tables as JSON text, in a fixed order. */
async function allRows(): Promise<string> {
  const order: Record<(typeof TABLES)[number], string> = {
    users: 'id',
    runtimes: 'id',
    grading_requests: 'id',
    grade_outputs: 'user_id, session_id',
    authorization_requests: 'device_code_hash',
  };
  const tables: Record<string, unknown[]> = {};
  for (const table of TABLES) {
    const rows = await query<{ row: unknown }>(
      `SELECT row_to_json(t) AS row FROM ${table} t ORDER BY ${order[table]}`,
    );
    tables[table] = rows.map((r) => r.row);
  }
  return JSON.stringify(tables);
}

function loggedText(): string {
  return logs.flatMap((spy) => spy.mock.calls.map((call) => inspect(call, { depth: 10 }))).join();
}

// --- No database ---

describe('seed (no database)', () => {
  it('SEED-U-01: with NODE_ENV=production the seed rejects before it connects', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    await expect(seed('postgres://127.0.0.1:1/none')).rejects.toMatchObject({
      message: PRODUCTION_REFUSAL,
    });
  });

  // The three accepted hosts each hash the three passwords at cost 12 before the connect fails.
  it(
    'SEED-U-02: a database not on this machine is refused before it connects',
    { timeout: 30_000 },
    async () => {
      for (const url of [
        'postgres://u:p@db.example.com:5432/app',
        'postgres://10.0.0.5:1/app',
        'postgres://localhost.example.com:1/app',
        'postgres://127.0.0.1:1/app?host=db.example.com',
        'postgres:///app',
        'not a url',
      ]) {
        await expect(seed(url), url).rejects.toMatchObject({ message: LOCAL_ONLY_REFUSAL });
      }
      // localhost, 127.0.0.1 and [::1] pass the check and fail only on the closed port.
      for (const url of [
        'postgres://localhost:1/none',
        'postgres://127.0.0.1:1/none',
        'postgres://[::1]:1/none',
      ]) {
        const error = await seed(url).then(
          () => undefined,
          (e: unknown) => e,
        );
        expect(error, url).toBeInstanceOf(Error);
        expect((error as Error).message, url).not.toBe(LOCAL_ONLY_REFUSAL);
      }
    },
  );
});

// --- A throwaway database per test ---

describe.skipIf(!TEST_DATABASE_URL)('seed on a throwaway database', { timeout: 30_000 }, () => {
  let db: ThrowawayDatabase | undefined;

  function url(): string {
    if (db === undefined) throw new Error('the throwaway database was not created');
    return db.url;
  }

  beforeEach(async () => {
    await closeDb();
    db = await createThrowawayDatabase('ss_seed');
    vi.stubEnv('DATABASE_URL', db.url);
  });

  afterEach(async () => {
    try {
      await closeDb();
    } finally {
      await db?.drop();
      db = undefined;
    }
  });

  it('SEED-I-01: the first run answers the three test accounts and writes exactly them', async () => {
    expect([...(await seed(url()))].sort()).toEqual([...EMAILS].sort());
    const users = await query<{ id: string; email: string; created_at: Date }>(
      'SELECT id, email, created_at FROM users ORDER BY email',
    );
    expect(
      users.map((u) => ({ id: u.id, email: u.email, createdAt: u.created_at.toISOString() })),
    ).toEqual(
      [...testAccounts]
        .sort((a, b) => (a.email < b.email ? -1 : 1))
        .map(({ id, email, createdAt }) => ({ id, email, createdAt })),
    );
  });

  it('SEED-I-02: each password is a cost-12 bcrypt hash of the test password, never the password', async () => {
    await seed(url());
    const rows = await query<{ email: string; password_hash: string; row: string }>(
      'SELECT email, password_hash, row_to_json(u)::text AS row FROM users u',
    );
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.password_hash).toMatch(/^\$2[ab]\$12\$/);
      expect(await compare(passwordOf(row.email), row.password_hash)).toBe(true);
      expect(row.row).not.toContain(passwordOf(row.email));
    }
  });

  it('SEED-I-03: the server logs each test account in with its password, and refuses a wrong one', async () => {
    await seed(url());
    for (const email of EMAILS) {
      const response = await login(credentials('login', email, passwordOf(email)));
      expect(response.status, email).toBe(200);
      expect(((await response.json()) as { user: User }).user.email).toBe(email);
      const wrong = await login(credentials('login', email, 'wrong-password'));
      expect(wrong.status, email).toBe(401);
    }
  });

  it('SEED-I-04: empty@example.com gets only a user; the others three Runtimes, one revoked', async () => {
    await seed(url());
    expect(await count('users', EMPTY)).toBe(1);
    for (const table of ['runtimes', 'grading_requests', 'grade_outputs'] as const) {
      expect(await count(table, EMPTY), table).toBe(0);
    }
    expect(await count('runtimes', FULL)).toBe(3);
    expect(await count('runtimes', NO_CONSENT)).toBe(3);
    const rows = await query<{ id: string; token_hash: string }>(
      'SELECT id, token_hash FROM runtimes',
    );
    expect(rows).toHaveLength(6);
    const live = rows.filter((r) => /^[0-9a-f]{64}$/.test(r.token_hash));
    expect(live).toHaveLength(4);
    expect(new Set(live.map((r) => r.token_hash)).size).toBe(4);
    const revoked = rows.filter((r) => r.token_hash.startsWith('revoked:'));
    expect(revoked).toHaveLength(2);
    for (const row of revoked) expect(row.token_hash).toBe(`revoked:${row.id}`);
  });

  it('SEED-I-05: the server lists the mock’s Runtimes, all offline', async () => {
    await seed(url());
    for (const email of EMAILS) {
      const server = await serverRuntimes(await serverCookie(email));
      const mock = await mockRuntimes(await mockCookie(email));
      const shape = ({ name, createdAt, lastUploadAt }: Runtime) => ({
        name,
        createdAt,
        lastUploadAt,
      });
      expect(server.map(shape), email).toEqual(mock.map(shape));
      for (const runtime of server) {
        expect(runtime.id).toMatch(UUID_RE);
        expect(runtime.online).toBe(false);
      }
    }
  });

  it('SEED-I-06: the server lists the mock’s done and failed requests, not its open ones', async () => {
    await seed(url());
    for (const email of EMAILS) {
      const serverCookieValue = await serverCookie(email);
      const mockCookieValue = await mockCookie(email);
      const serverIdOf = new Map(
        (await serverRuntimes(serverCookieValue)).map((r) => [r.name, r.id]),
      );
      const mockNameOf = new Map((await mockRuntimes(mockCookieValue)).map((r) => [r.id, r.name]));
      const finished = (await mockRequests(mockCookieValue)).filter(
        (r) => r.status === 'done' || r.status === 'failed',
      );
      const expected = finished.map((r) => ({
        ...r,
        id: expect.stringMatching(UUID_RE),
        runtimeId:
          r.runtimeId === null ? null : (serverIdOf.get(mockNameOf.get(r.runtimeId) ?? '') ?? ''),
      }));
      const server = await serverRequests(serverCookieValue);
      expect(server, email).toEqual(expected);
      expect(server.map((r) => r.status)).not.toContain('waiting');
      expect(server.map((r) => r.status)).not.toContain('running');
      if (email !== EMPTY) {
        expect(server.find((r) => r.status === 'done')?.counts).toEqual({
          graded: 12,
          skipped: 3,
          failed: 1,
          uploaded: 15,
          estimatedCostUsd: 1.84,
        });
      }
    }
  });

  it('SEED-I-07: the server’s Upload history equals the mock’s for each account, but for the Runtime ids', async () => {
    await seed(url());
    for (const email of EMAILS) {
      const cookie = await serverCookie(email);
      const server = await bodyOf<{ uploads: Upload[] }>(listUploads(get('uploads', cookie)));
      const mock = await bodyOf<{ uploads: Upload[] }>(
        mockListUploads(get('uploads', await mockCookie(email))),
      );
      const withoutId = (list: Upload[]) =>
        list.map((upload) => ({ ...upload, runtimeId: 'ignored' }));
      expect(withoutId(server.uploads), email).toEqual(withoutId(mock.uploads));
      if (email === EMPTY) {
        expect(server.uploads).toEqual([]);
        continue;
      }
      const listed = await serverRuntimes(cookie);
      const workId = listed.find((r) => r.name === 'work-laptop')?.id;
      expect(workId).toMatch(UUID_RE);
      for (const upload of server.uploads) {
        if (upload.runtimeName === 'work-laptop') {
          expect(upload.runtimeId).toBe(workId);
          expect(upload.runtimeRevoked).toBe(false);
        } else {
          expect(upload.runtimeName, upload.sessionId).toBe('old-laptop');
          expect(upload.runtimeRevoked).toBe(true);
          expect(upload.runtimeId).toMatch(UUID_RE);
          expect(listed.map((r) => r.id)).not.toContain(upload.runtimeId);
        }
      }
      expect(server.uploads.map((u) => u.runtimeName)).toContain('old-laptop');
    }
  });

  it('SEED-I-08: the server’s report equals the mock’s for each account', async () => {
    await seed(url());
    for (const email of EMAILS) {
      const server = await bodyOf<{ report: Report }>(
        report(get('report', await serverCookie(email))),
      );
      const mock = await bodyOf<{ report: Report }>(
        mockReport(get('report', await mockCookie(email))),
      );
      expect(server, email).toEqual(mock);
    }
  });

  it('SEED-I-09: every seeded Grader output passes the upload rules', async () => {
    await seed(url());
    const rows = await query<{ output: unknown }>('SELECT output FROM grade_outputs');
    expect(rows).toHaveLength(6);
    for (const row of rows) expect(readOutputs({ outputs: [row.output] })).toBeInstanceOf(Array);
  });

  it('SEED-I-10: every seeded row names a Runtime of its own user, and each user has its own outputs', async () => {
    await seed(url());
    for (const table of ['grade_outputs', 'grading_requests'] as const) {
      const crossed = await query(
        `SELECT 1 FROM ${table} t LEFT JOIN runtimes r ON r.id = t.runtime_id ` +
          'WHERE t.runtime_id IS NOT NULL AND r.user_id IS DISTINCT FROM t.user_id',
      );
      expect(crossed, table).toEqual([]);
    }
    const sessionsOf = async (email: string) =>
      (
        await query<{ session_id: string }>(
          'SELECT g.session_id FROM grade_outputs g JOIN users u ON u.id = g.user_id ' +
            'WHERE u.email = $1 ORDER BY g.session_id',
          [email],
        )
      ).map((r) => r.session_id);
    const full = await sessionsOf(FULL);
    expect(full).toHaveLength(3);
    expect(await sessionsOf(NO_CONSENT)).toEqual(full);
  });

  it('SEED-I-11: a second run adds nothing and changes nothing', async () => {
    await seed(url());
    const before = await allRows();
    expect(await seed(url())).toEqual([]);
    expect(await allRows()).toBe(before);
  });

  it('SEED-I-14: two seeds at once write exactly one seeded copy', async () => {
    const [first, second] = await Promise.all([seed(url()), seed(url())]);
    expect([...first, ...second].sort()).toEqual([...EMAILS].sort());
    expect(await count('users')).toBe(3);
    expect(await count('runtimes')).toBe(6);
    expect(await count('grading_requests')).toBe(4);
    expect(await count('grade_outputs')).toBe(6);
  });

  it('SEED-I-12: an account that exists already is left as it is; the others are seeded', async () => {
    const otherPassword = `other-${randomBytes(8).toString('hex')}`;
    const registered = await register(credentials('register', FULL, otherPassword));
    expect(registered.status).toBe(201);
    const { user } = (await registered.json()) as { user: User };

    expect([...(await seed(url()))].sort()).toEqual([EMPTY, NO_CONSENT].sort());
    const [row] = await query<{ id: string }>('SELECT id FROM users WHERE email = $1', [FULL]);
    expect(row?.id).toBe(user.id);
    expect((await login(credentials('login', FULL, otherPassword))).status).toBe(200);
    expect((await login(credentials('login', FULL, passwordOf(FULL)))).status).toBe(401);
    for (const table of ['runtimes', 'grading_requests', 'grade_outputs'] as const) {
      expect(await count(table, FULL), `${table} of ${FULL}`).toBe(0);
    }
    expect(await count('runtimes', NO_CONSENT)).toBe(3);
    expect(await count('grading_requests', NO_CONSENT)).toBe(2);
    expect(await count('grade_outputs', NO_CONSENT)).toBe(3);
  });

  it('SEED-I-15: each seeded account has old-laptop, revoked, holding S1', async () => {
    await seed(url());
    for (const email of [FULL, NO_CONSENT]) {
      const runtimes = await query<{
        id: string;
        name: string;
        token_hash: string;
        created_at: Date;
        last_upload_at: Date | null;
        revoked_at: Date | null;
      }>(
        'SELECT r.id, r.name, r.token_hash, r.created_at, r.last_upload_at, r.revoked_at ' +
          'FROM runtimes r JOIN users u ON u.id = r.user_id WHERE u.email = $1 ORDER BY r.name',
        [email],
      );
      expect(
        runtimes.map((r) => [r.name, r.revoked_at?.toISOString() ?? null]),
        email,
      ).toEqual([
        ['home-desktop', null],
        ['old-laptop', '2026-12-04T09:00:00.000Z'],
        ['work-laptop', null],
      ]);
      const old = runtimes.find((r) => r.name === 'old-laptop');
      if (old === undefined) throw new Error('no old-laptop');
      expect(old.created_at.toISOString()).toBe('2026-11-20T09:00:00.000Z');
      expect(old.last_upload_at?.toISOString()).toBe('2026-12-03T11:15:00.000Z');
      expect(old.token_hash).toBe(`revoked:${old.id}`);
      const [s1] = await query<{ runtime_id: string | null }>(
        'SELECT g.runtime_id FROM grade_outputs g JOIN users u ON u.id = g.user_id ' +
          'WHERE u.email = $1 AND g.session_id = $2',
        [email, '00000000-0000-4000-8000-000000000001'],
      );
      expect(s1?.runtime_id, email).toBe(old.id);
    }
  });

  it('SEED-I-13: nothing the seed logs holds a test password, a password hash or the database URL', async () => {
    await seed(url());
    const hashes = (await query<{ password_hash: string }>('SELECT password_hash FROM users')).map(
      (r) => r.password_hash,
    );
    const logged = loggedText();
    for (const email of EMAILS) expect(logged).not.toContain(passwordOf(email));
    for (const hash of hashes) expect(logged).not.toContain(hash);
    expect(logged).not.toContain(url());
  });
});
