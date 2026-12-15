import type * as NodeCrypto from 'node:crypto';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import { NextRequest } from 'next/server';
import type { NextResponse } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import type {
  Authorization,
  ErrorBody,
  NewAuthorization,
  Runtime,
  TokenPoll,
  User,
} from '../api.ts';
import { LOGIN_COOKIE } from '../login-check.ts';
import { register } from './auth.ts';
import { drawUserCode } from '../user-code-draw.ts';
import {
  authorize,
  createAuthorization,
  deny,
  pollToken,
  readAuthorization,
} from './authorizations.ts';
import { closeDb, query } from './db.ts';
import { requestOrigin } from './http.ts';
import { listRuntimes, requireRuntime, revokeRuntime } from './runtimes.ts';
import { TEST_DATABASE_URL, testDatabaseInCi, usePostgres } from './test-db.ts';

// Filled by the tests that pin the drawn user codes; every other draw gets the real randomInt.
const randomQueue = vi.hoisted(() => ({ indexes: [] as number[] }));

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeCrypto>();
  const realRandomInt = (a: number, b?: number): number =>
    b === undefined ? actual.randomInt(a) : actual.randomInt(a, b);
  const randomInt = vi.fn((a: number, b?: number): number => {
    const next = randomQueue.indexes.shift();
    return next ?? realRandomInt(a, b);
  });
  // Also on default, so an implementation that default-imports node:crypto gets the queue too.
  return { ...actual, randomInt, default: { ...actual, randomInt } };
});

const BASE = 'http://localhost/api';
const ORIGIN_URL = 'http://localhost:3000/api/authorizations';
const ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ';
const USER_CODE_RE = /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/;
const DEVICE_CODE_RE = /^[A-Za-z0-9_-]{43}$/;
const TOKEN_RE = /^ssr_[A-Za-z0-9_-]{43}$/;
const DEVICE_CODE = 'Dv' + 'c'.repeat(20) + '-_' + 'e'.repeat(19);
const MB = 1_048_576;
const VALID_PASSWORD = 'valid-password';
const PAGE_KEYS = ['expiresAt', 'name', 'status', 'userCode'];
const NEW_AUTHORIZATION_KEYS = [
  'deviceCode',
  'expiresIn',
  'interval',
  'userCode',
  'verificationUri',
  'verificationUriComplete',
];
const INTERNAL_BODY: ErrorBody = { error: { code: 'internal', message: 'Internal error' } };
const HTML_NAME = '<img src=x onerror=alert(1)><script>alert(1)</script>';
const ANOTHER_USER = 'authorizations: request of another user';

let info: MockInstance<typeof console.info>;
let warn: MockInstance<typeof console.warn>;
let error: MockInstance<typeof console.error>;

