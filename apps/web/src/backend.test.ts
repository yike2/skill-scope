import { randomBytes, randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import type { SkippedSession } from '@skill-scope/grader';
import { NextRequest } from 'next/server';
import type { NextResponse } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import * as authorizeRoute from '../app/api/authorizations/[userCode]/authorize/route.ts';
import * as denyRoute from '../app/api/authorizations/[userCode]/deny/route.ts';
import * as authorizationRoute from '../app/api/authorizations/[userCode]/route.ts';
import * as authorizationsRoute from '../app/api/authorizations/route.ts';
import * as tokenRoute from '../app/api/authorizations/token/route.ts';
import * as loginRoute from '../app/api/auth/login/route.ts';
import * as logoutRoute from '../app/api/auth/logout/route.ts';
import * as meRoute from '../app/api/auth/me/route.ts';
import * as registerRoute from '../app/api/auth/register/route.ts';
import * as gradingRequestsRoute from '../app/api/grading-requests/route.ts';
import * as outputsRoute from '../app/api/outputs/route.ts';
import * as reportRoute from '../app/api/report/route.ts';
import * as startRoute from '../app/api/runtimes/[id]/grading-requests/route.ts';
import * as runtimeRoute from '../app/api/runtimes/[id]/route.ts';
import * as runtimesRoute from '../app/api/runtimes/route.ts';
import * as uploadsRoute from '../app/api/uploads/route.ts';
import type { ErrorBody, NewAuthorization, Runtime, TokenPoll, Upload } from './api.ts';
import { backend } from './backend.ts';
import { LOGIN_COOKIE } from './login-check.ts';
import { login as mockLogin } from './mock/auth.ts';
import { createAuthorization, pollToken } from './mock/authorizations.ts';
import { listRuntimes as mockListRuntimes } from './mock/runtimes.ts';
import { listUploads as mockListUploads } from './mock/uploads.ts';
import testAccounts from './mock/test-accounts.json';

const BASE = 'http://localhost/api';
const A = 'full@example.com';
const NEW_PASSWORD = 'valid-password';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const INTERNAL_BODY: ErrorBody = { error: { code: 'internal', message: 'Internal error' } };
const INVALID_TOKEN_BODY: ErrorBody = {
  error: { code: 'unauthorized', message: 'Not a valid Runtime token' },
};

interface MockAuthState {
  registered: unknown[];
  logins: Map<string, string>;
}

const store = globalThis as typeof globalThis & {
  skillScopeMockAuth?: MockAuthState;
  skillScopeMockAuthorizations?: { requests: Map<string, unknown> };
  skillScopeMockRuntimes?: unknown;
};

let logs: MockInstance[];

/**
 * Empties the mock's state in place: auth and authorizations bind their state at load, so deleting
 * their globalThis keys would leave the modules holding the old objects. Runtimes read it lazily.
 */
function resetMock(): void {
  if (store.skillScopeMockAuth !== undefined) {
    store.skillScopeMockAuth.registered.length = 0;
    store.skillScopeMockAuth.logins.clear();
  }
  store.skillScopeMockAuthorizations?.requests.clear();
  delete store.skillScopeMockRuntimes;
}

beforeEach(() => {
  vi.stubEnv('DATABASE_URL', '');
  vi.stubEnv('AUTH_SECRET', randomBytes(32).toString('base64url'));
  vi.stubEnv('USE_MOCK', undefined);
  logs = [
    vi.spyOn(console, 'error').mockImplementation(() => {}),
    vi.spyOn(console, 'warn').mockImplementation(() => {}),
    vi.spyOn(console, 'info').mockImplementation(() => {}),
  ];
  resetMock();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

// --- Helpers ---

function passwordOf(email: string): string {
  const found = testAccounts.find((a) => a.email === email);
  if (found === undefined) throw new Error(`test account ${email} missing`);
  return found.password;
}

function headersOf(cookie?: string, extra: Record<string, string> = {}): Record<string, string> {
  return cookie === undefined ? extra : { cookie: `${LOGIN_COOKIE}=${cookie}`, ...extra };
}

function bare(method: string, path: string, cookie?: string): NextRequest {
  return new NextRequest(`${BASE}/${path}`, { method, headers: headersOf(cookie) });
}

function jsonPost(
  path: string,
  body: unknown,
  cookie?: string,
  extra: Record<string, string> = {},
): NextRequest {
  return new NextRequest(`${BASE}/${path}`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: headersOf(cookie, { 'content-type': 'application/json', ...extra }),
  });
}

function jsonDelete(path: string, body: unknown, cookie?: string): NextRequest {
  return new NextRequest(`${BASE}/${path}`, {
    method: 'DELETE',
    body: JSON.stringify(body),
    headers: headersOf(cookie, { 'content-type': 'application/json' }),
  });
}

function credentialsOf(email: string): { email: string; password: string } {
  return { email, password: passwordOf(email) };
}

function freshEmail(tag: string): string {
  return `${tag}-${randomUUID()}@example.com`;
}

/** A login cookie of the mock itself (a uuid, not a JWT), taken without backend(). */
async function mockCookie(email = A): Promise<string> {
  const response = await mockLogin(jsonPost('auth/login', credentialsOf(email)));
  const value = response.cookies.get(LOGIN_COOKIE)?.value;
  if (value === undefined || value === '') throw new Error(`no mock login cookie for ${email}`);
  return value;
}

async function mockRuntimeId(cookie: string, name: string): Promise<string> {
  const { runtimes } = (await mockListRuntimes(bare('GET', 'runtimes', cookie)).json()) as {
    runtimes: Runtime[];
  };
  const found = runtimes.find((r) => r.name === name);
  if (found === undefined) throw new Error(`no mock Runtime named ${name}`);
  return found.id;
}

async function mockUploadsOf(cookie: string): Promise<Upload[]> {
  const response = mockListUploads(bare('GET', 'uploads', cookie));
  expect(response.status).toBe(200);
  return ((await response.json()) as { uploads: Upload[] }).uploads;
}

/** A pending browser authorization, created with the mock's CLI route directly. */
async function pending(): Promise<NewAuthorization> {
  const response = await createAuthorization(jsonPost('authorizations', { name: 'laptop' }));
  expect(response.status).toBe(201);
  return (await response.json()) as NewAuthorization;
}

async function pollOf(deviceCode: string): Promise<TokenPoll> {
  const response = await pollToken(jsonPost('authorizations/token', { deviceCode }));
  expect(response.status).toBe(200);
  return (await response.json()) as TokenPoll;
}

/** A well-formed Runtime token, built at run time. */
function wellFormedToken(): string {
  return `ssr_${randomBytes(32).toString('base64url')}`;
}

function oneOutputBody(): { outputs: SkippedSession[] } {
  return {
    outputs: [
      {
        status: 'skipped',
        sessionId: randomUUID(),
        reason: 'session_too_long',
        chars: 500_001,
        limit: 400_000,
      },
    ],
  };
}

function loggedText(): string {
  return logs.flatMap((spy) => spy.mock.calls.map((call) => inspect(call, { depth: 10 }))).join();
}

async function expectError(response: Response, status: number, code: string): Promise<void> {
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error: { code, message: expect.any(String) } });
}

