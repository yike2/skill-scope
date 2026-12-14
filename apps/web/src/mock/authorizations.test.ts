import type * as NodeCrypto from 'node:crypto';
import { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Authorization, ErrorBody, NewAuthorization, TokenPoll, User } from '../api.ts';
import { LOGIN_COOKIE } from '../login-check.ts';
import { login, logout } from './auth.ts';
import {
  authorize,
  createAuthorization,
  deny,
  pollToken,
  readAuthorization,
} from './authorizations.ts';
import type { RequireUser } from './authorizations.ts';
import testAccounts from './test-accounts.json';

// Only CREATE-07 fills this queue; every other test gets the real randomInt.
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

const BASE = 'http://localhost/api/authorizations';
const ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ';
const USER_CODE = /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/;
const DEVICE_CODE = /^[A-Za-z0-9_-]{43}$/;
const TOKEN = /^ssr_[A-Za-z0-9_-]{43}$/;
const T = Date.parse('2026-12-01T00:00:00.000Z');
const EXPIRY_MS = 600_000;
const A = 'full@example.com';
const B = 'empty@example.com';
const LONG_NAME = 'a'.repeat(100);
const HTML_NAME = '<img src=x onerror=alert(1)><script>alert(1)</script>';
const UNKNOWN_CODE = 'WDJB-MJHT';
const PAGE_KEYS = ['expiresAt', 'name', 'status', 'userCode'];

const store = globalThis as typeof globalThis & {
  skillScopeMockAuthorizations?: { requests: Map<string, unknown> };
};

/** The number of stored requests; 0 before the mock has made its state. */
function storedCount(): number {
  return store.skillScopeMockAuthorizations?.requests.size ?? 0;
}

beforeEach(() => {
  store.skillScopeMockAuthorizations?.requests.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  randomQueue.indexes = [];
});

function useClock(): void {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T);
}

function at(ms: number): void {
  vi.setSystemTime(T + ms);
}

function passwordOf(email: string): string {
  const found = testAccounts.find((a) => a.email === email);
  if (found === undefined) throw new Error(`test account ${email} missing`);
  return found.password;
}

interface LoggedIn {
  cookie: string;
  user: User;
}

async function logIn(email: string): Promise<LoggedIn> {
  const response = await login(
    new NextRequest('http://localhost/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password: passwordOf(email) }),
      headers: { 'content-type': 'application/json' },
    }),
  );
  const cookie = response.cookies.get(LOGIN_COOKIE)?.value;
  if (cookie === undefined || cookie === '') throw new Error(`no login cookie for ${email}`);
  const { user } = (await response.json()) as { user: User };
  return { cookie, user };
}

function post(url: string, body: string): NextRequest {
  return new NextRequest(url, {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/json' },
  });
}

function pageRequest(path: string, method: string, cookie?: string): NextRequest {
  const headers: Record<string, string> =
    cookie === undefined ? {} : { cookie: `${LOGIN_COOKIE}=${cookie}` };
  return new NextRequest(`${BASE}/${path}`, { method, headers });
}

function createRaw(body: string): Promise<NextResponse> {
  return createAuthorization(post(BASE, body));
}

async function create(name = 'laptop'): Promise<NewAuthorization> {
  const response = await createRaw(JSON.stringify({ name }));
  expect(response.status).toBe(201);
  return (await response.json()) as NewAuthorization;
}

function pollRaw(body: string): Promise<NextResponse> {
  return pollToken(post(`${BASE}/token`, body));
}

async function poll(deviceCode: string): Promise<TokenPoll> {
  const response = await pollRaw(JSON.stringify({ deviceCode }));
  expect(response.status).toBe(200);
  return (await response.json()) as TokenPoll;
}

// Async, because the three page functions take an async requireUser (the server's).
async function read(
  userCode: string,
  cookie?: string,
  requireUser?: RequireUser,
): Promise<NextResponse> {
  return readAuthorization(
    pageRequest(encodeURIComponent(userCode), 'GET', cookie),
    userCode,
    requireUser,
  );
}

async function authorizeAs(
  userCode: string,
  cookie?: string,
  requireUser?: RequireUser,
): Promise<NextResponse> {
  return authorize(
    pageRequest(`${encodeURIComponent(userCode)}/authorize`, 'POST', cookie),
    userCode,
    requireUser,
  );
}

