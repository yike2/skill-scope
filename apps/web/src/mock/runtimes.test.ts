import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import type { NextResponse } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ErrorBody, GradingRequest, Runtime, User } from '../api.ts';
import { LOGIN_COOKIE } from '../login-check.ts';
import { login, logout, register } from './auth.ts';
import {
  createRuntime,
  listGradingRequests,
  listRuntimes,
  revokeRuntime,
  startGrading,
} from './runtimes.ts';
import testAccounts from './test-accounts.json';

const BASE = 'http://localhost/api';
const A = 'full@example.com';
const B = 'empty@example.com';
const NEW_PASSWORD = 'valid-password';
const T = Date.parse('2026-12-12T00:00:00.000Z');
const MINUTE = 60_000;
const HOUR = 3_600_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TOKEN_RE = /^ssr_[A-Za-z0-9_-]{43}$/;
const HTML_NAME = '<img src=x onerror=alert(1)>';
const RUNTIME_KEYS = ['createdAt', 'id', 'lastUploadAt', 'name', 'online'];
const REQUEST_KEYS = ['createdAt', 'finishedAt', 'id', 'options', 'runtimeId', 'status'];
const DEFAULTS = { days: 7, skipChangedWithinMinutes: 30, limit: 20 };

interface MockRuntime extends Runtime {
  userId: string;
}

interface MockGradingRequest extends GradingRequest {
  userId: string;
}

interface MockRuntimesState {
  runtimes: MockRuntime[];
  requests: MockGradingRequest[];
  seeded: Set<string>;
}

const store = globalThis as typeof globalThis & { skillScopeMockRuntimes?: MockRuntimesState };