function expectNoCookie(response: NextResponse): void {
  expect(response.cookies.get(LOGIN_COOKIE)).toBeUndefined();
}

async function backendLogin(email = A): Promise<NextResponse> {
  return backend().login(jsonPost('auth/login', credentialsOf(email)));
}

// --- The switch ---

describe('the switch', () => {
  it('BE-01: with USE_MOCK=1 a test account logs in with a mock login cookie and a fresh email registers', async () => {
    vi.stubEnv('USE_MOCK', '1');
    const response = await backendLogin();
    expect(response.status).toBe(200);
    const cookie = response.cookies.get(LOGIN_COOKIE)?.value;
    expect(cookie).toMatch(UUID_RE);
    const registered = await backend().register(
      jsonPost('auth/register', { email: freshEmail('be01'), password: NEW_PASSWORD }),
    );
    expect(registered.status).toBe(201);
  });

  it('BE-02: with USE_MOCK=1 storeUploads answers 404 whatever it is sent, and stores nothing', async () => {
    vi.stubEnv('USE_MOCK', '1');
    const cookie = await mockCookie();
    const before = await mockUploadsOf(cookie);
    const answers = [
      await backend().storeUploads(jsonPost('uploads', oneOutputBody())),
      await backend().storeUploads(
        jsonPost('uploads', oneOutputBody(), undefined, {
          authorization: `Bearer ${wellFormedToken()}`,
        }),
      ),
      await backend().storeUploads(jsonPost('uploads', oneOutputBody(), cookie)),
    ];
    for (const response of answers) await expectError(response, 404, 'not_found');
    expect(await mockUploadsOf(cookie)).toEqual(before);
  });

  it.each([
    ['unset', undefined],
    ['empty', ''],
    ['0', '0'],
    ['true', 'true'],
    ['yes', 'yes'],
    ['a space before 1', ' 1'],
    ['a space after 1', '1 '],
  ])(
    'BE-03: with USE_MOCK %s a test account never logs in: the server answers 500 with no database',
    async (_what, value) => {
      vi.stubEnv('USE_MOCK', value);
      const response = await backendLogin();
      expect(response.status).not.toBe(200);
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual(INTERNAL_BODY);
      expectNoCookie(response);
      expect(loggedText()).not.toContain(passwordOf(A));
    },
  );

  it('BE-04: USE_MOCK is read on every call', async () => {
    vi.stubEnv('USE_MOCK', '1');
    expect((await backendLogin()).status).toBe(200);
    vi.stubEnv('USE_MOCK', '');
    const server = await backendLogin();
    expect(server.status).toBe(500);
    expect(await server.json()).toEqual(INTERNAL_BODY);
    vi.stubEnv('USE_MOCK', '1');
    expect((await backendLogin()).status).toBe(200);
  });

  it.each([
    ['no Authorization', () => ({})],
    ['an empty Authorization', () => ({ authorization: '' })],
    ['Basic', () => ({ authorization: `Basic ${randomBytes(16).toString('base64')}` })],
    ['bearer in lower case', () => ({ authorization: `bearer ${wellFormedToken()}` })],
    [
      'Bearer and a value without ssr_',
      () => ({ authorization: `Bearer ${randomBytes(32).toString('base64url')}` }),
    ],
  ] as const)(
    'BE-05: without USE_MOCK storeUploads answers 401 and reads no body: %s',
    async (_what, authorization) => {
      const request = jsonPost('uploads', oneOutputBody(), undefined, authorization());
      const response = await backend().storeUploads(request);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual(INVALID_TOKEN_BODY);
      expect(request.bodyUsed).toBe(false);
    },
  );

  it('BE-05: without USE_MOCK storeUploads answers 401 and reads no body: a mock login cookie and no Authorization', async () => {
    const request = jsonPost('uploads', oneOutputBody(), await mockCookie());
    const response = await backend().storeUploads(request);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(INVALID_TOKEN_BODY);
    expect(request.bodyUsed).toBe(false);
  });
});