async function denyAs(
  userCode: string,
  cookie?: string,
  requireUser?: RequireUser,
): Promise<NextResponse> {
  return deny(
    pageRequest(`${encodeURIComponent(userCode)}/deny`, 'POST', cookie),
    userCode,
    requireUser,
  );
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

async function expectError(
  response: NextResponse,
  status: number,
  code: string,
  field?: string,
): Promise<void> {
  expect(response.status).toBe(status);
  const body = (await response.json()) as ErrorBody;
  expect(body).toEqual({ error: { code, message: expect.any(String) } });
  if (field !== undefined) expect(body.error.message).toContain(field);
}

function expectAuthorizedPoll(answer: TokenPoll, email: string): string {
  expect(Object.keys(answer).sort()).toEqual(['email', 'status', 'token']);
  expect(answer).toEqual({ status: 'authorized', token: expect.stringMatching(TOKEN), email });
  if (answer.status !== 'authorized') throw new Error('not authorized');
  return answer.token;
}

function indexesOf(userCode: string): number[] {
  return userCode
    .replace('-', '')
    .split('')
    .map((letter) => ALPHABET.indexOf(letter));
}

/** A made-up User that a passed requireUser answers, standing in for the server's login. */
function serverUser(tag: string): User {
  return {
    id: crypto.randomUUID(),
    email: `${tag}-server@example.com`,
    createdAt: '2026-12-01T00:00:00.000Z',
  };
}

/** An async requireUser, as the server's is, that answers this User. */
function answersUser(user: User): RequireUser {
  return async () => user;
}

/** An async requireUser that answers 401, whatever the cookie. */
const answers401: RequireUser = async () =>
  NextResponse.json(
    { error: { code: 'unauthorized', message: 'Not logged in' } } satisfies ErrorBody,
    { status: 401 },
  );

describe('createAuthorization', () => {
  it('CREATE-01: a name answers 201 with every NewAuthorization field', async () => {
    const response = await createRaw(JSON.stringify({ name: 'laptop' }));
    expect(response.status).toBe(201);
    const body = (await response.json()) as NewAuthorization;
    expect(Object.keys(body).sort()).toEqual([
      'deviceCode',
      'expiresIn',
      'interval',
      'userCode',
      'verificationUri',
      'verificationUriComplete',
    ]);
    expect(body.userCode).toMatch(USER_CODE);
    expect(body.deviceCode).toMatch(DEVICE_CODE);
    expect(body.verificationUri).toBe('http://localhost/authorize');
    expect(body.verificationUriComplete).toBe(`http://localhost/authorize?code=${body.userCode}`);
    expect(body.expiresIn).toBe(600);
    expect(body.interval).toBe(5);
  });

  it('CREATE-02: the name is stored trimmed', async () => {
    const created = await create('  laptop  ');
    const a = await logIn(A);
    expect((await authorizationOf(await read(created.userCode, a.cookie))).name).toBe('laptop');
  });

  it('CREATE-03: a 100-character name is accepted, also with surrounding spaces', async () => {
    for (const name of [LONG_NAME, `  ${LONG_NAME}  `]) {
      const response = await createRaw(JSON.stringify({ name }));
      expect(response.status, JSON.stringify(name)).toBe(201);
    }
  });

  it.each([
    ['missing', {}],
    ['a number', { name: 42 }],
    ['null', { name: null }],
    ['empty', { name: '' }],
    ['only spaces', { name: '   ' }],
    ['101 characters', { name: 'a'.repeat(101) }],
  ])('CREATE-04: a bad name answers 400 naming name: %s', async (_what, body) => {
    const before = storedCount();
    await expectError(await createRaw(JSON.stringify(body)), 400, 'bad_request', 'name');
    expect(storedCount()).toBe(before);
  });

  it.each([
    ['not JSON', 'not json'],
    ['an array', '[]'],
    ['null', 'null'],
  ])(
    'CREATE-05: a body that is not a JSON object answers 400 naming body: %s',
    async (_what, body) => {
      await expectError(await createRaw(body), 400, 'bad_request', 'body');
    },
  );

  it('CREATE-06: two creates give different user codes and device codes', async () => {
    const first = await create();
    const second = await create();
    expect(second.userCode).not.toBe(first.userCode);
    expect(second.deviceCode).not.toBe(first.deviceCode);
  });

  it('CREATE-07: a user code already taken, also by an expired request, is not given again', async () => {
    useClock();
    const expired = await create('expired');
    at(EXPIRY_MS);
    const pending = await create('pending');
    randomQueue.indexes = [...indexesOf(pending.userCode), ...indexesOf(expired.userCode)];
    const created = await create('new');
    expect(randomQueue.indexes, 'both taken codes were drawn').toEqual([]);
    expect(created.userCode).toMatch(USER_CODE);
    expect(created.userCode).not.toBe(pending.userCode);
    expect(created.userCode).not.toBe(expired.userCode);
  });

  it.each([
    ['\u0007bell'], // bell, a control character
    ['a\u0085b'], // next line, a C1 control character
    ['\u202eevil'], // right-to-left override, a format character
    ['a\u2066b'], // left-to-right isolate, a format character
    ['zero\u200bwidth'], // zero-width space, a format character
  ])(
    'CREATE-08: a name holding a control or format character answers 400 naming name: %j',
    async (name) => {
      const before = storedCount();
      await expectError(await createRaw(JSON.stringify({ name })), 400, 'bad_request', 'name');
      expect(storedCount()).toBe(before);
    },
  );
});

describe('pollToken', () => {
  it('POLL-01: a new request polls pending', async () => {
    const created = await create();
    expect(await poll(created.deviceCode)).toEqual({ status: 'pending' });
  });

  it('POLL-02: an unknown device code answers 404', async () => {
    await create();
    const response = await pollRaw(JSON.stringify({ deviceCode: 'A'.repeat(43) }));
    await expectError(response, 404, 'not_found');
  });

  it('POLL-03: the user code sent as the device code answers 404', async () => {
    const created = await create();
    const response = await pollRaw(JSON.stringify({ deviceCode: created.userCode }));
    await expectError(response, 404, 'not_found');
  });

  it.each([
    ['not JSON', 'not json'],
    ['empty', '{}'],
    ['a number', '{"deviceCode":42}'],
    ['an array', '[]'],
  ])('POLL-04: a bad body answers 400: %s', async (_what, body) => {
    await expectError(await pollRaw(body), 400, 'bad_request');
  });

  it("POLL-05: after A authorizes, the poll answers the token and A's email", async () => {
    const created = await create();
    const a = await logIn(A);
    await authorizationOf(await authorizeAs(created.userCode, a.cookie));
    expectAuthorizedPoll(await poll(created.deviceCode), A);
  });

  it('POLL-06: the email is that of the account that authorized it', async () => {
    const created = await create();
    const b = await logIn(B);
    await authorizationOf(await authorizeAs(created.userCode, b.cookie));
    expectAuthorizedPoll(await poll(created.deviceCode), B);
  });

  it('POLL-07: a second poll answers used, with no token and no email', async () => {
    const created = await create();
    const a = await logIn(A);
    await authorizationOf(await authorizeAs(created.userCode, a.cookie));
    expectAuthorizedPoll(await poll(created.deviceCode), A);
    expect(await poll(created.deviceCode)).toEqual({ status: 'used' });
    expect(await statusOf(await read(created.userCode, a.cookie))).toBe('used');
  });

  it('POLL-08: two authorized requests get different tokens', async () => {
    const a = await logIn(A);
    const first = await create('first');
    const second = await create('second');
    await authorizationOf(await authorizeAs(first.userCode, a.cookie));
    await authorizationOf(await authorizeAs(second.userCode, a.cookie));
    const firstToken = expectAuthorizedPoll(await poll(first.deviceCode), A);
    const secondToken = expectAuthorizedPoll(await poll(second.deviceCode), A);
    expect(secondToken).not.toBe(firstToken);
  });

  it('POLL-09: after a deny the poll answers denied, again and again', async () => {
    const created = await create();
    const a = await logIn(A);
    await authorizationOf(await denyAs(created.userCode, a.cookie));
    expect(await poll(created.deviceCode)).toEqual({ status: 'denied' });
    expect(await poll(created.deviceCode)).toEqual({ status: 'denied' });
  });

  it('POLL-10: a request is pending at 599 s and expired at 600 s', async () => {
    useClock();
    const created = await create();
    at(599_000);
    expect(await poll(created.deviceCode)).toEqual({ status: 'pending' });
    at(EXPIRY_MS);
    expect(await poll(created.deviceCode)).toEqual({ status: 'expired' });
  });

  it('POLL-11: a request authorized but collected after expiry answers expired, no token', async () => {
    useClock();
    const created = await create();
    const a = await logIn(A);
    at(10_000);
    await authorizationOf(await authorizeAs(created.userCode, a.cookie));
    at(EXPIRY_MS);
    expect(await poll(created.deviceCode)).toEqual({ status: 'expired' });
    expect(await poll(created.deviceCode)).toEqual({ status: 'expired' });
  });

  it('POLL-12: no poll answer holds a user id, and only the authorized one holds an email', async () => {
    useClock();
    const a = await logIn(A);
    const answers: TokenPoll[] = [];

    const pending = await create('pending');
    answers.push(await poll(pending.deviceCode));

    const authorized = await create('authorized');
    await authorizationOf(await authorizeAs(authorized.userCode, a.cookie));
    answers.push(await poll(authorized.deviceCode));
    answers.push(await poll(authorized.deviceCode));

    const denied = await create('denied');
    await authorizationOf(await denyAs(denied.userCode, a.cookie));
    answers.push(await poll(denied.deviceCode));

    at(EXPIRY_MS);
    answers.push(await poll(pending.deviceCode));

    expect(answers.map((answer) => answer.status)).toEqual([
      'pending',
      'authorized',
      'used',
      'denied',
      'expired',
    ]);
    for (const answer of answers) {
      const keys = Object.keys(answer);
      expect(JSON.stringify(answer), answer.status).not.toContain(a.user.id);
      for (const key of ['userId', 'id', 'deviceCode', 'userCode']) {
        expect(keys, `${answer.status} answer`).not.toContain(key);
      }
      expect(keys.includes('email'), `${answer.status} answer holds an email`).toBe(
        answer.status === 'authorized',
      );
    }
  });

  it('POLL-13: a final status wins over expiry: a denied request polled at 600 s answers denied', async () => {
    useClock();
    const created = await create();
    const a = await logIn(A);
    at(10_000);
    await authorizationOf(await denyAs(created.userCode, a.cookie));
    at(EXPIRY_MS);
    expect(await poll(created.deviceCode)).toEqual({ status: 'denied' });
  });

  it('POLL-14: two polls at once on one authorized request give the token once', async () => {
    const created = await create();
    const a = await logIn(A);
    await authorizationOf(await authorizeAs(created.userCode, a.cookie));
    const answers = await Promise.all([poll(created.deviceCode), poll(created.deviceCode)]);
    const authorized = answers.filter((answer) => answer.status === 'authorized');
    const used = answers.filter((answer) => answer.status === 'used');
    expect(authorized).toHaveLength(1);
    expect(used).toEqual([{ status: 'used' }]);
    const [first] = authorized;
    if (first === undefined) throw new Error('no authorized answer');
    expectAuthorizedPoll(first, A);
  });

  it('POLL-15: the authorized poll answer carries Cache-Control: no-store', async () => {
    const created = await create();
    const a = await logIn(A);
    await authorizationOf(await authorizeAs(created.userCode, a.cookie));
    const response = await pollRaw(JSON.stringify({ deviceCode: created.deviceCode }));
    expect(response.status).toBe(200);
    expectAuthorizedPoll((await response.json()) as TokenPoll, A);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});

describe('readAuthorization', () => {
  it('READ-01: without a valid login the read answers 401', async () => {
    const created = await create();
    const gone = await logIn(A);
    logout(
      new NextRequest('http://localhost/api/auth/logout', {
        method: 'POST',
        headers: { cookie: `${LOGIN_COOKIE}=${gone.cookie}` },
      }),
    );
    for (const cookie of [undefined, '', 'unknown-login', gone.cookie]) {
      await expectError(await read(created.userCode, cookie), 401, 'unauthorized');
    }
  });

  it('READ-02: a pending request is readable by any logged-in user and holds only the page fields', async () => {
    useClock();
    const created = await create('laptop');
    for (const email of [A, B]) {
      const { cookie, user } = await logIn(email);
      const response = await read(created.userCode, cookie);
      expect(response.status, email).toBe(200);
      const text = await response.clone().text();
      expect(text, email).not.toContain(created.deviceCode);
      expect(text, email).not.toContain(user.id);
      expect(text, email).not.toContain('ssr_');
      expect(await authorizationOf(response)).toEqual({
        userCode: created.userCode,
        name: 'laptop',
        status: 'pending',
        expiresAt: new Date(T + EXPIRY_MS).toISOString(),
      });
    }
  });

  it('READ-03: the code in lower case or without the hyphen finds the request', async () => {
    const created = await create();
    const a = await logIn(A);
    for (const code of [created.userCode.toLowerCase(), created.userCode.replace('-', '')]) {
      const found = await authorizationOf(await read(code, a.cookie));
      expect(found.userCode, code).toBe(created.userCode);
    }
  });

  it('READ-04: a malformed code answers 400 naming code', async () => {
    const a = await logIn(A);
    for (const code of ['ABCD-EFGH', 'WDJB-MJHſ', 'token']) {
      await expectError(await read(code, a.cookie), 400, 'bad_request', 'code');
    }
  });

  it('READ-05: an unknown well-formed code answers 404', async () => {
    const a = await logIn(A);
    await expectError(await read(UNKNOWN_CODE, a.cookie), 404, 'not_found');
  });

  it('READ-06: a request A authorized reads authorized for A and 404 for B', async () => {
    const created = await create();
    const a = await logIn(A);
    const b = await logIn(B);
    await authorizationOf(await authorizeAs(created.userCode, a.cookie));
    expect(await statusOf(await read(created.userCode, a.cookie))).toBe('authorized');
    await expectError(await read(created.userCode, b.cookie), 404, 'not_found');
  });

  it('READ-07: a request A denied reads denied for A and 404 for B', async () => {
    const created = await create();
    const a = await logIn(A);
    const b = await logIn(B);
    await authorizationOf(await denyAs(created.userCode, a.cookie));
    expect(await statusOf(await read(created.userCode, a.cookie))).toBe('denied');
    await expectError(await read(created.userCode, b.cookie), 404, 'not_found');
  });

  it('READ-08: a collected request reads used for A', async () => {
    const created = await create();
    const a = await logIn(A);
    await authorizationOf(await authorizeAs(created.userCode, a.cookie));
    expectAuthorizedPoll(await poll(created.deviceCode), A);
    expect(await statusOf(await read(created.userCode, a.cookie))).toBe('used');
  });

  it('READ-09: a pending request past expiry reads expired', async () => {
    useClock();
    const created = await create();
    at(EXPIRY_MS);
    for (const email of [A, B]) {
      const { cookie } = await logIn(email);
      expect(await statusOf(await read(created.userCode, cookie)), email).toBe('expired');
    }
  });

  it('READ-10: a name holding HTML is answered unchanged', async () => {
    const created = await create(HTML_NAME);
    const a = await logIn(A);
    expect((await authorizationOf(await read(created.userCode, a.cookie))).name).toBe(HTML_NAME);
  });

  it('READ-11: a used request still reads used after expiry, an uncollected authorized one reads expired', async () => {
    useClock();
    const a = await logIn(A);
    const collected = await create('collected');
    const uncollected = await create('uncollected');
    await authorizationOf(await authorizeAs(collected.userCode, a.cookie));
    await authorizationOf(await authorizeAs(uncollected.userCode, a.cookie));
    expectAuthorizedPoll(await poll(collected.deviceCode), A);
    at(EXPIRY_MS);
    expect(await statusOf(await read(collected.userCode, a.cookie))).toBe('used');
    expect(await statusOf(await read(uncollected.userCode, a.cookie))).toBe('expired');
  });

  it('READ-12: a passed requireUser decides who is logged in, not the mock’s login', async () => {
    const a = await logIn(A);
    const created = await create();
    const found = await authorizationOf(
      await read(created.userCode, undefined, answersUser(serverUser('read12'))),
    );
    expect(found.status).toBe('pending');
    await expectError(await read(created.userCode, a.cookie, answers401), 401, 'unauthorized');
  });
});

describe('authorize and deny', () => {
  it('ACT-01: authorize on a pending request answers authorized, then the poll gives the token', async () => {
    const created = await create('laptop');
    const a = await logIn(A);
    const response = await authorizeAs(created.userCode, a.cookie);
    const text = await response.clone().text();
    expect(text).not.toContain(created.deviceCode);
    expect(text).not.toContain(a.user.id);
    expect(text).not.toContain(A);
    const authorization = await authorizationOf(response);
    expect(authorization).toMatchObject({
      userCode: created.userCode,
      name: 'laptop',
      status: 'authorized',
    });
    expectAuthorizedPoll(await poll(created.deviceCode), A);
  });

  it('ACT-02: authorize without a valid login answers 401 and changes nothing', async () => {
    const created = await create();
    await expectError(await authorizeAs(created.userCode), 401, 'unauthorized');
    const a = await logIn(A);
    expect(await statusOf(await read(created.userCode, a.cookie))).toBe('pending');
    expect(await poll(created.deviceCode)).toEqual({ status: 'pending' });
  });

  it('ACT-03: authorize again by the same user answers 200 unchanged', async () => {
    const created = await create();
    const a = await logIn(A);
    expect(await statusOf(await authorizeAs(created.userCode, a.cookie))).toBe('authorized');
    expect(await statusOf(await authorizeAs(created.userCode, a.cookie))).toBe('authorized');
    expectAuthorizedPoll(await poll(created.deviceCode), A);
    expect(await poll(created.deviceCode)).toEqual({ status: 'used' });
  });

  it('ACT-04: authorize or deny by another user after A acted answers 404', async () => {
    const created = await create();
    const a = await logIn(A);
    const b = await logIn(B);
    await authorizationOf(await authorizeAs(created.userCode, a.cookie));
    await expectError(await authorizeAs(created.userCode, b.cookie), 404, 'not_found');
    await expectError(await denyAs(created.userCode, b.cookie), 404, 'not_found');
    expectAuthorizedPoll(await poll(created.deviceCode), A);
  });

  it('ACT-05: authorize on an expired request answers 200 expired and the poll stays expired', async () => {
    useClock();
    const created = await create();
    const a = await logIn(A);
    at(EXPIRY_MS);
    expect(await statusOf(await authorizeAs(created.userCode, a.cookie))).toBe('expired');
    expect(await poll(created.deviceCode)).toEqual({ status: 'expired' });
  });

  it('ACT-06: authorize on a denied request leaves it denied', async () => {
    const created = await create();
    const a = await logIn(A);
    await authorizationOf(await denyAs(created.userCode, a.cookie));
    expect(await statusOf(await authorizeAs(created.userCode, a.cookie))).toBe('denied');
    expect(await poll(created.deviceCode)).toEqual({ status: 'denied' });
  });

  it('ACT-07: authorize on a used request answers used', async () => {
    const created = await create();
    const a = await logIn(A);
    await authorizationOf(await authorizeAs(created.userCode, a.cookie));
    expectAuthorizedPoll(await poll(created.deviceCode), A);
    expect(await statusOf(await authorizeAs(created.userCode, a.cookie))).toBe('used');
    expect(await poll(created.deviceCode)).toEqual({ status: 'used' });
  });

  it('ACT-08: authorize or deny with a malformed code answers 400 naming code, with an unknown code 404', async () => {
    const a = await logIn(A);
    for (const act of [authorizeAs, denyAs]) {
      await expectError(await act('ABCD-EFGH', a.cookie), 400, 'bad_request', 'code');
      await expectError(await act(UNKNOWN_CODE, a.cookie), 404, 'not_found');
    }
  });

  it('ACT-09: deny on a pending request answers denied, and the poll answers denied', async () => {
    const created = await create('laptop');
    const a = await logIn(A);
    const response = await denyAs(created.userCode, a.cookie);
    const text = await response.clone().text();
    expect(text).not.toContain(created.deviceCode);
    expect(text).not.toContain(a.user.id);
    expect(text).not.toContain(A);
    expect(await authorizationOf(response)).toMatchObject({
      userCode: created.userCode,
      name: 'laptop',
      status: 'denied',
    });
    expect(await poll(created.deviceCode)).toEqual({ status: 'denied' });
  });

  it('ACT-10: deny after A authorized leaves it authorized', async () => {
    const created = await create();
    const a = await logIn(A);
    await authorizationOf(await authorizeAs(created.userCode, a.cookie));
    expect(await statusOf(await denyAs(created.userCode, a.cookie))).toBe('authorized');
    expectAuthorizedPoll(await poll(created.deviceCode), A);
  });

  it('ACT-11: deny on an expired request answers expired', async () => {
    useClock();
    const created = await create();
    const a = await logIn(A);
    at(EXPIRY_MS);
    expect(await statusOf(await denyAs(created.userCode, a.cookie))).toBe('expired');
    expect(await poll(created.deviceCode)).toEqual({ status: 'expired' });
  });

  it('ACT-12: deny without a valid login answers 401 and changes nothing', async () => {
    const created = await create();
    await expectError(await denyAs(created.userCode), 401, 'unauthorized');
    const a = await logIn(A);
    expect(await statusOf(await read(created.userCode, a.cookie))).toBe('pending');
  });

  it('ACT-13: authorize at 599 s still works', async () => {
    useClock();
    const created = await create();
    const a = await logIn(A);
    at(599_000);
    expect(await statusOf(await authorizeAs(created.userCode, a.cookie))).toBe('authorized');
    at(599_500);
    expectAuthorizedPoll(await poll(created.deviceCode), A);
  });

  it('ACT-14: a passed requireUser’s User owns the decision; another passed User reads 404', async () => {
    const x = serverUser('act14-x');
    const y = serverUser('act14-y');
    const authorized = await create();
    expect(await statusOf(await authorizeAs(authorized.userCode, undefined, answersUser(x)))).toBe(
      'authorized',
    );
    await expectError(await read(authorized.userCode, undefined, answersUser(y)), 404, 'not_found');
    expectAuthorizedPoll(await poll(authorized.deviceCode), x.email);

    const denied = await create();
    expect(await statusOf(await denyAs(denied.userCode, undefined, answersUser(x)))).toBe('denied');
    await expectError(await read(denied.userCode, undefined, answersUser(y)), 404, 'not_found');
    expect(await poll(denied.deviceCode)).toEqual({ status: 'denied' });
  });

  it('ACT-15: authorize and deny at once through a later-resolving requireUser: one decision wins', async () => {
    const x = serverUser('act15');
    const later: RequireUser = async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      return x;
    };
    const created = await create();
    const [authorized, denied] = await Promise.all([
      authorizeAs(created.userCode, undefined, later),
      denyAs(created.userCode, undefined, later),
    ]);
    const first = await statusOf(authorized);
    const second = await statusOf(denied);
    expect(['authorized', 'denied']).toContain(first);
    expect(second).toBe(first);
    const answer = await poll(created.deviceCode);
    if (first === 'authorized') expectAuthorizedPoll(answer, x.email);
    else expect(answer).toEqual({ status: 'denied' });
  });
});

describe('in production', () => {
  it('PROD-02: with NODE_ENV=production the CLI routes answer 404', async () => {
    const created = await create();
    vi.stubEnv('NODE_ENV', 'production');
    const before = storedCount();
    await expectError(await createRaw(JSON.stringify({ name: 'laptop' })), 404, 'not_found');
    expect(storedCount()).toBe(before);
    await expectError(
      await pollRaw(JSON.stringify({ deviceCode: created.deviceCode })),
      404,
      'not_found',
    );
  });

  it('PROD-03: with NODE_ENV=production the page routes answer 404, also with a valid login', async () => {
    const a = await logIn(A);
    const created = await create();
    vi.stubEnv('NODE_ENV', 'production');
    await expectError(await read(created.userCode, a.cookie), 404, 'not_found');
    await expectError(await authorizeAs(created.userCode, a.cookie), 404, 'not_found');
    await expectError(await denyAs(created.userCode, a.cookie), 404, 'not_found');
    vi.unstubAllEnvs();
    expect(await statusOf(await read(created.userCode, a.cookie))).toBe('pending');
  });

  it('PROD-04: the page routes answer 404 in production also with a passed requireUser', async () => {
    const a = await logIn(A);
    const created = await create();
    const passed = answersUser(serverUser('prod04'));
    expect(await statusOf(await read(created.userCode, undefined, passed))).toBe('pending');
    vi.stubEnv('NODE_ENV', 'production');
    await expectError(await read(created.userCode, undefined, passed), 404, 'not_found');
    await expectError(await authorizeAs(created.userCode, undefined, passed), 404, 'not_found');
    await expectError(await denyAs(created.userCode, undefined, passed), 404, 'not_found');
    vi.unstubAllEnvs();
    expect(await statusOf(await read(created.userCode, a.cookie))).toBe('pending');
  });
});