beforeEach(() => {
  delete store.skillScopeMockRuntimes;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

// --- Helpers ---

function useClock(at = T): void {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(at);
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

function credentials(path: string, email: string, password: string): NextRequest {
  return new NextRequest(`${BASE}/auth/${path}`, {
    method: 'POST',
    body: JSON.stringify({ email, password }),
    headers: { 'content-type': 'application/json' },
  });
}

async function loggedInFrom(response: NextResponse, email: string): Promise<LoggedIn> {
  const cookie = response.cookies.get(LOGIN_COOKIE)?.value;
  if (cookie === undefined || cookie === '') throw new Error(`no login cookie for ${email}`);
  const { user } = (await response.json()) as { user: User };
  return { cookie, user };
}

async function logIn(email: string): Promise<LoggedIn> {
  return loggedInFrom(await login(credentials('login', email, passwordOf(email))), email);
}

/** User C: a fresh account registered through the mock, so it gets the seed. */
async function registerC(): Promise<LoggedIn> {
  const email = `c-${randomUUID()}@example.com`;
  const response = await register(credentials('register', email, NEW_PASSWORD));
  expect(response.status).toBe(201);
  return loggedInFrom(response, email);
}

function headersOf(cookie?: string): Record<string, string> {
  return cookie === undefined ? {} : { cookie: `${LOGIN_COOKIE}=${cookie}` };
}

function bare(method: string, path: string, cookie?: string): NextRequest {
  return new NextRequest(`${BASE}/${path}`, { method, headers: headersOf(cookie) });
}

function withBody(path: string, body: string, cookie?: string): NextRequest {
  return new NextRequest(`${BASE}/${path}`, {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/json', ...headersOf(cookie) },
  });
}

function list(cookie?: string): NextResponse {
  return listRuntimes(bare('GET', 'runtimes', cookie));
}

function create(body: string, cookie?: string): Promise<NextResponse> {
  return createRuntime(withBody('runtimes', body, cookie));
}

function revoke(id: string, cookie?: string): NextResponse {
  return revokeRuntime(bare('DELETE', `runtimes/${encodeURIComponent(id)}`, cookie), id);
}

function start(id: string, body: string, cookie?: string): Promise<NextResponse> {
  return startGrading(
    withBody(`runtimes/${encodeURIComponent(id)}/grading-requests`, body, cookie),
    id,
  );
}

function requestsList(cookie?: string): NextResponse {
  return listGradingRequests(bare('GET', 'grading-requests', cookie));
}

async function runtimesOf(cookie: string): Promise<Runtime[]> {
  const response = list(cookie);
  expect(response.status).toBe(200);
  const body = (await response.json()) as { runtimes: Runtime[] };
  expect(Object.keys(body)).toEqual(['runtimes']);
  return body.runtimes;
}

async function requestsOf(cookie: string): Promise<GradingRequest[]> {
  const response = requestsList(cookie);
  expect(response.status).toBe(200);
  const body = (await response.json()) as { requests: GradingRequest[] };
  expect(Object.keys(body)).toEqual(['requests']);
  return body.requests;
}

async function runtimeNamed(cookie: string, name: string): Promise<Runtime> {
  const found = (await runtimesOf(cookie)).find((r) => r.name === name);
  if (found === undefined) throw new Error(`no Runtime named ${name}`);
  return found;
}

async function created(cookie: string, name: string): Promise<{ runtime: Runtime; token: string }> {
  const response = await create(JSON.stringify({ name }), cookie);
  expect(response.status).toBe(201);
  return (await response.json()) as { runtime: Runtime; token: string };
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

/** Both lists of a user as JSON text, to show that nothing changed. */
async function snapshot(cookie: string): Promise<string> {
  return JSON.stringify({
    runtimes: await runtimesOf(cookie),
    requests: await requestsOf(cookie),
  });
}

const MB = 1_048_576;
const JSON_RULE = 'The body must be sent as application/json';
const NOT_CONNECTED = 'The Runtime is not connected';
const IN_PROGRESS = 'The Runtime already has a grading request waiting or running';
const NO_SUCH_RUNTIME = 'No such Runtime';
const REFUSED_TYPES = [
  ['text/plain;charset=UTF-8', 'text/plain;charset=UTF-8'],
  ['application/x-www-form-urlencoded', 'application/x-www-form-urlencoded'],
  ['no Content-Type', null],
] as const;

/** A POST with the Content-Type given, or none: then the body is bytes, so none is added. */
function withType(
  path: string,
  body: string,
  contentType: string | null,
  cookie?: string,
): NextRequest {
  if (contentType === null) {
    return new NextRequest(`${BASE}/${path}`, {
      method: 'POST',
      body: new TextEncoder().encode(body),
      headers: headersOf(cookie),
    });
  }
  return new NextRequest(`${BASE}/${path}`, {
    method: 'POST',
    body,
    headers: { 'content-type': contentType, ...headersOf(cookie) },
  });
}

function startAs(
  id: string,
  body: string,
  contentType: string | null,
  cookie?: string,
): Promise<NextResponse> {
  return startGrading(
    withType(`runtimes/${encodeURIComponent(id)}/grading-requests`, body, contentType, cookie),
    id,
  );
}

function createAs(
  body: string,
  contentType: string | null,
  cookie?: string,
): Promise<NextResponse> {
  return createRuntime(withType('runtimes', body, contentType, cookie));
}

/** A JSON object over 1 MB: the fields given plus a padding key. */
function overOneMb(fields: Record<string, unknown>): string {
  return JSON.stringify({ ...fields, padding: 'x'.repeat(MB) });
}

async function expectMessage(
  response: NextResponse,
  status: number,
  code: string,
  message: string,
): Promise<void> {
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error: { code, message } });
}

function stored(
  userId: string,
  id: string,
  createdAt: string,
  runtimeId: string | null = null,
): MockGradingRequest {
  return {
    id,
    runtimeId,
    status: 'done',
    options: { model: 'sonnet', ...DEFAULTS },
    createdAt,
    finishedAt: createdAt,
    counts: { graded: 1, skipped: 0, failed: 0, uploaded: 1, estimatedCostUsd: 0.5 },
    userId,
  };
}

// --- Seed ---

describe('seed', () => {
  it('SEED-01: full@example.com sees the online work-laptop, then the offline home-desktop', async () => {
    const a = await logIn(A);
    const runtimes = await runtimesOf(a.cookie);
    expect(runtimes).toEqual([
      {
        id: expect.stringMatching(UUID_RE),
        name: 'work-laptop',
        online: true,
        createdAt: '2026-12-05T09:00:00.000Z',
        lastUploadAt: '2026-12-10T14:20:00.000Z',
      },
      {
        id: expect.stringMatching(UUID_RE),
        name: 'home-desktop',
        online: false,
        createdAt: '2026-12-02T18:30:00.000Z',
        lastUploadAt: null,
      },
    ]);
    for (const runtime of runtimes) expect(Object.keys(runtime).sort()).toEqual(RUNTIME_KEYS);
  });

  it('SEED-02: full@example.com sees one grading request in each status, newest first', async () => {
    const a = await logIn(A);
    const work = await runtimeNamed(a.cookie, 'work-laptop');
    const home = await runtimeNamed(a.cookie, 'home-desktop');
    const requests = await requestsOf(a.cookie);
    expect(requests).toEqual([
      {
        id: expect.stringMatching(UUID_RE),
        runtimeId: home.id,
        status: 'waiting',
        options: { model: 'sonnet', days: 7, skipChangedWithinMinutes: 30, limit: 20 },
        createdAt: '2026-12-11T10:00:00.000Z',
        finishedAt: null,
      },
      {
        id: expect.stringMatching(UUID_RE),
        runtimeId: home.id,
        status: 'running',
        options: { model: 'opus', days: 3, skipChangedWithinMinutes: 0, limit: 5 },
        createdAt: '2026-12-11T09:55:00.000Z',
        finishedAt: null,
        progress: { done: 2, total: 5 },
      },
      {
        id: expect.stringMatching(UUID_RE),
        runtimeId: work.id,
        status: 'done',
        options: { model: 'sonnet', days: 7, skipChangedWithinMinutes: 30, limit: 20 },
        createdAt: '2026-12-10T14:00:00.000Z',
        finishedAt: '2026-12-10T14:20:00.000Z',
        counts: { graded: 12, skipped: 3, failed: 1, uploaded: 15, estimatedCostUsd: 1.84 },
      },
      {
        id: expect.stringMatching(UUID_RE),
        runtimeId: work.id,
        status: 'failed',
        options: { model: 'haiku', days: 7, skipChangedWithinMinutes: 30, limit: 5 },
        createdAt: '2026-12-09T08:00:00.000Z',
        finishedAt: '2026-12-09T08:00:05.000Z',
        error: 'Another grading run is using this database',
      },
    ]);
    for (const request of requests) {
      expect('counts' in request, request.status).toBe(request.status === 'done');
      expect('error' in request, request.status).toBe(request.status === 'failed');
      expect('progress' in request, request.status).toBe(request.status === 'running');
      expect('userId' in request).toBe(false);
    }
  });

  it('SEED-03: empty@example.com gets no Runtimes and no grading requests', async () => {
    const b = await logIn(B);
    expect(await runtimesOf(b.cookie)).toEqual([]);
    expect(await requestsOf(b.cookie)).toEqual([]);
  });

  it('SEED-04: a user registered on the page gets the seed, with ids of its own', async () => {
    const a = await logIn(A);
    const c = await registerC();
    const cRuntimes = await runtimesOf(c.cookie);
    const cRequests = await requestsOf(c.cookie);
    expect(cRuntimes.map((r) => r.name)).toEqual(['work-laptop', 'home-desktop']);
    expect(cRequests.map((r) => r.status)).toEqual(['waiting', 'running', 'done', 'failed']);
    const aIds = [
      ...(await runtimesOf(a.cookie)).map((r) => r.id),
      ...(await requestsOf(a.cookie)).map((r) => r.id),
    ];
    for (const { id } of [...cRuntimes, ...cRequests]) expect(aIds).not.toContain(id);
  });

  it('SEED-05: the seed is added once', async () => {
    const a = await logIn(A);
    const first = await runtimesOf(a.cookie);
    const requests = await requestsOf(a.cookie);
    const again = await runtimesOf(a.cookie);
    expect(first).toHaveLength(2);
    expect(requests).toHaveLength(4);
    expect(again.map((r) => r.id)).toEqual(first.map((r) => r.id));
    expect((await requestsOf(a.cookie)).map((r) => r.id)).toEqual(requests.map((r) => r.id));
  });

  it('SEED-06: a revoked seeded Runtime does not come back', async () => {
    const a = await logIn(A);
    const work = await runtimeNamed(a.cookie, 'work-laptop');
    expect(revoke(work.id, a.cookie).status).toBe(204);
    const runtimes = await runtimesOf(a.cookie);
    expect(runtimes.map((r) => r.name)).toEqual(['home-desktop']);
    expect(await requestsOf(a.cookie)).toHaveLength(4);
    expect((await runtimesOf(a.cookie)).map((r) => r.name)).toEqual(['home-desktop']);
  });
});

// --- Auth ---

type CookieKind = 'no cookie' | 'an empty cookie' | 'an unknown cookie' | 'a logged-out cookie';
type Call =
  'listRuntimes' | 'createRuntime' | 'revokeRuntime' | 'startGrading' | 'listGradingRequests';

const COOKIE_KINDS: CookieKind[] = [
  'no cookie',
  'an empty cookie',
  'an unknown cookie',
  'a logged-out cookie',
];
const CALLS: Call[] = [
  'listRuntimes',
  'createRuntime',
  'revokeRuntime',
  'startGrading',
  'listGradingRequests',
];

async function cookieOf(kind: CookieKind): Promise<string | undefined> {
  if (kind === 'no cookie') return undefined;
  if (kind === 'an empty cookie') return '';
  if (kind === 'an unknown cookie') return randomUUID();
  const { cookie } = await logIn(A);
  const response = logout(bare('POST', 'auth/logout', cookie));
  expect(response.status).toBe(204);
  return cookie;
}

async function callAs(call: Call, workId: string, cookie?: string): Promise<NextResponse> {
  if (call === 'listRuntimes') return list(cookie);
  if (call === 'createRuntime') return create(JSON.stringify({ name: 'e2e-laptop' }), cookie);
  if (call === 'revokeRuntime') return revoke(workId, cookie);
  if (call === 'startGrading') return start(workId, JSON.stringify({ model: 'sonnet' }), cookie);
  return requestsList(cookie);
}

describe('auth', () => {
  it.each(COOKIE_KINDS.flatMap((kind) => CALLS.map((call) => [call, kind] as const)))(
    'RTAUTH-01: without a valid login, %s answers 401 and changes nothing: %s',
    async (call, kind) => {
      const a = await logIn(A);
      const before = await snapshot(a.cookie);
      const work = await runtimeNamed(a.cookie, 'work-laptop');
      const cookie = await cookieOf(kind);
      await expectError(await callAs(call, work.id, cookie), 401, 'unauthorized');
      const runtimes = await runtimesOf(a.cookie);
      const requests = await requestsOf(a.cookie);
      expect(runtimes).toHaveLength(2);
      expect(requests.map((r) => r.status)).toEqual(['waiting', 'running', 'done', 'failed']);
      expect(await snapshot(a.cookie)).toBe(before);
    },
  );
});

// --- List ---

describe('listRuntimes', () => {
  it('RTLIST-01: newest first, ties by id descending, and only the caller’s', async () => {
    const a = await logIn(A);
    const b = await logIn(B);
    useClock(T);
    const first = await created(b.cookie, 'b-first');
    vi.setSystemTime(T + MINUTE);
    const second = await created(b.cookie, 'b-second');
    const third = await created(b.cookie, 'b-third');
    await created(a.cookie, 'a-only');
    const pair = [second.runtime.id, third.runtime.id].sort().reverse();
    const runtimes = await runtimesOf(b.cookie);
    expect(runtimes.map((r) => r.id)).toEqual([...pair, first.runtime.id]);
    expect(runtimes.map((r) => r.name)).not.toContain('a-only');
  });
});

// --- Create ---

describe('createRuntime', () => {
  it('RTCREATE-01: answers 201 with exactly the new offline Runtime and its token', async () => {
    const a = await logIn(A);
    useClock(T);
    const response = await create(JSON.stringify({ name: 'e2e-laptop' }), a.cookie);
    expect(response.status).toBe(201);
    const body = (await response.json()) as { runtime: Runtime; token: string };
    expect(Object.keys(body).sort()).toEqual(['runtime', 'token']);
    expect(Object.keys(body.runtime).sort()).toEqual(RUNTIME_KEYS);
    expect(body.runtime).toEqual({
      id: expect.stringMatching(UUID_RE),
      name: 'e2e-laptop',
      online: false,
      createdAt: new Date(T).toISOString(),
      lastUploadAt: null,
    });
    expect(body.token).toMatch(TOKEN_RE);
  });

  it('RTCREATE-02: the name is answered and listed trimmed', async () => {
    const a = await logIn(A);
    const { runtime } = await created(a.cookie, '  e2e-laptop  ');
    expect(runtime.name).toBe('e2e-laptop');
    expect((await runtimesOf(a.cookie)).find((r) => r.id === runtime.id)?.name).toBe('e2e-laptop');
  });

  it('RTCREATE-03: a 100-character name is accepted, also inside spaces', async () => {
    const a = await logIn(A);
    const hundred = 'n'.repeat(100);
    for (const name of [hundred, `  ${hundred}  `]) {
      const { runtime } = await created(a.cookie, name);
      expect(runtime.name).toBe(hundred);
    }
  });

  it('RTCREATE-04: a name holding HTML is answered and listed unchanged', async () => {
    const a = await logIn(A);
    const { runtime } = await created(a.cookie, HTML_NAME);
    expect(runtime.name).toBe(HTML_NAME);
    expect((await runtimesOf(a.cookie)).find((r) => r.id === runtime.id)?.name).toBe(HTML_NAME);
  });

  it('RTCREATE-05: two creates give different ids and tokens', async () => {
    const a = await logIn(A);
    const first = await created(a.cookie, 'e2e-laptop');
    const second = await created(a.cookie, 'e2e-laptop');
    expect(second.runtime.id).not.toBe(first.runtime.id);
    expect(second.token).not.toBe(first.token);
  });

  it('RTCREATE-06: the created Runtime is first in the list', async () => {
    const a = await logIn(A);
    useClock(T);
    const { runtime } = await created(a.cookie, 'e2e-laptop');
    expect((await runtimesOf(a.cookie)).map((r) => r.name)).toEqual([
      'e2e-laptop',
      'work-laptop',
      'home-desktop',
    ]);
    expect((await runtimesOf(a.cookie))[0]?.id).toBe(runtime.id);
  });

  it('RTCREATE-07: the token is in no later answer', async () => {
    const a = await logIn(A);
    const { token } = await created(a.cookie, 'e2e-laptop');
    expect(await list(a.cookie).text()).not.toContain(token);
    expect(await requestsList(a.cookie).text()).not.toContain(token);
  });

  it.each([
    ['missing', {}],
    ['a number', { name: 42 }],
    ['empty', { name: '' }],
    ['only spaces', { name: '   ' }],
    ['101 characters', { name: 'a'.repeat(101) }],
    ['a NUL', { name: 'a\u0000b' }],
    ['ESC', { name: 'made-up\u001b[31m' }],
    ['a right-to-left override', { name: 'made-up\u202eruntime' }],
  ])('RTCREATE-08: a refused name answers 400 naming name: %s', async (_what, body) => {
    const a = await logIn(A);
    const before = await snapshot(a.cookie);
    await expectError(await create(JSON.stringify(body), a.cookie), 400, 'bad_request', 'name');
    expect(await snapshot(a.cookie)).toBe(before);
  });

  it.each([
    ['not JSON', 'not json'],
    ['null', 'null'],
    ['an array', '[]'],
  ])(
    'RTCREATE-09: a body that is not a JSON object answers 400 naming body: %s',
    async (_what, body) => {
      const a = await logIn(A);
      const before = await snapshot(a.cookie);
      await expectError(await create(body, a.cookie), 400, 'bad_request', 'body');
      expect(await snapshot(a.cookie)).toBe(before);
    },
  );

  it('RTCREATE-10: a Runtime B creates is listed for B only', async () => {
    const a = await logIn(A);
    const b = await logIn(B);
    const before = await snapshot(a.cookie);
    const { runtime } = await created(b.cookie, 'b-laptop');
    expect((await runtimesOf(b.cookie)).map((r) => r.id)).toEqual([runtime.id]);
    expect(await snapshot(a.cookie)).toBe(before);
  });

  it.each(REFUSED_TYPES)(
    'RTCREATE-11: a body sent as %s answers 400 naming body and stores nothing',
    async (_what, contentType) => {
      const a = await logIn(A);
      const before = await snapshot(a.cookie);
      const body = JSON.stringify({ name: 'e2e-laptop' });
      await expectMessage(
        await createAs(body, contentType, a.cookie),
        400,
        'bad_request',
        JSON_RULE,
      );
      expect(await snapshot(a.cookie)).toBe(before);
      const accepted = await createAs(body, 'application/json; charset=utf-8', a.cookie);
      expect(accepted.status).toBe(201);
    },
  );

  it('RTCREATE-12: a body over 1 MB answers 413 and stores nothing', async () => {
    const a = await logIn(A);
    const before = await snapshot(a.cookie);
    await expectError(
      await create(overOneMb({ name: 'e2e-laptop' }), a.cookie),
      413,
      'payload_too_large',
    );
    expect(await snapshot(a.cookie)).toBe(before);
  });
});

// --- Revoke ---

describe('revokeRuntime', () => {
  it('REVOKE-01: revoking answers 204 with an empty body and the Runtime is gone', async () => {
    const a = await logIn(A);
    const home = await runtimeNamed(a.cookie, 'home-desktop');
    const response = revoke(home.id, a.cookie);
    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    expect((await runtimesOf(a.cookie)).map((r) => r.name)).toEqual(['work-laptop']);
  });

  it('REVOKE-02: its waiting and running requests become failed with Runtime revoked', async () => {
    const a = await logIn(A);
    const home = await runtimeNamed(a.cookie, 'home-desktop');
    const before = (await requestsOf(a.cookie)).filter((r) => r.runtimeId === home.id);
    expect(before.map((r) => r.status)).toEqual(['waiting', 'running']);
    useClock(T);
    expect(revoke(home.id, a.cookie).status).toBe(204);
    const after = await requestsOf(a.cookie);
    for (const old of before) {
      const now = after.find((r) => r.id === old.id);
      expect(now).toEqual({
        id: old.id,
        runtimeId: null,
        status: 'failed',
        options: old.options,
        createdAt: old.createdAt,
        finishedAt: new Date(T).toISOString(),
        error: 'Runtime revoked',
      });
      expect(now !== undefined && 'counts' in now).toBe(false);
    }
  });

  it('REVOKE-10: the seeded running request with progress becomes failed with no progress', async () => {
    const a = await logIn(A);
    const home = await runtimeNamed(a.cookie, 'home-desktop');
    const running = (await requestsOf(a.cookie)).find(
      (r) => r.runtimeId === home.id && r.status === 'running',
    );
    expect(running?.progress).toEqual({ done: 2, total: 5 });
    useClock(T);
    expect(revoke(home.id, a.cookie).status).toBe(204);
    const after = (await requestsOf(a.cookie)).find((r) => r.id === running?.id);
    expect(after?.status).toBe('failed');
    expect(after?.error).toBe('Runtime revoked');
    expect(after !== undefined && 'progress' in after).toBe(false);
  });

  it('REVOKE-03: its done and failed requests keep everything but runtimeId', async () => {
    const a = await logIn(A);
    const work = await runtimeNamed(a.cookie, 'work-laptop');
    const home = await runtimeNamed(a.cookie, 'home-desktop');
    const before = await requestsOf(a.cookie);
    expect(revoke(work.id, a.cookie).status).toBe(204);
    const after = await requestsOf(a.cookie);
    expect(after).toEqual(
      before.map((r) => (r.runtimeId === work.id ? { ...r, runtimeId: null } : r)),
    );
    expect(after.filter((r) => r.runtimeId === home.id).map((r) => r.status)).toEqual([
      'waiting',
      'running',
    ]);
  });

  it('REVOKE-04: revoking the same id twice answers 404 the second time', async () => {
    const a = await logIn(A);
    const home = await runtimeNamed(a.cookie, 'home-desktop');
    expect(revoke(home.id, a.cookie).status).toBe(204);
    await expectError(revoke(home.id, a.cookie), 404, 'not_found');
  });

  it.each([
    ['an unknown uuid', randomUUID()],
    ['not a uuid', 'not-a-uuid'],
    ['a path', '../x'],
  ])('REVOKE-05: an id that names no Runtime answers 404: %s', async (_what, id) => {
    const a = await logIn(A);
    const before = await snapshot(a.cookie);
    await expectError(revoke(id, a.cookie), 404, 'not_found');
    expect(await snapshot(a.cookie)).toBe(before);
  });

  it.each([
    ['empty@example.com revoking work-laptop', 'B', 'work-laptop'],
    ['a registered user revoking home-desktop', 'C', 'home-desktop'],
  ] as const)(
    'REVOKE-06: another user’s Runtime answers 404 and changes nothing: %s',
    async (_what, who, name) => {
      const a = await logIn(A);
      const before = await snapshot(a.cookie);
      const target = await runtimeNamed(a.cookie, name);
      const other = who === 'B' ? await logIn(B) : await registerC();
      await expectError(revoke(target.id, other.cookie), 404, 'not_found');
      expect(await runtimesOf(a.cookie)).toHaveLength(2);
      expect(await snapshot(a.cookie)).toBe(before);
    },
  );

  it('REVOKE-07: revoking one user’s seeded Runtime leaves another user’s seed alone', async () => {
    const a = await logIn(A);
    const c = await registerC();
    const before = await snapshot(c.cookie);
    const work = await runtimeNamed(a.cookie, 'work-laptop');
    expect(revoke(work.id, a.cookie).status).toBe(204);
    expect(await snapshot(c.cookie)).toBe(before);
  });

  it('REVOKE-08: another user’s Runtime, an unknown uuid and an id that is not a uuid answer No such Runtime; production still answers Not found', async () => {
    const a = await logIn(A);
    const b = await logIn(B);
    const work = await runtimeNamed(a.cookie, 'work-laptop');
    for (const response of [
      revoke(work.id, b.cookie),
      revoke(randomUUID(), a.cookie),
      revoke('not-a-uuid', a.cookie),
    ]) {
      await expectMessage(response, 404, 'not_found', NO_SUCH_RUNTIME);
    }
    vi.stubEnv('NODE_ENV', 'production');
    await expectMessage(revoke(work.id, a.cookie), 404, 'not_found', 'Not found');
    await expectMessage(
      await start(work.id, JSON.stringify({ model: 'sonnet' }), a.cookie),
      404,
      'not_found',
      'Not found',
    );
  });

  it('REVOKE-09: the caller’s own Runtime id in upper case revokes it; another user’s still answers 404', async () => {
    const a = await logIn(A);
    const b = await logIn(B);
    const work = await runtimeNamed(a.cookie, 'work-laptop');
    const home = await runtimeNamed(a.cookie, 'home-desktop');

    const requestsBefore = await requestsOf(a.cookie);
    useClock(T);
    expect(revoke(home.id.toUpperCase(), a.cookie).status).toBe(204);
    expect((await runtimesOf(a.cookie)).map((r) => r.name)).toEqual(['work-laptop']);
    const after = await requestsOf(a.cookie);
    expect(after).toEqual(
      requestsBefore.map((r) =>
        r.runtimeId === home.id
          ? {
              id: r.id,
              runtimeId: null,
              status: 'failed',
              options: r.options,
              createdAt: r.createdAt,
              finishedAt: new Date(T).toISOString(),
              error: 'Runtime revoked',
            }
          : r,
      ),
    );
    // The done and failed requests are on work-laptop and keep their runtimeId.
    expect(after.filter((r) => r.runtimeId !== null).map((r) => [r.status, r.runtimeId])).toEqual([
      ['done', work.id],
      ['failed', work.id],
    ]);

    const before = await snapshot(a.cookie);
    await expectMessage(revoke(work.id.toUpperCase(), b.cookie), 404, 'not_found', NO_SUCH_RUNTIME);
    expect(await snapshot(a.cookie)).toBe(before);
  });
});

// --- Start grading ---

describe('startGrading', () => {
  it('START-01: a start on the online Runtime answers 202 with a waiting request', async () => {
    const a = await logIn(A);
    const work = await runtimeNamed(a.cookie, 'work-laptop');
    useClock(T);
    const response = await start(work.id, JSON.stringify({ model: 'sonnet' }), a.cookie);
    expect(response.status).toBe(202);
    const body = (await response.json()) as { request: GradingRequest };
    expect(Object.keys(body)).toEqual(['request']);
    expect(Object.keys(body.request).sort()).toEqual(REQUEST_KEYS);
    expect(body.request).toEqual({
      id: expect.stringMatching(UUID_RE),
      runtimeId: work.id,
      status: 'waiting',
      options: { model: 'sonnet', days: 7, skipChangedWithinMinutes: 30, limit: 20 },
      createdAt: new Date(T).toISOString(),
      finishedAt: null,
    });
  });

  it('START-02: the started request is first and stays waiting', async () => {
    const a = await logIn(A);
    const work = await runtimeNamed(a.cookie, 'work-laptop');
    useClock(T);
    const response = await start(work.id, JSON.stringify({ model: 'sonnet' }), a.cookie);
    expect(response.status).toBe(202);
    const { request } = (await response.json()) as { request: GradingRequest };
    vi.setSystemTime(T + HOUR);
    const requests = await requestsOf(a.cookie);
    expect(requests).toHaveLength(5);
    expect(requests[0]).toEqual(request);
    expect(requests[0]?.status).toBe('waiting');
  });

  it('START-03: given options are stored as given, other keys dropped', async () => {
    const a = await logIn(A);
    const work = await runtimeNamed(a.cookie, 'work-laptop');
    const options = { model: 'claude-sonnet-4-5', days: 3, skipChangedWithinMinutes: 0, limit: 5 };
    const response = await start(work.id, JSON.stringify({ ...options, extra: 'x' }), a.cookie);
    expect(response.status).toBe(202);
    const { request } = (await response.json()) as { request: GradingRequest };
    expect(request.options).toEqual(options);
    expect((await requestsOf(a.cookie))[0]?.options).toEqual(options);
  });

  it('START-19: a start without a model answers 202 with the three limits and no model key', async () => {
    const a = await logIn(A);
    const work = await runtimeNamed(a.cookie, 'work-laptop');
    const response = await start(work.id, '{}', a.cookie);
    expect(response.status).toBe(202);
    const { request } = (await response.json()) as { request: GradingRequest };
    expect(request.options).toEqual({ days: 7, skipChangedWithinMinutes: 30, limit: 20 });
    expect('model' in request.options).toBe(false);
    const [listed] = await requestsOf(a.cookie);
    expect(listed).toEqual(request);
    expect('model' in (listed?.options ?? { model: 'x' })).toBe(false);
  });

  it('START-04: a second start on the same Runtime answers 409 run_in_progress', async () => {
    const a = await logIn(A);
    const work = await runtimeNamed(a.cookie, 'work-laptop');
    const body = JSON.stringify({ model: 'sonnet' });
    expect((await start(work.id, body, a.cookie)).status).toBe(202);
    await expectError(await start(work.id, body, a.cookie), 409, 'run_in_progress');
    expect(await requestsOf(a.cookie)).toHaveLength(5);
  });

  it('START-05: a start on the offline seeded Runtime answers 409 runtime_offline', async () => {
    const a = await logIn(A);
    const home = await runtimeNamed(a.cookie, 'home-desktop');
    const before = await snapshot(a.cookie);
    const body = JSON.stringify({
      model: 'sonnet',
      days: 1,
      skipChangedWithinMinutes: 0,
      limit: 1,
    });
    await expectError(await start(home.id, body, a.cookie), 409, 'runtime_offline');
    expect(await snapshot(a.cookie)).toBe(before);
  });

  it('START-06: a start on a created Runtime answers 409 runtime_offline', async () => {
    const a = await logIn(A);
    const { runtime } = await created(a.cookie, 'e2e-laptop');
    const before = await snapshot(a.cookie);
    const response = await start(runtime.id, JSON.stringify({ model: 'sonnet' }), a.cookie);
    await expectError(response, 409, 'runtime_offline');
    expect(await snapshot(a.cookie)).toBe(before);
  });

  it.each([
    ...(
      [
        ['valid options', JSON.stringify({ model: 'sonnet' }), 'application/json'],
        ['an empty object', '{}', 'application/json'],
        ['a body that is not JSON', 'not json', 'application/json'],
        ['valid options sent as text/plain', JSON.stringify({ model: 'sonnet' }), 'text/plain'],
      ] as const
    ).map(([what, body, type]) => ['not a uuid', what, body, type] as const),
    ...(['B on work-laptop', 'an unknown uuid'] as const).map(
      (target) =>
        [target, 'valid options', JSON.stringify({ model: 'sonnet' }), 'application/json'] as const,
    ),
  ])(
    'START-07: an id that is not a uuid answers 404 whatever the body; another user’s or an unknown uuid with valid options answers 404: %s, %s',
    async (target, _what, body, type) => {
      const a = await logIn(A);
      const b = await logIn(B);
      const work = await runtimeNamed(a.cookie, 'work-laptop');
      const beforeA = await snapshot(a.cookie);
      const beforeB = await snapshot(b.cookie);
      const response =
        target === 'B on work-laptop'
          ? await startAs(work.id, body, type, b.cookie)
          : await startAs(
              target === 'an unknown uuid' ? randomUUID() : 'not-a-uuid',
              body,
              type,
              a.cookie,
            );
      await expectError(response, 404, 'not_found');
      expect(await snapshot(a.cookie)).toBe(beforeA);
      expect(await snapshot(b.cookie)).toBe(beforeB);
    },
  );

  it.each([
    ['a null model', { model: null }, 'model'],
    ['an empty model', { model: '' }, 'model'],
    ['a model starting with -', { model: '-x' }, 'model'],
    ['days as a string', { model: 'sonnet', days: '7' }, 'days'],
    [
      'a negative skip',
      { model: 'sonnet', skipChangedWithinMinutes: -1 },
      'skipChangedWithinMinutes',
    ],
    ['limit 0', { model: 'sonnet', limit: 0 }, 'limit'],
  ])('START-08: bad options answer 400 naming the field: %s', async (_what, body, field) => {
    const a = await logIn(A);
    const work = await runtimeNamed(a.cookie, 'work-laptop');
    const before = await snapshot(a.cookie);
    await expectError(
      await start(work.id, JSON.stringify(body), a.cookie),
      400,
      'bad_request',
      field,
    );
    expect(await snapshot(a.cookie)).toBe(before);
  });

  it.each([
    ['not JSON', 'not json'],
    ['null', 'null'],
    ['an array', '[]'],
  ])(
    'START-09: a body that is not a JSON object answers 400 naming body: %s',
    async (_what, body) => {
      const a = await logIn(A);
      const work = await runtimeNamed(a.cookie, 'work-laptop');
      const before = await snapshot(a.cookie);
      await expectError(await start(work.id, body, a.cookie), 400, 'bad_request', 'body');
      expect(await snapshot(a.cookie)).toBe(before);
    },
  );

  it('START-10: the body is checked before the Runtime’s state', async () => {
    const a = await logIn(A);
    const work = await runtimeNamed(a.cookie, 'work-laptop');
    const home = await runtimeNamed(a.cookie, 'home-desktop');
    await expectError(await start(home.id, 'not json', a.cookie), 400, 'bad_request');
    await expectError(
      await start(home.id, JSON.stringify({ model: '-x' }), a.cookie),
      400,
      'bad_request',
    );
    expect((await start(work.id, JSON.stringify({ model: 'sonnet' }), a.cookie)).status).toBe(202);
    await expectError(
      await start(work.id, JSON.stringify({ model: null }), a.cookie),
      400,
      'bad_request',
    );
    expect(await requestsOf(a.cookie)).toHaveLength(5);
  });

  it('START-11: a Runtime revoked while the body is read answers 404 and stores nothing', async () => {
    const a = await logIn(A);
    const work = await runtimeNamed(a.cookie, 'work-laptop');
    const idsBefore = (await requestsOf(a.cookie)).map((r) => r.id);
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
      },
    });
    const init = {
      method: 'POST',
      body,
      duplex: 'half',
      headers: { 'content-type': 'application/json', ...headersOf(a.cookie) },
    } as ConstructorParameters<typeof NextRequest>[1];
    const pending = startGrading(
      new NextRequest(`${BASE}/runtimes/${work.id}/grading-requests`, init),
      work.id,
    );
    await Promise.resolve();
    expect(revoke(work.id, a.cookie).status).toBe(204);
    if (controller === undefined) throw new Error('the body stream did not start');
    controller.enqueue(new TextEncoder().encode(JSON.stringify({ model: 'sonnet' })));
    controller.close();
    await expectError(await pending, 404, 'not_found');
    const requests = await requestsOf(a.cookie);
    expect(requests.map((r) => r.id)).toEqual(idsBefore);
  });

  it('START-12: two starts at once cannot both pass', async () => {
    const a = await logIn(A);
    const work = await runtimeNamed(a.cookie, 'work-laptop');
    const body = JSON.stringify({ model: 'sonnet' });
    const responses = await Promise.all([
      start(work.id, body, a.cookie),
      start(work.id, body, a.cookie),
    ]);
    expect(responses.map((r) => r.status).sort()).toEqual([202, 409]);
    const conflict = responses.find((r) => r.status === 409);
    if (conflict === undefined) throw new Error('no 409');
    await expectError(conflict, 409, 'run_in_progress');
    expect(await requestsOf(a.cookie)).toHaveLength(5);
  });

  it.each(
    (['B on work-laptop', 'an unknown uuid'] as const).flatMap((target) =>
      (
        [
          ['a null model', JSON.stringify({ model: null })],
          ['a body that is not JSON', 'not json'],
          ['a model starting with -', JSON.stringify({ model: '-x' })],
        ] as const
      ).map(([what, body]) => [target, what, body] as const),
    ),
  )(
    'START-13: the body is checked before the Runtime is looked up: %s, %s answers 400',
    async (target, _what, body) => {
      const a = await logIn(A);
      const b = await logIn(B);
      const work = await runtimeNamed(a.cookie, 'work-laptop');
      const beforeA = await snapshot(a.cookie);
      const beforeB = await snapshot(b.cookie);
      const response =
        target === 'B on work-laptop'
          ? await start(work.id, body, b.cookie)
          : await start(randomUUID(), body, a.cookie);
      await expectError(response, 400, 'bad_request');
      expect(await snapshot(a.cookie)).toBe(beforeA);
      expect(await snapshot(b.cookie)).toBe(beforeB);
    },
  );

  it.each(REFUSED_TYPES)(
    'START-14: a body sent as %s answers 400 naming body, before the offline check',
    async (_what, contentType) => {
      const a = await logIn(A);
      const work = await runtimeNamed(a.cookie, 'work-laptop');
      const home = await runtimeNamed(a.cookie, 'home-desktop');
      const body = JSON.stringify({ model: 'sonnet' });
      const before = await snapshot(a.cookie);
      await expectMessage(
        await startAs(work.id, body, contentType, a.cookie),
        400,
        'bad_request',
        JSON_RULE,
      );
      expect(await snapshot(a.cookie)).toBe(before);
      await expectMessage(
        await startAs(home.id, body, contentType, a.cookie),
        400,
        'bad_request',
        JSON_RULE,
      );
      expect(await snapshot(a.cookie)).toBe(before);
      const accepted = await startAs(work.id, body, 'application/json; charset=utf-8', a.cookie);
      expect(accepted.status).toBe(202);
    },
  );

  it('START-15: a body over 1 MB answers 413 and stores nothing', async () => {
    const a = await logIn(A);
    const work = await runtimeNamed(a.cookie, 'work-laptop');
    const before = await snapshot(a.cookie);
    await expectError(
      await start(work.id, overOneMb({ model: 'sonnet' }), a.cookie),
      413,
      'payload_too_large',
    );
    expect(await snapshot(a.cookie)).toBe(before);
  });

  it('START-16: the 409 messages are the server’s', async () => {
    const a = await logIn(A);
    const work = await runtimeNamed(a.cookie, 'work-laptop');
    const home = await runtimeNamed(a.cookie, 'home-desktop');
    const { runtime } = await created(a.cookie, 'e2e-laptop');
    const body = JSON.stringify({ model: 'sonnet' });
    await expectMessage(
      await start(home.id, body, a.cookie),
      409,
      'runtime_offline',
      NOT_CONNECTED,
    );
    await expectMessage(
      await start(runtime.id, body, a.cookie),
      409,
      'runtime_offline',
      NOT_CONNECTED,
    );
    expect((await start(work.id, body, a.cookie)).status).toBe(202);
    await expectMessage(await start(work.id, body, a.cookie), 409, 'run_in_progress', IN_PROGRESS);
  });

  it('START-17: another user’s Runtime, an unknown uuid and an id that is not a uuid answer No such Runtime', async () => {
    const a = await logIn(A);
    const b = await logIn(B);
    const work = await runtimeNamed(a.cookie, 'work-laptop');
    const body = JSON.stringify({ model: 'sonnet' });
    const answers = [
      await start(work.id, body, b.cookie),
      await start(randomUUID(), body, a.cookie),
      await start('not-a-uuid', body, a.cookie),
    ];
    for (const response of answers) {
      await expectMessage(response, 404, 'not_found', NO_SUCH_RUNTIME);
    }
  });

  it('START-18: the caller’s own Runtime id in upper case starts grading on that Runtime', async () => {
    const a = await logIn(A);
    const work = await runtimeNamed(a.cookie, 'work-laptop');
    const body = JSON.stringify({ model: 'sonnet' });
    const response = await start(work.id.toUpperCase(), body, a.cookie);
    expect(response.status).toBe(202);
    const { request } = (await response.json()) as { request: GradingRequest };
    expect(request.runtimeId).toBe(work.id);
    await expectMessage(await start(work.id, body, a.cookie), 409, 'run_in_progress', IN_PROGRESS);
  });
});