// --- Production ---

describe('production', () => {
  it('BE-06: with NODE_ENV=production and USE_MOCK=1 every mock route answers 404 with no cookie', async () => {
    vi.stubEnv('USE_MOCK', '1');
    const cookie = await mockCookie();
    const work = await mockRuntimeId(cookie, 'work-laptop');
    const home = await mockRuntimeId(cookie, 'home-desktop');
    const created = await pending();
    vi.stubEnv('NODE_ENV', 'production');
    const b = backend();
    const answers: [string, NextResponse][] = [
      [
        'register',
        await b.register(
          jsonPost('auth/register', { email: freshEmail('be06'), password: NEW_PASSWORD }),
        ),
      ],
      ['login', await b.login(jsonPost('auth/login', credentialsOf(A)))],
      ['me', await b.me(bare('GET', 'auth/me', cookie))],
      ['logout', await b.logout(bare('POST', 'auth/logout', cookie))],
      ['listRuntimes', await b.listRuntimes(bare('GET', 'runtimes', cookie))],
      ['createRuntime', await b.createRuntime(jsonPost('runtimes', { name: 'e2e' }, cookie))],
      ['revokeRuntime', await b.revokeRuntime(bare('DELETE', `runtimes/${home}`, cookie), home)],
      [
        'startGrading',
        await b.startGrading(
          jsonPost(`runtimes/${work}/grading-requests`, { model: 'sonnet' }, cookie),
          work,
        ),
      ],
      ['listGradingRequests', await b.listGradingRequests(bare('GET', 'grading-requests', cookie))],
      ['listUploads', await b.listUploads(bare('GET', 'uploads', cookie))],
      ['storeUploads', await b.storeUploads(jsonPost('uploads', oneOutputBody(), cookie))],
      ['report', await b.report(bare('GET', 'report', cookie))],
      [
        'deleteOutputs',
        await b.deleteOutputs(
          jsonDelete('outputs', { sessionIds: ['00000000-0000-4000-8000-000000000002'] }, cookie),
        ),
      ],
      [
        'createAuthorization',
        await b.createAuthorization(jsonPost('authorizations', { name: 'laptop' })),
      ],
      [
        'pollToken',
        await b.pollToken(jsonPost('authorizations/token', { deviceCode: created.deviceCode })),
      ],
    ];
    for (const [name, response] of answers) {
      expect(response.status, name).toBe(404);
      expect(await response.json(), name).toEqual({
        error: { code: 'not_found', message: expect.any(String) },
      });
      expectNoCookie(response);
    }
  });

  it('BE-07: with NODE_ENV=production and no USE_MOCK, production serves the server, not the mock', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const login = await backendLogin();
    expect(login.status).toBe(500);
    expect(await login.json()).toEqual(INTERNAL_BODY);
    const upload = await backend().storeUploads(jsonPost('uploads', oneOutputBody()));
    expect(upload.status).toBe(401);
    expect(await upload.json()).toEqual(INVALID_TOKEN_BODY);
  });
});