beforeEach(() => {
  vi.stubEnv('AUTH_SECRET', randomBytes(32).toString('base64url'));
  info = vi.spyOn(console, 'info').mockImplementation(() => {});
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  error = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  randomQueue.indexes = [];
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

// --- Helpers ---

/** A per-run marker, so a test finds only its own rows in the shared test database. */
function marker(tag: string): string {
  return `${tag}-${randomUUID()}`;
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function headersOf(cookie?: string, extra: Record<string, string> = {}): Record<string, string> {
  return cookie === undefined ? extra : { cookie: `${LOGIN_COOKIE}=${cookie}`, ...extra };
}

function postRaw(
  path: string,
  body: string,
  headers: Record<string, string> = { 'content-type': 'application/json' },
): NextRequest {
  // With no Content-Type, the body goes as bytes, so NextRequest adds no text/plain header.
  const sent = 'content-type' in headers ? body : new TextEncoder().encode(body);
  return new NextRequest(`${BASE}/${path}`, { method: 'POST', body: sent, headers });
}

function postJson(path: string, body: unknown, headers: Record<string, string> = {}): NextRequest {
  return postRaw(path, JSON.stringify(body), { 'content-type': 'application/json', ...headers });
}

function pageRequest(path: string, method: string, cookie?: string): NextRequest {
  return new NextRequest(`${BASE}/${path}`, { method, headers: headersOf(cookie) });
}

function originOf(headers: Record<string, string>): string {
  return requestOrigin(new NextRequest(ORIGIN_URL, { headers }));
}

function createRaw(body: unknown, headers: Record<string, string> = {}): Promise<NextResponse> {
  return createAuthorization(postJson('authorizations', body, headers));
}

function pollRaw(deviceCode: unknown): Promise<NextResponse> {
  return pollToken(postJson('authorizations/token', { deviceCode }));
}

function read(userCode: string, cookie?: string): Promise<NextResponse> {
  return readAuthorization(
    pageRequest(`authorizations/${encodeURIComponent(userCode)}`, 'GET', cookie),
    userCode,
  );
}

function authorizeAs(userCode: string, cookie?: string): Promise<NextResponse> {
  return authorize(
    pageRequest(`authorizations/${encodeURIComponent(userCode)}/authorize`, 'POST', cookie),
    userCode,
  );
}

function denyAs(userCode: string, cookie?: string): Promise<NextResponse> {
  return deny(
    pageRequest(`authorizations/${encodeURIComponent(userCode)}/deny`, 'POST', cookie),
    userCode,
  );
}

type PageCall = (userCode: string, cookie?: string) => Promise<NextResponse>;
const PAGE_CALLS: [string, PageCall][] = [
  ['read', read],
  ['authorize', authorizeAs],
  ['deny', denyAs],
];

async function expectError(
  response: NextResponse,
  status: number,
  code: string,
  field?: string,
): Promise<ErrorBody> {
  expect(response.status).toBe(status);
  const body = (await response.json()) as ErrorBody;
  expect(body).toEqual({ error: { code, message: expect.any(String) } });
  if (field !== undefined) expect(body.error.message).toContain(field);
  return body;
}

/** Every argument of every call of a spy, as console would print it, in one string. */
function logged(spy: MockInstance): string {
  return spy.mock.calls
    .flat()
    .map((arg) => inspect(arg, { depth: null }))
    .join('\n');
}

function allLogs(): string {
  return [logged(info), logged(warn), logged(error)].join('\n');
}

/** The calls of a spy whose first argument is `line`. */
function callsOf(spy: MockInstance, line: string): unknown[][] {
  return spy.mock.calls.filter((call) => call[0] === line);
}

function indexesOf(userCode: string): number[] {
  return userCode
    .replace('-', '')
    .split('')
    .map((letter) => ALPHABET.indexOf(letter));
}

// The bad names of AZ-U-14 and AZ-I-05: [what, the body sent].
function badNames(mark: string): [string, unknown][] {
  return [
    ['missing', {}],
    ['a number', { name: 42 }],
    ['null', { name: null }],
    ['empty', { name: '' }],
    ['only spaces', { name: '   ' }],
    ['101 characters', { name: mark.padEnd(101, 'a') }],
    ['a bell', { name: `\u0007bell-${mark}` }],
    ['a C1 next line', { name: `a\u0085b-${mark}` }],
    ['a right-to-left override', { name: `\u202eevil-${mark}` }],
    ['a left-to-right isolate', { name: `a\u2066b-${mark}` }],
    ['a zero-width space', { name: `zero\u200bwidth-${mark}` }],
  ];
}

// --- Unit (no DB) ---

describe('unit (no DB)', () => {
  beforeEach(async () => {
    vi.stubEnv('DATABASE_URL', '');
    await closeDb();
  });

  describe('requestOrigin', () => {
    it('AZ-U-01: Host and X-Forwarded-Proto https give the https origin of that host', () => {
      expect(originOf({ host: 'skill-scope.example', 'x-forwarded-proto': 'https' })).toBe(
        'https://skill-scope.example',
      );
      expect(originOf({ host: 'scope.example:8443', 'x-forwarded-proto': 'https' })).toBe(
        'https://scope.example:8443',
      );
    });

    it('AZ-U-02: no X-Forwarded-Proto, or http, gives the http origin of the Host', () => {
      expect(originOf({ host: 'localhost:3000' })).toBe('http://localhost:3000');
      expect(originOf({ host: 'localhost:3000', 'x-forwarded-proto': 'http' })).toBe(
        'http://localhost:3000',
      );
    });

    it('AZ-U-03: a list "https, http" counts as https', () => {
      expect(originOf({ host: 'scope.example', 'x-forwarded-proto': 'https, http' })).toBe(
        'https://scope.example',
      );
    });

    it.each(['ftp', 'javascript'])(
      'AZ-U-04: X-Forwarded-Proto %s gives http, never another scheme',
      (proto) => {
        expect(originOf({ host: 'scope.example', 'x-forwarded-proto': proto })).toBe(
          'http://scope.example',
        );
      },
    );

    it('AZ-U-05: the Host is answered in lower case', () => {
      expect(originOf({ host: 'Scope.Example.COM' })).toBe('http://scope.example.com');
    });

    it('AZ-U-06: no Host header gives request.nextUrl.origin', () => {
      expect(requestOrigin(new NextRequest(ORIGIN_URL))).toBe('http://localhost:3000');
      expect(
        requestOrigin(new NextRequest(ORIGIN_URL, { headers: { 'x-forwarded-proto': 'https' } })),
      ).toBe('http://localhost:3000');
    });

    it.each(['bad host', '[::1', ''])(
      'AZ-U-07: a Host that does not form a URL (%j) gives request.nextUrl.origin, never a throw',
      (host) => {
        expect(() => originOf({ host })).not.toThrow();
        expect(originOf({ host })).toBe('http://localhost:3000');
        expect(originOf({ host, 'x-forwarded-proto': 'https' })).toBe('http://localhost:3000');
      },
    );
  });

  it('AZ-U-09: drawUserCode draws 8 letters of the alphabet as XXXX-XXXX', () => {
    randomQueue.indexes = [0, 1, 2, 3, 4, 5, 6, 7];
    expect(drawUserCode()).toBe('BCDF-GHJK');
    expect(randomQueue.indexes).toEqual([]);
    for (let i = 0; i < 50; i++) expect(drawUserCode()).toMatch(USER_CODE_RE);
  });

  it('AZ-U-10: the page routes answer 401 with no, an empty or a non-JWT cookie, before any query', async () => {
    for (const [name, call] of PAGE_CALLS) {
      for (const cookie of [undefined, '', 'not-a-jwt']) {
        await expectError(await call('WDJB-MJHT', cookie), 401, 'unauthorized');
        expect(error, `${name} ${String(cookie)}`).not.toHaveBeenCalled();
      }
    }
    expect(allLogs()).not.toContain('authorizations:');
  });

  it.each([
    ['text/plain', { 'content-type': 'text/plain' }],
    ['urlencoded', { 'content-type': 'application/x-www-form-urlencoded' }],
    ['no Content-Type', {}],
  ] as [string, Record<string, string>][])(
    'AZ-U-11: create and poll refuse a body sent as %s with 400 naming body',
    async (_what, headers) => {
      const create = await createAuthorization(
        postRaw('authorizations', JSON.stringify({ name: 'laptop' }), headers),
      );
      await expectError(create, 400, 'bad_request', 'body');
      const poll = await pollToken(
        postRaw('authorizations/token', JSON.stringify({ deviceCode: DEVICE_CODE }), headers),
      );
      await expectError(poll, 400, 'bad_request', 'body');
    },
  );

  it('AZ-U-11: application/json; charset=utf-8 is not refused for its type (it reaches the DB: 500)', async () => {
    const headers = { 'content-type': 'application/json; charset=utf-8' };
    const create = await createAuthorization(
      postRaw('authorizations', JSON.stringify({ name: 'laptop' }), headers),
    );
    expect(create.status).toBe(500);
    const poll = await pollToken(
      postRaw('authorizations/token', JSON.stringify({ deviceCode: DEVICE_CODE }), headers),
    );
    expect(poll.status).toBe(500);
  });

  it.each([
    ['not JSON', 'not json'],
    ['an array', '[]'],
    ['null', 'null'],
  ])(
    'AZ-U-12: create and poll refuse a body that is %s with 400 naming body',
    async (_what, body) => {
      await expectError(
        await createAuthorization(postRaw('authorizations', body)),
        400,
        'bad_request',
        'body',
      );
      await expectError(
        await pollToken(postRaw('authorizations/token', body)),
        400,
        'bad_request',
        'body',
      );
    },
  );

  it('AZ-U-13: create and poll refuse a body over 1 MB with 413 naming 1 MB', async () => {
    const big = 'x'.repeat(MB + 1);
    const create = await createAuthorization(
      postRaw('authorizations', JSON.stringify({ name: big })),
    );
    await expectError(create, 413, 'payload_too_large', '1 MB');
    const poll = await pollToken(
      postRaw('authorizations/token', JSON.stringify({ deviceCode: big })),
    );
    await expectError(poll, 413, 'payload_too_large', '1 MB');
  });

  it.each(badNames('az-u-14'))(
    'AZ-U-14: create refuses a bad name with 400 naming name, not 500: %s',
    async (_what, body) => {
      await expectError(await createRaw(body), 400, 'bad_request', 'name');
      expect(error).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['empty', {}],
    ['a number', { deviceCode: 42 }],
    ['null', { deviceCode: null }],
  ])(
    'AZ-U-15: poll refuses a deviceCode that is not a string with 400 naming deviceCode: %s',
    async (_what, body) => {
      await expectError(
        await pollToken(postJson('authorizations/token', body)),
        400,
        'bad_request',
        'deviceCode',
      );
      expect(error).not.toHaveBeenCalled();
    },
  );

  it('AZ-U-16: a valid create and a valid poll with no DB answer 500 and log no name, code or token', async () => {
    const name = marker('laptop');
    for (const response of [await createRaw({ name }), await pollRaw(DEVICE_CODE)]) {
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual(INTERNAL_BODY);
    }
    expect(callsOf(error, 'authorizations: internal error')).toHaveLength(2);
    const text = allLogs();
    expect(text).not.toContain(name);
    expect(text).not.toContain(DEVICE_CODE);
    expect(text).not.toContain('ssr_');
  });
});

// --- Integration (TEST_DATABASE_URL) ---

testDatabaseInCi('AZ-CI-01');

describe.skipIf(!TEST_DATABASE_URL)('against Postgres', { timeout: 20_000 }, () => {
  usePostgres();

  interface Account {
    user: User;
    cookie: string;
  }

  interface RequestRow {
    device_code_hash: string;
    user_code: string;
    name: string;
    status: string;
    user_id: string | null;
    expires_at: Date;
    created_at: Date;
  }

  interface RuntimeRow {
    id: string;
    user_id: string;
    name: string;
    token_hash: string;
  }

  async function account(tag: string): Promise<Account> {
    const response = await register(
      postJson('auth/register', {
        email: `${tag}-${randomUUID()}@example.com`,
        password: VALID_PASSWORD,
      }),
    );
    expect(response.status).toBe(201);
    const cookie = response.cookies.get(LOGIN_COOKIE)?.value ?? '';
    const { user } = (await response.json()) as { user: User };
    return { user, cookie };
  }

  async function create(
    name: string,
    headers: Record<string, string> = {},
  ): Promise<NewAuthorization> {
    const response = await createRaw({ name }, headers);
    expect(response.status).toBe(201);
    return (await response.json()) as NewAuthorization;
  }

  async function poll(deviceCode: string): Promise<TokenPoll> {
    const response = await pollRaw(deviceCode);
    expect(response.status).toBe(200);
    return (await response.json()) as TokenPoll;
  }

  /** The Authorization of a 200 answer, checked to hold only the page fields. */
  async function authorizationOf(response: NextResponse): Promise<Authorization> {
    expect(response.status).toBe(200);
    const body = (await response.json()) as { authorization: Authorization };
    expect(Object.keys(body)).toEqual(['authorization']);
    expect(Object.keys(body.authorization).sort()).toEqual(PAGE_KEYS);
    return body.authorization;
  }

  async function statusOf(response: NextResponse): Promise<string> {
    return (await authorizationOf(response)).status;
  }

  function expectAuthorizedPoll(answer: TokenPoll, email: string): string {
    expect(Object.keys(answer).sort()).toEqual(['email', 'status', 'token']);
    expect(answer).toEqual({ status: 'authorized', token: expect.stringMatching(TOKEN_RE), email });
    if (answer.status !== 'authorized') throw new Error('not authorized');
    return answer.token;
  }

  async function rowByHash(hash: string): Promise<RequestRow | undefined> {
    const [row] = await query<RequestRow>(
      'SELECT device_code_hash, user_code, name, status, user_id, expires_at, created_at ' +
        'FROM authorization_requests WHERE device_code_hash = $1',
      [hash],
    );
    return row;
  }

  async function rowOf(deviceCode: string): Promise<RequestRow | undefined> {
    return rowByHash(sha256(deviceCode));
  }

  async function rowsNamed(fragment: string): Promise<RequestRow[]> {
    return query<RequestRow>(
      'SELECT device_code_hash, user_code, name, status, user_id, expires_at, created_at ' +
        "FROM authorization_requests WHERE name LIKE '%' || $1 || '%'",
      [fragment],
    );
  }

  async function rowsWithCode(userCode: string): Promise<number> {
    const [row] = await query<{ n: number }>(
      'SELECT count(*)::int AS n FROM authorization_requests WHERE user_code = $1',
      [userCode],
    );
    return row?.n ?? 0;
  }

  async function runtimesOf(userId: string): Promise<RuntimeRow[]> {
    return query<RuntimeRow>(
      'SELECT id, user_id, name, token_hash FROM runtimes WHERE user_id = $1',
      [userId],
    );
  }

  async function runtimesNamed(name: string): Promise<RuntimeRow[]> {
    return query<RuntimeRow>('SELECT id, user_id, name, token_hash FROM runtimes WHERE name = $1', [
      name,
    ]);
  }

  /** A user code no stored request holds, drawn with the real random source of this run. */
  async function freeUserCode(): Promise<string> {
    for (;;) {
      const letters = [...randomBytes(8)].map((b) => ALPHABET.charAt(b % ALPHABET.length)).join('');
      const code = `${letters.slice(0, 4)}-${letters.slice(4)}`;
      if ((await rowsWithCode(code)) === 0) return code;
    }
  }

  interface Inserted {
    deviceCode: string;
    hash: string;
    userCode: string;
    name: string;
  }

  /** Inserts a request directly, with `expires_at` = now() + `expiresInSeconds`. */
  async function insertRow(
    status: string,
    expiresInSeconds: number,
    userId: string | null = null,
    tag = 'inserted',
  ): Promise<Inserted> {
    const deviceCode = randomBytes(32).toString('base64url');
    const hash = sha256(deviceCode);
    const userCode = await freeUserCode();
    const name = marker(tag);
    await query(
      'INSERT INTO authorization_requests ' +
        '(device_code_hash, user_code, name, status, user_id, expires_at, created_at) ' +
        "VALUES ($1, $2, $3, $4, $5, now() + ($6 * interval '1 second'), now())",
      [hash, userCode, name, status, userId, expiresInSeconds],
    );
    return { deviceCode, hash, userCode, name };
  }

  /** Expires a request by Postgres time: expires_at one second in the past. */
  async function expire(deviceCode: string): Promise<void> {
    await query(
      "UPDATE authorization_requests SET expires_at = now() - interval '1 second' " +
        'WHERE device_code_hash = $1',
      [sha256(deviceCode)],
    );
  }

  async function expiresInAMinute(deviceCode: string): Promise<void> {
    await query(
      "UPDATE authorization_requests SET expires_at = now() + interval '1 minute' " +
        'WHERE device_code_hash = $1',
      [sha256(deviceCode)],
    );
  }

  // Create

  it('AZ-I-01: a name answers 201 with exactly the six NewAuthorization fields', async () => {
    const response = await createRaw({ name: marker('laptop') });
    expect(response.status).toBe(201);
    const body = (await response.json()) as NewAuthorization;
    expect(Object.keys(body).sort()).toEqual(NEW_AUTHORIZATION_KEYS);
    expect(body.userCode).toMatch(USER_CODE_RE);
    expect(body.deviceCode).toMatch(DEVICE_CODE_RE);
    expect(body.verificationUri).toBe('http://localhost/authorize');
    expect(body.verificationUriComplete).toBe(`http://localhost/authorize?code=${body.userCode}`);
    expect(body.expiresIn).toBe(600);
    expect(body.interval).toBe(5);
  });

  it('AZ-I-02: behind the edge proxy the verification URI is on the public https origin', async () => {
    const body = await create(marker('laptop'), {
      host: 'skill-scope.example',
      'x-forwarded-proto': 'https',
    });
    expect(body.verificationUri).toBe('https://skill-scope.example/authorize');
    expect(body.verificationUriComplete).toBe(
      `https://skill-scope.example/authorize?code=${body.userCode}`,
    );
  });

  it('AZ-I-03: the stored row holds the device code only as its SHA-256', async () => {
    const name = marker('laptop');
    const created = await create(`  ${name}  `);
    const row = await rowOf(created.deviceCode);
    expect(row).toBeDefined();
    expect(row?.device_code_hash).toBe(sha256(created.deviceCode));
    expect(row?.user_code).toBe(created.userCode);
    expect(row?.name).toBe(name);
    expect(row?.status).toBe('pending');
    expect(row?.user_id).toBeNull();
    expect((row?.expires_at.getTime() ?? 0) - (row?.created_at.getTime() ?? 0)).toBe(600_000);
    const [text] = await query<{ text: string }>(
      'SELECT row_to_json(r)::text AS text FROM authorization_requests r WHERE device_code_hash = $1',
      [sha256(created.deviceCode)],
    );
    expect(text?.text).not.toContain(created.deviceCode);
  });

  it('AZ-I-04: names of 1 and 100 characters, also with surrounding spaces, are stored trimmed', async () => {
    const one = randomBytes(1).toString('hex').charAt(0);
    const hundred = `${marker('n')}`.padEnd(100, 'x');
    for (const name of [one, hundred]) {
      for (const sent of [name, `  ${name}  `]) {
        const created = await create(sent);
        expect((await rowOf(created.deviceCode))?.name, JSON.stringify(sent)).toBe(name);
      }
    }
  });

  it('AZ-I-05: a refused name stores no row', async () => {
    const mark = marker('az-i-05');
    for (const [what, body] of badNames(mark)) {
      expect((await createRaw(body)).status, what).toBe(400);
    }
    expect(await rowsNamed(mark)).toEqual([]);
  });

  it('AZ-I-06: two creates answer different user codes and device codes', async () => {
    const first = await create(marker('first'));
    const second = await create(marker('second'));
    expect(second.userCode).not.toBe(first.userCode);
    expect(second.deviceCode).not.toBe(first.deviceCode);
  });

  it('AZ-I-07: a user code held by a stored request, whatever its status, is drawn again', async () => {
    const a = await account('az-i-07');
    const p = await insertRow('pending', 600);
    const x = await insertRow('pending', -3600);
    const u = await insertRow('used', 600, a.user.id);
    const d = await insertRow('denied', 600, a.user.id);
    const free = await freeUserCode();
    randomQueue.indexes = [p, x, u, d].flatMap((row) => indexesOf(row.userCode));
    randomQueue.indexes.push(...indexesOf(free));
    const created = await create(marker('new'));
    expect(created.userCode).toBe(free);
    expect(randomQueue.indexes, 'every queued code was drawn').toEqual([]);
    for (const row of [p, x, u, d]) expect(await rowsWithCode(row.userCode)).toBe(1);
  });

  it('AZ-I-08: ten taken codes in a row answer 500 and store nothing', async () => {
    const taken = await insertRow('pending', 600);
    randomQueue.indexes = Array.from({ length: 10 }, () => indexesOf(taken.userCode)).flat();
    const name = marker('az-i-08');
    const response = await createRaw({ name });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual(INTERNAL_BODY);
    expect(await rowsNamed(name)).toEqual([]);
    const internal = callsOf(error, 'authorizations: internal error');
    expect(internal).toHaveLength(1);
    const text = inspect(internal, { depth: null });
    expect(text).not.toContain(taken.userCode);
    expect(text).not.toContain(name);
  });

  // Cleanup on create

  it('AZ-I-09: a create deletes requests expired over a day ago and keeps the rest', async () => {
    const a = await account('az-i-09');
    const old = [
      await insertRow('pending', -86_460),
      await insertRow('authorized', -86_460, a.user.id),
      await insertRow('used', -86_460, a.user.id),
      await insertRow('denied', -86_460, a.user.id),
    ];
    const recent = await insertRow('pending', -82_800);
    const live = await insertRow('pending', 600);
    await create(marker('az-i-09'));
    for (const row of old) expect(await rowByHash(row.hash), row.name).toBeUndefined();
    expect(await rowByHash(recent.hash)).toBeDefined();
    expect(await rowByHash(live.hash)).toBeDefined();
  });

  it('AZ-I-10: after cleanup the deleted device code answers 404 and its user code is free again', async () => {
    const old = await insertRow('pending', -86_460);
    await create(marker('az-i-10'));
    await expectError(await pollRaw(old.deviceCode), 404, 'not_found');
    randomQueue.indexes = indexesOf(old.userCode);
    const again = await create(marker('az-i-10-again'));
    expect(again.userCode).toBe(old.userCode);
  });

  it('AZ-I-11: a refused create deletes nothing and adds nothing', async () => {
    const old = await insertRow('pending', -86_460);
    const mark = marker('az-i-11');
    expect((await createRaw({ name: `\u0007${mark}` })).status).toBe(400);
    expect(await rowByHash(old.hash)).toBeDefined();
    expect(await rowsNamed(mark)).toEqual([]);
  });

  // Poll

  it('AZ-I-12: a new request polls pending', async () => {
    const created = await create(marker('az-i-12'));
    expect(await poll(created.deviceCode)).toEqual({ status: 'pending' });
  });

  it('AZ-I-13: an unknown device code, and the user code sent as the device code, answer 404', async () => {
    const created = await create(marker('az-i-13'));
    await expectError(await pollRaw(randomBytes(32).toString('base64url')), 404, 'not_found');
    await expectError(await pollRaw(created.userCode), 404, 'not_found');
  });

  it('AZ-I-14: after A authorizes, the poll answers the token and creates exactly one Runtime', async () => {
    const a = await account('az-i-14');
    const name = marker('az-i-14');
    const created = await create(name);
    await authorizationOf(await authorizeAs(created.userCode, a.cookie));
    const token = expectAuthorizedPoll(await poll(created.deviceCode), a.user.email);
    const runtimes = await runtimesOf(a.user.id);
    expect(runtimes).toHaveLength(1);
    expect(runtimes[0]).toMatchObject({ name, user_id: a.user.id, token_hash: sha256(token) });
    const [text] = await query<{ text: string }>(
      'SELECT row_to_json(r)::text AS text FROM runtimes r WHERE user_id = $1',
      [a.user.id],
    );
    expect(text?.text).not.toContain(token);
    expect((await rowOf(created.deviceCode))?.status).toBe('used');
  });

  it('AZ-I-15: the collected token works, is listed and is revocable', async () => {
    const a = await account('az-i-15');
    const name = marker('az-i-15');
    const created = await create(name);
    await authorizationOf(await authorizeAs(created.userCode, a.cookie));
    const token = expectAuthorizedPoll(await poll(created.deviceCode), a.user.email);
    const bearer = (): NextRequest =>
      new NextRequest(`${BASE}/uploads`, { headers: { authorization: `Bearer ${token}` } });
    const auth = await requireRuntime(bearer());
    const [row] = await runtimesOf(a.user.id);
    expect(auth).toEqual({ id: row?.id, userId: a.user.id });
    const listed = await listRuntimes(pageRequest('runtimes', 'GET', a.cookie));
    const { runtimes } = (await listed.json()) as { runtimes: Runtime[] };
    expect(runtimes).toEqual([expect.objectContaining({ id: row?.id, name, online: false })]);
    const id = row?.id ?? '';
    expect(
      (await revokeRuntime(pageRequest(`runtimes/${id}`, 'DELETE', a.cookie), id)).status,
    ).toBe(204);
    const refused = await requireRuntime(bearer());
    expect((refused as NextResponse).status).toBe(401);
  });

  it("AZ-I-16: the email and the Runtime are the authorizing account's", async () => {
    const b = await account('az-i-16');
    const created = await create(marker('az-i-16'));
    await authorizationOf(await authorizeAs(created.userCode, b.cookie));
    expectAuthorizedPoll(await poll(created.deviceCode), b.user.email);
    expect(await runtimesOf(b.user.id)).toHaveLength(1);
  });

  it('AZ-I-17: a second poll answers used and creates no second Runtime', async () => {
    const a = await account('az-i-17');
    const created = await create(marker('az-i-17'));
    await authorizationOf(await authorizeAs(created.userCode, a.cookie));
    expectAuthorizedPoll(await poll(created.deviceCode), a.user.email);
    expect(await poll(created.deviceCode)).toEqual({ status: 'used' });
    expect(await runtimesOf(a.user.id)).toHaveLength(1);
  });

  it('AZ-I-18: two requests authorized by A give different tokens and two Runtimes', async () => {
    const a = await account('az-i-18');
    const first = await create(marker('first'));
    const second = await create(marker('second'));
    await authorizationOf(await authorizeAs(first.userCode, a.cookie));
    await authorizationOf(await authorizeAs(second.userCode, a.cookie));
    const one = expectAuthorizedPoll(await poll(first.deviceCode), a.user.email);
    const two = expectAuthorizedPoll(await poll(second.deviceCode), a.user.email);
    expect(two).not.toBe(one);
    expect(await runtimesOf(a.user.id)).toHaveLength(2);
  });

  it('AZ-I-19: after a deny the poll answers denied twice and no Runtime is created', async () => {
    const a = await account('az-i-19');
    const created = await create(marker('az-i-19'));
    await authorizationOf(await denyAs(created.userCode, a.cookie));
    expect(await poll(created.deviceCode)).toEqual({ status: 'denied' });
    expect(await poll(created.deviceCode)).toEqual({ status: 'denied' });
    expect(await runtimesOf(a.user.id)).toEqual([]);
  });

  it('AZ-I-20: five polls at once give one token, four used and one Runtime', async () => {
    const a = await account('az-i-20');
    const name = marker('az-i-20');
    const created = await create(name);
    await authorizationOf(await authorizeAs(created.userCode, a.cookie));
    const answers = await Promise.all(Array.from({ length: 5 }, () => poll(created.deviceCode)));
    const authorized = answers.filter((answer) => answer.status === 'authorized');
    expect(authorized).toHaveLength(1);
    expect(answers.filter((answer) => answer.status !== 'authorized')).toEqual(
      Array.from({ length: 4 }, () => ({ status: 'used' })),
    );
    const [first] = authorized;
    if (first === undefined) throw new Error('no authorized answer');
    expectAuthorizedPoll(first, a.user.email);
    expect(await runtimesNamed(name)).toHaveLength(1);
  });

  it('AZ-I-21: expiry by Postgres time: pending and uncollected answer expired, final ones stay', async () => {
    const a = await account('az-i-21');
    const pending = await create(marker('pending'));
    const uncollected = await create(marker('uncollected'));
    const denied = await create(marker('denied'));
    const used = await create(marker('used'));
    await authorizationOf(await authorizeAs(uncollected.userCode, a.cookie));
    await authorizationOf(await denyAs(denied.userCode, a.cookie));
    await authorizationOf(await authorizeAs(used.userCode, a.cookie));
    expectAuthorizedPoll(await poll(used.deviceCode), a.user.email);
    for (const created of [pending, uncollected, denied, used]) await expire(created.deviceCode);
    expect(await poll(pending.deviceCode)).toEqual({ status: 'expired' });
    expect(await poll(uncollected.deviceCode)).toEqual({ status: 'expired' });
    expect(await poll(uncollected.deviceCode)).toEqual({ status: 'expired' });
    expect(await poll(denied.deviceCode)).toEqual({ status: 'denied' });
    expect(await poll(used.deviceCode)).toEqual({ status: 'used' });
    expect(await runtimesOf(a.user.id)).toHaveLength(1);
  });

  it('AZ-I-22: a request expiring in a minute still polls pending and then gives the token', async () => {
    const a = await account('az-i-22');
    const created = await create(marker('az-i-22'));
    await expiresInAMinute(created.deviceCode);
    expect(await poll(created.deviceCode)).toEqual({ status: 'pending' });
    await authorizationOf(await authorizeAs(created.userCode, a.cookie));
    expectAuthorizedPoll(await poll(created.deviceCode), a.user.email);
  });

  /** One poll answer of each status, with each response, for AZ-I-23 and AZ-I-24. */
  async function everyPollAnswer(a: Account): Promise<[string, NextResponse][]> {
    const pending = await create(marker('pending'));
    const collected = await create(marker('collected'));
    const denied = await create(marker('denied'));
    const expired = await create(marker('expired'));
    await authorizationOf(await authorizeAs(collected.userCode, a.cookie));
    await authorizationOf(await denyAs(denied.userCode, a.cookie));
    await expire(expired.deviceCode);
    return [
      ['pending', await pollRaw(pending.deviceCode)],
      ['authorized', await pollRaw(collected.deviceCode)],
      ['used', await pollRaw(collected.deviceCode)],
      ['denied', await pollRaw(denied.deviceCode)],
      ['expired', await pollRaw(expired.deviceCode)],
    ];
  }

  it('AZ-I-23: no poll answer holds a user id; only the authorized one holds an email', async () => {
    const a = await account('az-i-23');
    for (const [status, response] of await everyPollAnswer(a)) {
      expect(response.status, status).toBe(200);
      const answer = (await response.json()) as Record<string, unknown>;
      expect(answer.status).toBe(status);
      const keys = Object.keys(answer);
      expect(JSON.stringify(answer), status).not.toContain(a.user.id);
      for (const key of ['userId', 'id', 'deviceCode', 'userCode']) {
        expect(keys, `${status} answer`).not.toContain(key);
      }
      expect(keys.includes('email'), `${status} answer holds an email`).toBe(
        status === 'authorized',
      );
    }
  });

  it('AZ-I-24: only the authorized answer carries Cache-Control: no-store', async () => {
    const a = await account('az-i-24');
    for (const [status, response] of await everyPollAnswer(a)) {
      expect(response.headers.get('cache-control') === 'no-store', status).toBe(
        status === 'authorized',
      );
    }
    const unknown = await pollRaw(randomBytes(32).toString('base64url'));
    expect(unknown.status).toBe(404);
    expect(unknown.headers.get('cache-control')).not.toBe('no-store');
  });

  // Read

  it('AZ-I-25: a pending request is readable by A and B with only the page fields', async () => {
    const a = await account('az-i-25-a');
    const b = await account('az-i-25-b');
    const name = marker('laptop');
    const created = await create(name);
    const row = await rowOf(created.deviceCode);
    for (const { cookie, user } of [a, b]) {
      const response = await read(created.userCode, cookie);
      expect(response.status).toBe(200);
      const text = await response.clone().text();
      expect(text).not.toContain(created.deviceCode);
      expect(text).not.toContain(user.id);
      expect(text).not.toContain('ssr_');
      expect(await authorizationOf(response)).toEqual({
        userCode: created.userCode,
        name,
        status: 'pending',
        expiresAt: row?.expires_at.toISOString(),
      });
    }
  });

  it('AZ-I-26: the code in lower case, without the hyphen or with spaces finds the request', async () => {
    const a = await account('az-i-26');
    const created = await create(marker('az-i-26'));
    const lower = created.userCode.toLowerCase();
    for (const code of [lower, created.userCode.replace('-', ''), ` ${lower.replace('-', ' ')} `]) {
      const found = await authorizationOf(await read(code, a.cookie));
      expect(found.userCode, code).toBe(created.userCode);
    }
  });

  it('AZ-I-27: a malformed code answers 400 naming code for read, authorize and deny', async () => {
    const a = await account('az-i-27');
    const created = await create(marker('az-i-27'));
    const before = await rowOf(created.deviceCode);
    for (const [name, call] of PAGE_CALLS) {
      for (const code of ['ABCD-EFGH', 'WDJB-MJHſ', 'token']) {
        const response = await call(code, a.cookie);
        expect(response.status, `${name} ${code}`).toBe(400);
        await expectError(response, 400, 'bad_request', 'code');
      }
    }
    expect(await rowOf(created.deviceCode)).toEqual(before);
  });

  it('AZ-I-28: an unknown well-formed code answers 404 for read, authorize and deny', async () => {
    const a = await account('az-i-28');
    const unknown = await freeUserCode();
    for (const [name, call] of PAGE_CALLS) {
      const response = await call(unknown, a.cookie);
      expect(response.status, name).toBe(404);
      await expectError(response, 404, 'not_found');
    }
    expect(await rowsWithCode(unknown)).toBe(0);
  });

  it("AZ-I-29: a request bound to A answers 404 to B, with a warning, and stays A's", async () => {
    const a = await account('az-i-29-a');
    const b = await account('az-i-29-b');
    const authorized = await create(marker('authorized'));
    const denied = await create(marker('denied'));
    await authorizationOf(await authorizeAs(authorized.userCode, a.cookie));
    await authorizationOf(await denyAs(denied.userCode, a.cookie));
    expect(await statusOf(await read(authorized.userCode, a.cookie))).toBe('authorized');
    expect(await statusOf(await read(denied.userCode, a.cookie))).toBe('denied');
    const authorizedRow = await rowOf(authorized.deviceCode);
    const deniedRow = await rowOf(denied.deviceCode);
    warn.mockClear();
    for (const [, call] of PAGE_CALLS) {
      await expectError(await call(authorized.userCode, b.cookie), 404, 'not_found');
    }
    await expectError(await read(denied.userCode, b.cookie), 404, 'not_found');
    const warnings = callsOf(warn, ANOTHER_USER);
    expect(warnings).toHaveLength(4);
    for (const call of warnings) expect(call).toEqual([ANOTHER_USER, { userId: b.user.id }]);
    expect(await rowOf(authorized.deviceCode)).toEqual(authorizedRow);
    expect(await rowOf(denied.deviceCode)).toEqual(deniedRow);
    expect(authorizedRow).toMatchObject({ status: 'authorized', user_id: a.user.id });
    expect(deniedRow).toMatchObject({ status: 'denied', user_id: a.user.id });
  });

  it('AZ-I-30: a collected request reads used, also after expiry; an uncollected one reads expired', async () => {
    const a = await account('az-i-30');
    const collected = await create(marker('collected'));
    const uncollected = await create(marker('uncollected'));
    await authorizationOf(await authorizeAs(collected.userCode, a.cookie));
    await authorizationOf(await authorizeAs(uncollected.userCode, a.cookie));
    expectAuthorizedPoll(await poll(collected.deviceCode), a.user.email);
    expect(await statusOf(await read(collected.userCode, a.cookie))).toBe('used');
    await expire(collected.deviceCode);
    await expire(uncollected.deviceCode);
    expect(await statusOf(await read(collected.userCode, a.cookie))).toBe('used');
    expect(await statusOf(await read(uncollected.userCode, a.cookie))).toBe('expired');
  });

  it('AZ-I-31: a pending request expired by Postgres time reads expired for A and B', async () => {
    const a = await account('az-i-31-a');
    const b = await account('az-i-31-b');
    const created = await create(marker('az-i-31'));
    await expire(created.deviceCode);
    for (const { cookie } of [a, b]) {
      expect(await statusOf(await read(created.userCode, cookie))).toBe('expired');
    }
  });

  it('AZ-I-32: a name holding HTML is answered unchanged', async () => {
    const a = await account('az-i-32');
    const created = await create(HTML_NAME);
    expect((await authorizationOf(await read(created.userCode, a.cookie))).name).toBe(HTML_NAME);
  });

  // Authorize and deny

  it('AZ-I-33: authorize on a pending request binds it to A and the poll gives the token', async () => {
    const a = await account('az-i-33');
    const name = marker('az-i-33');
    const created = await create(name);
    const response = await authorizeAs(created.userCode, a.cookie);
    const text = await response.clone().text();
    expect(text).not.toContain(created.deviceCode);
    expect(text).not.toContain(a.user.id);
    expect(text).not.toContain(a.user.email);
    expect(await authorizationOf(response)).toMatchObject({
      userCode: created.userCode,
      name,
      status: 'authorized',
    });
    expect(await rowOf(created.deviceCode)).toMatchObject({
      status: 'authorized',
      user_id: a.user.id,
    });
    expectAuthorizedPoll(await poll(created.deviceCode), a.user.email);
  });

  it('AZ-I-34: authorize again by A answers authorized unchanged; the token comes once', async () => {
    const a = await account('az-i-34');
    const created = await create(marker('az-i-34'));
    expect(await statusOf(await authorizeAs(created.userCode, a.cookie))).toBe('authorized');
    expect(await statusOf(await authorizeAs(created.userCode, a.cookie))).toBe('authorized');
    expectAuthorizedPoll(await poll(created.deviceCode), a.user.email);
    expect(await poll(created.deviceCode)).toEqual({ status: 'used' });
  });

  it.each([
    ['authorize', authorizeAs],
    ['deny', denyAs],
  ] as [string, PageCall][])(
    'AZ-I-35: %s on a request expired by Postgres time answers expired and changes nothing',
    async (_what, call) => {
      const a = await account('az-i-35');
      const created = await create(marker('az-i-35'));
      await expire(created.deviceCode);
      expect(await statusOf(await call(created.userCode, a.cookie))).toBe('expired');
      expect(await rowOf(created.deviceCode)).toMatchObject({ status: 'pending', user_id: null });
      expect(await poll(created.deviceCode)).toEqual({ status: 'expired' });
    },
  );

  it('AZ-I-36: a decided request keeps its decision', async () => {
    const a = await account('az-i-36');
    const denied = await create(marker('denied'));
    await authorizationOf(await denyAs(denied.userCode, a.cookie));
    expect(await statusOf(await authorizeAs(denied.userCode, a.cookie))).toBe('denied');

    const used = await create(marker('used'));
    await authorizationOf(await authorizeAs(used.userCode, a.cookie));
    expectAuthorizedPoll(await poll(used.deviceCode), a.user.email);
    expect(await statusOf(await authorizeAs(used.userCode, a.cookie))).toBe('used');

    const authorized = await create(marker('authorized'));
    await authorizationOf(await authorizeAs(authorized.userCode, a.cookie));
    expect(await statusOf(await denyAs(authorized.userCode, a.cookie))).toBe('authorized');
    expectAuthorizedPoll(await poll(authorized.deviceCode), a.user.email);
  });

  it('AZ-I-37: deny on a pending request binds it to A as denied', async () => {
    const a = await account('az-i-37');
    const name = marker('az-i-37');
    const created = await create(name);
    const response = await denyAs(created.userCode, a.cookie);
    const text = await response.clone().text();
    expect(text).not.toContain(created.deviceCode);
    expect(text).not.toContain(a.user.id);
    expect(text).not.toContain(a.user.email);
    expect(await authorizationOf(response)).toMatchObject({
      userCode: created.userCode,
      name,
      status: 'denied',
    });
    expect(await rowOf(created.deviceCode)).toMatchObject({ status: 'denied', user_id: a.user.id });
  });

  it('AZ-I-38: authorize and deny at once by A: both answer the one final status', async () => {
    const a = await account('az-i-38');
    const created = await create(marker('az-i-38'));
    const [authorized, denied] = await Promise.all([
      authorizeAs(created.userCode, a.cookie),
      denyAs(created.userCode, a.cookie),
    ]);
    const first = await statusOf(authorized);
    const second = await statusOf(denied);
    expect(['authorized', 'denied']).toContain(first);
    expect(second).toBe(first);
    const answer = await poll(created.deviceCode);
    if (first === 'authorized') expectAuthorizedPoll(answer, a.user.email);
    else expect(answer).toEqual({ status: 'denied' });
  });

  it('AZ-I-39: authorize by A and deny by B at once: one wins, the other answers 404', async () => {
    const a = await account('az-i-39-a');
    const b = await account('az-i-39-b');
    const created = await create(marker('az-i-39'));
    const [byA, byB] = await Promise.all([
      authorizeAs(created.userCode, a.cookie),
      denyAs(created.userCode, b.cookie),
    ]);
    const statuses = [byA.status, byB.status].sort();
    expect(statuses).toEqual([200, 404]);
    const row = await rowOf(created.deviceCode);
    if (byA.status === 200) {
      expect(await statusOf(byA)).toBe('authorized');
      expect(row).toMatchObject({ status: 'authorized', user_id: a.user.id });
    } else {
      expect(await statusOf(byB)).toBe('denied');
      expect(row).toMatchObject({ status: 'denied', user_id: b.user.id });
    }
  });

  it('AZ-I-40: a request expiring in a minute can still be authorized', async () => {
    const a = await account('az-i-40');
    const created = await create(marker('az-i-40'));
    await expiresInAMinute(created.deviceCode);
    expect(await statusOf(await authorizeAs(created.userCode, a.cookie))).toBe('authorized');
  });

  // Logs (A09)

  it('AZ-I-41: the flow logs its events with ids and never a code, token, hash or name', async () => {
    const a = await account('az-i-41-a');
    const b = await account('az-i-41-b');
    const name = marker('az-i-41');
    const otherName = marker('az-i-41-other');
    const created = await create(name);
    await authorizationOf(await read(created.userCode, a.cookie));
    await authorizationOf(await authorizeAs(created.userCode, a.cookie));
    const token = expectAuthorizedPoll(await poll(created.deviceCode), a.user.email);
    expect(await poll(created.deviceCode)).toEqual({ status: 'used' });
    const other = await create(otherName);
    await authorizationOf(await denyAs(other.userCode, a.cookie));
    await expectError(await read(created.userCode, b.cookie), 404, 'not_found');
    const [runtime] = await runtimesOf(a.user.id);

    expect(callsOf(info, 'authorizations: created')).toHaveLength(2);
    expect(info).toHaveBeenCalledWith(
      'authorizations: authorized',
      expect.objectContaining({ userId: a.user.id }),
    );
    expect(info).toHaveBeenCalledWith(
      'authorizations: denied',
      expect.objectContaining({ userId: a.user.id }),
    );
    expect(info).toHaveBeenCalledWith(
      'authorizations: token collected',
      expect.objectContaining({ userId: a.user.id, runtimeId: runtime?.id }),
    );
    expect(warn).toHaveBeenCalledWith(ANOTHER_USER, { userId: b.user.id });

    const text = allLogs();
    for (const secret of [
      created.deviceCode,
      sha256(created.deviceCode),
      other.deviceCode,
      created.userCode,
      other.userCode,
      token,
      sha256(token),
      name,
      otherName,
    ]) {
      expect(text).not.toContain(secret);
    }
  });
});