// --- Requests list ---

describe('listGradingRequests', () => {
  it('REQ-01: newest first, ties by id descending', async () => {
    const b = await logIn(B);
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    const [oldest, tieOne, tieTwo] = ids as [string, string, string];
    store.skillScopeMockRuntimes = {
      runtimes: [],
      requests: [
        stored(b.user.id, tieOne, '2026-12-11T00:00:00.000Z'),
        stored(b.user.id, oldest, '2026-12-10T00:00:00.000Z'),
        stored(b.user.id, tieTwo, '2026-12-11T00:00:00.000Z'),
      ],
      seeded: new Set([b.user.id]),
    };
    const ties = [tieOne, tieTwo].sort().reverse();
    expect((await requestsOf(b.cookie)).map((r) => r.id)).toEqual([...ties, oldest]);
  });

  it('REQ-02: at most the 20 newest, and only the caller’s', async () => {
    const a = await logIn(A);
    const b = await logIn(B);
    const bRequests = Array.from({ length: 25 }, (_, i) =>
      stored(b.user.id, randomUUID(), new Date(T - i * MINUTE).toISOString()),
    );
    const aRequests = Array.from({ length: 3 }, (_, i) =>
      stored(a.user.id, randomUUID(), new Date(T + (i + 1) * MINUTE).toISOString()),
    );
    store.skillScopeMockRuntimes = {
      runtimes: [],
      requests: [...aRequests, ...[...bRequests].reverse()],
      seeded: new Set([a.user.id]),
    };
    const requests = await requestsOf(b.cookie);
    expect(requests.map((r) => r.id)).toEqual(bRequests.slice(0, 20).map((r) => r.id));
    for (const request of requests) expect('userId' in request).toBe(false);
  });

  it('REQ-03: a request one user starts is not in another user’s list', async () => {
    const a = await logIn(A);
    const c = await registerC();
    const work = await runtimeNamed(a.cookie, 'work-laptop');
    const response = await start(work.id, JSON.stringify({ model: 'sonnet' }), a.cookie);
    expect(response.status).toBe(202);
    const { request } = (await response.json()) as { request: GradingRequest };
    const cRequests = await requestsOf(c.cookie);
    expect(cRequests).toHaveLength(4);
    const aIds = (await requestsOf(a.cookie)).map((r) => r.id);
    expect(aIds).toContain(request.id);
    for (const { id } of cRequests) expect(aIds).not.toContain(id);
  });
});

// --- Production ---

async function allFive(cookie: string | undefined, workId: string): Promise<NextResponse[]> {
  return [
    list(cookie),
    await create(JSON.stringify({ name: 'e2e-laptop' }), cookie),
    revoke(workId, cookie),
    await start(workId, JSON.stringify({ model: 'sonnet' }), cookie),
    requestsList(cookie),
  ];
}

describe('production', () => {
  it('RTPROD-01: with no login every function answers 404 not_found', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    for (const response of await allFive(undefined, randomUUID())) {
      await expectError(response, 404, 'not_found');
    }
  });

  it('RTPROD-02: with a valid login every function answers 404 and stores nothing', async () => {
    const a = await logIn(A);
    const work = await runtimeNamed(a.cookie, 'work-laptop');
    const before = await snapshot(a.cookie);
    vi.stubEnv('NODE_ENV', 'production');
    for (const response of await allFive(a.cookie, work.id)) {
      await expectError(response, 404, 'not_found');
    }
    vi.unstubAllEnvs();
    expect(await snapshot(a.cookie)).toBe(before);
  });
});