// --- Browser authorization page routes ---

type PageCall = 'readAuthorization' | 'authorize' | 'deny';
const PAGE_CALLS: PageCall[] = ['readAuthorization', 'authorize', 'deny'];

function callPage(call: PageCall, userCode: string, cookie?: string): Promise<NextResponse> {
  const b = backend();
  const code = encodeURIComponent(userCode);
  if (call === 'readAuthorization') {
    return Promise.resolve(
      b.readAuthorization(bare('GET', `authorizations/${code}`, cookie), userCode),
    );
  }
  const path = `authorizations/${code}/${call === 'authorize' ? 'authorize' : 'deny'}`;
  return Promise.resolve(b[call](bare('POST', path, cookie), userCode));
}

describe('browser authorization page routes', () => {
  it('BE-08: without USE_MOCK they answer 401 with no cookie and with a mock login cookie', async () => {
    const created = await pending();
    const cookie = await mockCookie();
    for (const call of PAGE_CALLS) {
      for (const sent of [undefined, cookie]) {
        await expectError(await callPage(call, created.userCode, sent), 401, 'unauthorized');
      }
    }
    expect(await pollOf(created.deviceCode)).toEqual({ status: 'pending' });
  });

  it('BE-09: with USE_MOCK=1 a mock login reads and authorizes the request', async () => {
    vi.stubEnv('USE_MOCK', '1');
    const created = await pending();
    const cookie = await mockCookie();
    const read = await callPage('readAuthorization', created.userCode, cookie);
    expect(read.status).toBe(200);
    expect(
      ((await read.json()) as { authorization: { status: string } }).authorization.status,
    ).toBe('pending');
    const authorized = await callPage('authorize', created.userCode, cookie);
    expect(authorized.status).toBe(200);
    expect(await pollOf(created.deviceCode)).toEqual({
      status: 'authorized',
      token: expect.stringMatching(/^ssr_[A-Za-z0-9_-]{43}$/),
      email: A,
    });
  });

  it('BE-10: with NODE_ENV=production and USE_MOCK=1 they answer 404, before any login check', async () => {
    vi.stubEnv('USE_MOCK', '1');
    const created = await pending();
    const cookie = await mockCookie();
    vi.stubEnv('NODE_ENV', 'production');
    for (const call of PAGE_CALLS) {
      for (const sent of [undefined, cookie]) {
        await expectError(await callPage(call, created.userCode, sent), 404, 'not_found');
      }
    }
    vi.unstubAllEnvs();
    expect(await pollOf(created.deviceCode)).toEqual({ status: 'pending' });
  });

  it('BE-11: with NODE_ENV=production and no USE_MOCK they are the server: 401, not 404', async () => {
    const created = await pending();
    const cookie = await mockCookie();
    vi.stubEnv('NODE_ENV', 'production');
    for (const call of PAGE_CALLS) {
      for (const sent of [undefined, cookie]) {
        await expectError(await callPage(call, created.userCode, sent), 401, 'unauthorized');
      }
    }
  });
});

// --- Browser authorization CLI routes ---

/** The number of requests the mock holds. */
function mockRequestCount(): number {
  return store.skillScopeMockAuthorizations?.requests.size ?? 0;
}

describe('browser authorization CLI routes', () => {
  it.each([
    ['NODE_ENV=test', undefined],
    ['NODE_ENV=production', 'production'],
  ])(
    'BE-12: without USE_MOCK (%s) create and poll are the server (500 with no database), not the mock',
    async (_what, nodeEnv) => {
      const created = await pending();
      const before = mockRequestCount();
      if (nodeEnv !== undefined) vi.stubEnv('NODE_ENV', nodeEnv);
      const b = backend();
      const create = await b.createAuthorization(jsonPost('authorizations', { name: 'laptop' }));
      expect(create.status).toBe(500);
      expect(await create.json()).toEqual(INTERNAL_BODY);
      const poll = await b.pollToken(
        jsonPost('authorizations/token', { deviceCode: created.deviceCode }),
      );
      expect(poll.status).toBe(500);
      expect(await poll.json()).toEqual(INTERNAL_BODY);
      expect(mockRequestCount()).toBe(before);
    },
  );

  it('BE-13: with USE_MOCK=1 create and poll are the mock', async () => {
    vi.stubEnv('USE_MOCK', '1');
    const b = backend();
    const create = await b.createAuthorization(jsonPost('authorizations', { name: 'laptop' }));
    expect(create.status).toBe(201);
    const { deviceCode } = (await create.json()) as NewAuthorization;
    const poll = await b.pollToken(jsonPost('authorizations/token', { deviceCode }));
    expect(poll.status).toBe(200);
    expect(await poll.json()).toEqual({ status: 'pending' });
  });
});

// --- Route handlers go through the switch ---

type RouteCall = () => Promise<Response>;

function params<T>(value: T): { params: Promise<T> } {
  return { params: Promise.resolve(value) };
}

async function pageRoute(kind: 'read' | 'authorize' | 'deny', cookie: string): Promise<Response> {
  const { userCode } = await pending();
  const code = encodeURIComponent(userCode);
  if (kind === 'read') {
    return authorizationRoute.GET(
      bare('GET', `authorizations/${code}`, cookie),
      params({ userCode }),
    );
  }
  const route = kind === 'authorize' ? authorizeRoute : denyRoute;
  return route.POST(bare('POST', `authorizations/${code}/${kind}`, cookie), params({ userCode }));
}

// [route, the mock's status, the server's status (no database here), the call]
const ROUTES: [string, number, number, RouteCall][] = [
  [
    'POST auth/register',
    201,
    500,
    () =>
      registerRoute.POST(
        jsonPost('auth/register', { email: freshEmail('route01'), password: NEW_PASSWORD }),
      ),
  ],
  ['POST auth/login', 200, 500, () => loginRoute.POST(jsonPost('auth/login', credentialsOf(A)))],
  [
    'POST auth/logout',
    204,
    401,
    async () => logoutRoute.POST(bare('POST', 'auth/logout', await mockCookie())),
  ],
  ['GET auth/me', 200, 401, async () => meRoute.GET(bare('GET', 'auth/me', await mockCookie()))],
  [
    'GET runtimes',
    200,
    401,
    async () => runtimesRoute.GET(bare('GET', 'runtimes', await mockCookie())),
  ],
  [
    'POST runtimes',
    201,
    401,
    async () => runtimesRoute.POST(jsonPost('runtimes', { name: 'e2e' }, await mockCookie())),
  ],
  [
    'DELETE runtimes/[id]',
    204,
    401,
    async () => {
      const cookie = await mockCookie();
      const id = await mockRuntimeId(cookie, 'home-desktop');
      return runtimeRoute.DELETE(bare('DELETE', `runtimes/${id}`, cookie), params({ id }));
    },
  ],
  [
    'POST runtimes/[id]/grading-requests',
    202,
    401,
    async () => {
      const cookie = await mockCookie();
      const id = await mockRuntimeId(cookie, 'work-laptop');
      return startRoute.POST(
        jsonPost(`runtimes/${id}/grading-requests`, { model: 'sonnet' }, cookie),
        params({ id }),
      );
    },
  ],
  [
    'GET grading-requests',
    200,
    401,
    async () => gradingRequestsRoute.GET(bare('GET', 'grading-requests', await mockCookie())),
  ],
  [
    'GET uploads',
    200,
    401,
    async () => uploadsRoute.GET(bare('GET', 'uploads', await mockCookie())),
  ],
  ['GET report', 200, 401, async () => reportRoute.GET(bare('GET', 'report', await mockCookie()))],
  [
    'DELETE outputs',
    204,
    401,
    async () =>
      outputsRoute.DELETE(
        jsonDelete(
          'outputs',
          { sessionIds: ['00000000-0000-4000-8000-000000000002'] },
          await mockCookie(),
        ),
      ),
  ],
  ['GET authorizations/[userCode]', 200, 401, async () => pageRoute('read', await mockCookie())],
  [
    'POST authorizations/[userCode]/authorize',
    200,
    401,
    async () => pageRoute('authorize', await mockCookie()),
  ],
  [
    'POST authorizations/[userCode]/deny',
    200,
    401,
    async () => pageRoute('deny', await mockCookie()),
  ],
  ['POST uploads', 404, 401, () => uploadsRoute.POST(jsonPost('uploads', oneOutputBody()))],
  [
    'POST authorizations',
    201,
    500,
    () => authorizationsRoute.POST(jsonPost('authorizations', { name: 'laptop' })),
  ],
  [
    'POST authorizations/token',
    200,
    500,
    async () =>
      tokenRoute.POST(
        jsonPost('authorizations/token', { deviceCode: (await pending()).deviceCode }),
      ),
  ],
];

describe('route handlers', () => {
  it.each(ROUTES)(
    'ROUTE-01: %s answers the mock with USE_MOCK=1 and the server without it',
    async (_route, mockStatus, serverStatus, call) => {
      vi.stubEnv('USE_MOCK', '1');
      expect((await call()).status, 'with USE_MOCK=1').toBe(mockStatus);
      resetMock();
      vi.stubEnv('USE_MOCK', undefined);
      expect((await call()).status, 'without USE_MOCK').toBe(serverStatus);
    },
  );
});
