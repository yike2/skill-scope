import { randomBytes, randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import { compare, hash } from 'bcryptjs';
import { decodeProtectedHeader, jwtVerify, SignJWT, UnsecuredJWT } from 'jose';
import type { JWTPayload } from 'jose';
import { NextRequest, NextResponse } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import type { ErrorBody, User } from '../api.ts';
import { LOGIN_COOKIE } from '../login-check.ts';
import { login, logout, me, register, requireUser } from './auth.ts';
import { closeDb, query } from './db.ts';
import { TEST_DATABASE_URL, testDatabaseInCi, usePostgres } from './test-db.ts';

// Pass-through, so calls can be counted while the real bcrypt still runs.
vi.mock('bcryptjs', async (importOriginal) => {
  const original = await importOriginal<typeof import('bcryptjs')>();
  return { ...original, hash: vi.fn(original.hash), compare: vi.fn(original.compare) };
});

const BASE = 'http://localhost/api/auth';
const VALID_PASSWORD = 'valid-password';
const LOGIN_MAX_AGE = 2592000; // 30 days
const MAX_BODY_BYTES = 1_048_576;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const BCRYPT_12_RE = /^\$2[aby]\$12\$/;
const WRONG_LOGIN_BODY: ErrorBody = {
  error: { code: 'unauthorized', message: 'Wrong email or password' },
};
const INTERNAL_BODY: ErrorBody = { error: { code: 'internal', message: 'Internal error' } };

let secret: string;
let info: MockInstance<typeof console.info>;
let warn: MockInstance<typeof console.warn>;
let error: MockInstance<typeof console.error>;

beforeEach(() => {
  secret = randomBytes(32).toString('base64url');
  vi.stubEnv('AUTH_SECRET', secret);
  info = vi.spyOn(console, 'info').mockImplementation(() => {});
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  error = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.mocked(hash).mockClear();
  vi.mocked(compare).mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

// --- Helpers ---

function freshEmail(tag: string): string {
  return `${tag}-${randomUUID()}@example.com`;
}

/** A unique lower-case email of exactly `length` UTF-16 units. */
function emailOfLength(length: number): string {
  const tag = randomUUID();
  const domain = '@example.com';
  return tag + 'x'.repeat(length - tag.length - domain.length) + domain;
}

function mixedCase(text: string): string {
  return [...text].map((c, i) => (i % 2 === 0 ? c.toUpperCase() : c)).join('');
}

function post(path: string, body: string, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(`${BASE}/${path}`, {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function withCookie(path: string, method: string, value: string, name = LOGIN_COOKIE): NextRequest {
  return new NextRequest(`${BASE}/${path}`, { method, headers: { cookie: `${name}=${value}` } });
}

function noCookie(path: string, method: string): NextRequest {
  return new NextRequest(`${BASE}/${path}`, { method });
}

function registerWith(body: unknown): Promise<NextResponse> {
  return register(post('register', JSON.stringify(body)));
}

function loginWith(body: unknown): Promise<NextResponse> {
  return login(post('login', JSON.stringify(body)));
}

/** Every argument of every call of a spy, as console would print it, in one string. */
function logged(spy: MockInstance): string {
  return spy.mock.calls
    .flat()
    .map((arg) => inspect(arg, { depth: null }))
    .join('\n');
}

function key(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

/** A JWT with iat now and a 30-day exp unless the claims say otherwise. */
function signJwt(claims: JWTPayload, signingSecret = secret, alg = 'HS256'): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ iat: now, exp: now + LOGIN_MAX_AGE, ...claims })
    .setProtectedHeader({ alg })
    .sign(key(signingSecret));
}

function otherSecret(): string {
  return randomBytes(32).toString('base64url');
}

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

function expectNoCookie(response: NextResponse): void {
  expect(response.cookies.get(LOGIN_COOKIE)).toBeUndefined();
}

/** Asserts the exact 500 body and no cookie; answers the body text for leak checks. */
async function expectInternal(response: NextResponse): Promise<string> {
  expect(response.status).toBe(500);
  const text = await response.text();
  expect(JSON.parse(text)).toEqual(INTERNAL_BODY);
  expectNoCookie(response);
  return text;
}

async function expectWrongLogin(response: NextResponse): Promise<void> {
  expect(response.status).toBe(401);
  expect(await response.json()).toEqual(WRONG_LOGIN_BODY);
  expectNoCookie(response);
}

/**
 * The raw set-cookie header: the `__Host-` name and no `Domain`, which the prefix forbids and
 * the parsed cookie does not show (scope decision 12 of #60).
 */
function expectHostPrefixHeader(response: NextResponse): void {
  const headers = response.headers.getSetCookie();
  expect(headers).toHaveLength(1);
  const [header = ''] = headers;
  // Only the name: the header's value is the login JWT, kept out of failure messages.
  const name = header.slice(0, header.indexOf('=') + 1);
  expect(name).toBe('__Host-skill_scope_login=');
  expect(header).not.toMatch(/domain=/i);
}

function expectLoginCookie(response: NextResponse): string {
  expectHostPrefixHeader(response);
  const cookie = response.cookies.get(LOGIN_COOKIE);
  expect(cookie).toMatchObject({
    value: expect.stringMatching(/.+/),
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: LOGIN_MAX_AGE,
  });
  return cookie?.value ?? '';
}

async function userOf(response: NextResponse): Promise<User> {
  const body = (await response.json()) as { user: User };
  return body.user;
}

type MakeRequest = (path: string, method: string) => NextRequest;

interface CookieAnswer {
  name: string;
  response: NextResponse;
  warnings: number;
  warned: string;
}

/** Calls requireUser, me and logout in turn; requireUser must answer a NextResponse. */
async function cookieAnswers(make: MakeRequest): Promise<CookieAnswer[]> {
  const calls: [string, () => Promise<User | NextResponse>][] = [
    ['requireUser', () => requireUser(make('me', 'GET'))],
    ['me', () => me(make('me', 'GET'))],
    ['logout', () => logout(make('logout', 'POST'))],
  ];
  const answers: CookieAnswer[] = [];
  for (const [name, call] of calls) {
    warn.mockClear();
    const result = await call();
    expect(result, name).toBeInstanceOf(NextResponse);
    answers.push({
      name,
      response: result as NextResponse,
      warnings: warn.mock.calls.length,
      warned: logged(warn),
    });
  }
  return answers;
}

/** 401 unauthorized from all three, no cookie, and a warning (or none) not holding `hidden`. */
async function expectAllUnauthorized(
  make: MakeRequest,
  warns: boolean,
  hidden?: string,
): Promise<void> {
  for (const answer of await cookieAnswers(make)) {
    await expectError(answer.response, 401, 'unauthorized');
    expectNoCookie(answer.response);
    expect(answer.warnings, answer.name).toBe(warns ? 1 : 0);
    if (hidden !== undefined) expect(answer.warned).not.toContain(hidden);
  }
}

testDatabaseInCi('AUTH-CI-01');

// --- Unit (no DB) ---

describe('unit (no DB)', () => {
  beforeEach(async () => {
    vi.stubEnv('DATABASE_URL', '');
    await closeDb();
  });

  describe('bodies (register and login)', () => {
    async function bothRefuse(
      body: () => string,
      status: number,
      code: string,
      field?: string,
      headers?: Record<string, string>,
    ): Promise<void> {
      const bodies: ErrorBody[] = [];
      for (const [path, fn] of [
        ['register', register],
        ['login', login],
      ] as const) {
        warn.mockClear();
        const response = await fn(post(path, body(), headers));
        bodies.push(await expectError(response, status, code, field));
        expectNoCookie(response);
        expect(warn, path).not.toHaveBeenCalled();
      }
      expect(bodies[0]).toEqual(bodies[1]);
    }

    function validBody(): string {
      return JSON.stringify({ email: freshEmail('body'), password: VALID_PASSWORD });
    }

    /** A JSON object of exactly `bytes` UTF-8 bytes, padded with a run of `é` in a `pad` field. */
    function bodyOfBytes(bytes: number, fields: Record<string, string>): string {
      const missing = bytes - Buffer.byteLength(JSON.stringify({ ...fields, pad: '' }), 'utf8');
      const pad = 'é'.repeat(Math.floor(missing / 2)) + 'a'.repeat(missing % 2);
      const body = JSON.stringify({ ...fields, pad });
      expect(Buffer.byteLength(body, 'utf8')).toBe(bytes);
      return body;
    }

    it('AUTH-U-01: a body that is not JSON answers 400 naming body', async () => {
      await bothRefuse(() => 'not json', 400, 'bad_request', 'body');
    });

    it('AUTH-U-02: JSON null answers 400 naming body', async () => {
      await bothRefuse(() => 'null', 400, 'bad_request', 'body');
    });

    it('AUTH-U-03: a JSON array answers 400 naming body', async () => {
      await bothRefuse(() => '[]', 400, 'bad_request', 'body');
    });

    it('AUTH-U-04: a JSON string and a JSON number answer 400 naming body', async () => {
      await bothRefuse(() => '"x"', 400, 'bad_request', 'body');
      await bothRefuse(() => '42', 400, 'bad_request', 'body');
    });

    it('AUTH-U-05: a missing email answers 400 naming email', async () => {
      await bothRefuse(
        () => JSON.stringify({ password: VALID_PASSWORD }),
        400,
        'bad_request',
        'email',
      );
    });

    it('AUTH-U-06: an email that is not a string answers 400 naming email', async () => {
      await bothRefuse(
        () => JSON.stringify({ email: 42, password: VALID_PASSWORD }),
        400,
        'bad_request',
        'email',
      );
    });

    it('AUTH-U-07: a missing password answers 400 naming password', async () => {
      await bothRefuse(
        () => JSON.stringify({ email: freshEmail('u07') }),
        400,
        'bad_request',
        'password',
      );
    });

    it('AUTH-U-08: a password that is not a string answers 400 naming password', async () => {
      await bothRefuse(
        () => JSON.stringify({ email: freshEmail('u08'), password: 12345678 }),
        400,
        'bad_request',
        'password',
      );
    });

    it('AUTH-U-09: a content-length over 1 MB answers 413 payload_too_large', async () => {
      await bothRefuse(validBody, 413, 'payload_too_large', undefined, {
        'content-length': String(MAX_BODY_BYTES + 1),
      });
    });

    it('AUTH-U-10: a body over 1 MB in UTF-8 bytes with no content-length answers 413', async () => {
      const body = bodyOfBytes(MAX_BODY_BYTES + 1, {
        email: freshEmail('u10'),
        password: VALID_PASSWORD,
      });
      expect(body.length).toBeLessThan(MAX_BODY_BYTES);
      for (const [path, fn] of [
        ['register', register],
        ['login', login],
      ] as const) {
        warn.mockClear();
        const request = post(path, body);
        expect(request.headers.get('content-length')).toBeNull();
        const response = await fn(request);
        await expectError(response, 413, 'payload_too_large');
        expectNoCookie(response);
        expect(warn, path).not.toHaveBeenCalled();
      }
    });

    it('AUTH-U-11: a body of exactly 1 MB is not refused as too large', async () => {
      const body = bodyOfBytes(MAX_BODY_BYTES, { email: freshEmail('u11'), password: 'abcdefg' });
      const registered = await register(post('register', body));
      await expectError(registered, 400, 'bad_request', 'password');
      expectNoCookie(registered);
      warn.mockClear();
      await expectWrongLogin(await login(post('login', body)));
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it('AUTH-U-37: a content-length of exactly 1 MB is not refused as too large', async () => {
      const response = await register(
        post('register', JSON.stringify({ email: freshEmail('u37'), password: 'abcdefg' }), {
          'content-length': String(MAX_BODY_BYTES),
        }),
      );
      await expectError(response, 400, 'bad_request', 'password');
      expectNoCookie(response);
    });

    it('AUTH-U-38: a body sent as another content type answers 400 naming body, with no query', async () => {
      const body = () =>
        new TextEncoder().encode(
          JSON.stringify({ email: freshEmail('u38'), password: VALID_PASSWORD }),
        );
      for (const contentType of ['text/plain', undefined, 'application/x-www-form-urlencoded']) {
        for (const [path, fn] of [
          ['register', register],
          ['login', login],
        ] as const) {
          vi.mocked(hash).mockClear();
          vi.mocked(compare).mockClear();
          warn.mockClear();
          // A byte body, so no content-type is added when none is given.
          const request = new NextRequest(`${BASE}/${path}`, {
            method: 'POST',
            body: body(),
            headers: contentType === undefined ? {} : { 'content-type': contentType },
          });
          expect(request.headers.get('content-type')).toBe(contentType ?? null);
          const response = await fn(request);
          await expectError(response, 400, 'bad_request', 'body');
          expectNoCookie(response);
          expect(warn, `${path} ${contentType}`).not.toHaveBeenCalled();
          expect(hash, `${path} ${contentType}`).not.toHaveBeenCalled();
          expect(compare, `${path} ${contentType}`).not.toHaveBeenCalled();
        }
      }
    });

    it('AUTH-U-39: application/json with a charset is accepted as JSON', async () => {
      const headers = { 'content-type': 'application/json; charset=utf-8' };
      const body = () => JSON.stringify({ email: freshEmail('u39'), password: 'abcdefg' });
      const registered = await register(post('register', body(), headers));
      await expectError(registered, 400, 'bad_request', 'password');
      expectNoCookie(registered);
      await expectWrongLogin(await login(post('login', body(), headers)));
    });

    it('AUTH-U-40: a streamed body is refused with 413 once past 1 MB, without reading the rest', async () => {
      const CHUNK = 65_536; // 16 chunks are exactly 1 MB; the 17th passes the limit
      const SENTINEL_PULL = 20; // never reached by a reader that stops after the 17th chunk
      for (const [path, fn] of [
        ['register', register],
        ['login', login],
      ] as const) {
        let pulls = 0;
        let cancelled = false;
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            pulls += 1;
            if (pulls >= SENTINEL_PULL) {
              controller.error(new Error('read past the 1 MB limit'));
              return;
            }
            controller.enqueue(new Uint8Array(CHUNK).fill(0x20));
          },
          cancel() {
            cancelled = true;
          },
        });
        const request = new NextRequest(`${BASE}/${path}`, {
          method: 'POST',
          body: stream,
          headers: { 'content-type': 'application/json' },
          duplex: 'half',
        } as ConstructorParameters<typeof NextRequest>[1]);
        expect(request.headers.get('content-length')).toBeNull();
        const response = await fn(request);
        await expectError(response, 413, 'payload_too_large');
        expectNoCookie(response);
        expect(pulls, path).toBeLessThan(SENTINEL_PULL);
        expect(cancelled, path).toBe(true);
      }
    });
  });

  describe('register only', () => {
    async function refused(body: unknown, field: string): Promise<void> {
      const response = await registerWith(body);
      await expectError(response, 400, 'bad_request', field);
      expectNoCookie(response);
    }

    it('AUTH-U-12: an email without @ answers 400 naming email', async () => {
      await refused(
        { email: `u12-${randomUUID()}.example.com`, password: VALID_PASSWORD },
        'email',
      );
    });

    it('AUTH-U-13: an email of only spaces answers 400 naming email', async () => {
      await refused({ email: '   ', password: VALID_PASSWORD }, 'email');
    });

    it('AUTH-U-14: an email holding NUL answers 400 naming email, not 500', async () => {
      await refused({ email: 'a\u0000b@example.com', password: VALID_PASSWORD }, 'email');
    });

    it('AUTH-U-15: an email of 255 characters after trim answers 400 naming email, not 500', async () => {
      await refused({ email: `  ${emailOfLength(255)} `, password: VALID_PASSWORD }, 'email');
    });

    it('AUTH-U-16: an email of 254 characters after trim passes the email checks', async () => {
      const email = `  ${emailOfLength(254).toUpperCase()} `;
      await expectInternal(await registerWith({ email, password: VALID_PASSWORD }));
    });

    it('AUTH-U-17: a 7-byte password answers 400 naming password', async () => {
      await refused({ email: freshEmail('u17'), password: 'abcdefg' }, 'password');
    });

    it('AUTH-U-18: 73-byte passwords, counted in UTF-8 bytes, answer 400 naming password', async () => {
      for (const password of ['a'.repeat(73), 'é'.repeat(36) + 'a']) {
        expect(Buffer.byteLength(password, 'utf8')).toBe(73);
        await refused({ email: freshEmail('u18'), password }, 'password');
      }
    });

    it('AUTH-U-19: passwords of exactly 8 and 72 bytes pass the length check', async () => {
      for (const password of ['é'.repeat(4), 'é'.repeat(36)]) {
        await expectInternal(await registerWith({ email: freshEmail('u19'), password }));
      }
    });
  });

  describe('login only (the one 401, no query)', () => {
    async function wrongLoginNoQuery(email: string, password: string, hidden = email) {
      warn.mockClear();
      vi.mocked(hash).mockClear();
      vi.mocked(compare).mockClear();
      await expectWrongLogin(await loginWith({ email, password }));
      expect(warn).toHaveBeenCalledTimes(1);
      expect(logged(warn)).not.toContain(hidden);
      expect(logged(warn)).not.toContain(password);
      expect(hash).not.toHaveBeenCalled();
      expect(compare).not.toHaveBeenCalled();
    }

    it('AUTH-U-20: a 7-byte password answers the one 401 with no query', async () => {
      await wrongLoginNoQuery(freshEmail('u20'), 'abcdefg');
    });

    it('AUTH-U-21: 73-byte passwords answer the one 401 with no query', async () => {
      await wrongLoginNoQuery(freshEmail('u21'), 'a'.repeat(73));
      await wrongLoginNoQuery(freshEmail('u21'), 'é'.repeat(36) + 'a');
    });

    it('AUTH-U-22: an email holding NUL answers the one 401 with no query', async () => {
      const tag = randomUUID();
      await wrongLoginNoQuery(`${tag}\u0000x@example.com`, VALID_PASSWORD, tag);
    });

    it('AUTH-U-23: an email of 255 characters answers the one 401 with no query', async () => {
      await wrongLoginNoQuery(emailOfLength(255), VALID_PASSWORD);
    });
  });

  describe('login cookie (requireUser, me, logout)', () => {
    it('AUTH-U-24: no cookie answers 401 with no warning', async () => {
      await expectAllUnauthorized(noCookie, false);
    });

    it('AUTH-U-25: an empty cookie value answers 401 with no warning', async () => {
      await expectAllUnauthorized((path, method) => withCookie(path, method, ''), false);
    });

    it('AUTH-U-26: a valid JWT in a cookie of another name answers 401, not 500', async () => {
      const token = await signJwt({ sub: randomUUID() });
      await expectAllUnauthorized(
        (path, method) => withCookie(path, method, token, 'other_login'),
        false,
      );
    });

    it('AUTH-U-27: a value that is not a JWT answers 401 and warns without the value', async () => {
      const value = randomUUID();
      await expectAllUnauthorized((path, method) => withCookie(path, method, value), true, value);
    });

    it('AUTH-U-28: a JWT signed with another secret answers 401 and warns without it', async () => {
      const token = await signJwt({ sub: randomUUID() }, otherSecret());
      await expectAllUnauthorized((path, method) => withCookie(path, method, token), true, token);
    });

    it('AUTH-U-29: an expired JWT answers 401 and warns without it', async () => {
      const now = Math.floor(Date.now() / 1000);
      const token = await signJwt({ sub: randomUUID(), iat: now - 7200, exp: now - 3600 });
      await expectAllUnauthorized((path, method) => withCookie(path, method, token), true, token);
    });

    it('AUTH-U-30: alg none and HS512 tokens answer 401 and warn without them', async () => {
      const unsecured = new UnsecuredJWT({ sub: randomUUID() })
        .setIssuedAt()
        .setExpirationTime('30d')
        .encode();
      const hs512 = await signJwt({ sub: randomUUID() }, secret, 'HS512');
      for (const token of [unsecured, hs512]) {
        await expectAllUnauthorized((path, method) => withCookie(path, method, token), true, token);
      }
    });

    it('AUTH-U-31: a sub that is not a uuid, or no sub, answers 401, not 500', async () => {
      for (const token of [await signJwt({ sub: 'not-a-uuid' }), await signJwt({})]) {
        await expectAllUnauthorized((path, method) => withCookie(path, method, token), true, token);
      }
    });

    it('AUTH-U-32: a valid JWT with no database answers 500 internal, not 401', async () => {
      const token = await signJwt({ sub: randomUUID() });
      for (const answer of await cookieAnswers((path, method) => withCookie(path, method, token))) {
        await expectInternal(answer.response);
      }
    });
  });

  describe('configuration', () => {
    /** Every exported function answers the exact 500; answers the body texts and error logs. */
    async function allInternal(): Promise<{ bodies: string[]; errors: string }> {
      const token = await signJwt({ sub: randomUUID() }, otherSecret());
      const cookie: MakeRequest = (path, method) => withCookie(path, method, token);
      const calls: [string, () => Promise<User | NextResponse>][] = [
        ['requireUser', () => requireUser(cookie('me', 'GET'))],
        ['me', () => me(cookie('me', 'GET'))],
        ['logout', () => logout(cookie('logout', 'POST'))],
        ['register', () => registerWith({ email: freshEmail('cfg'), password: VALID_PASSWORD })],
        ['login', () => loginWith({ email: freshEmail('cfg'), password: VALID_PASSWORD })],
      ];
      const bodies: string[] = [];
      let errors = '';
      for (const [name, call] of calls) {
        error.mockClear();
        const result = await call();
        expect(result, name).toBeInstanceOf(NextResponse);
        bodies.push(await expectInternal(result as NextResponse));
        expect(error, name).toHaveBeenCalled();
        expect(logged(error), name).toContain('AUTH_SECRET');
        errors += logged(error) + '\n';
      }
      return { bodies, errors };
    }

    it('AUTH-U-33: AUTH_SECRET unset or empty answers 500 internal, never 401', async () => {
      for (const value of [undefined, '']) {
        vi.stubEnv('AUTH_SECRET', value);
        await allInternal();
      }
    });

    it('AUTH-U-34: an AUTH_SECRET of 31 bytes answers 500 internal and is never shown', async () => {
      const short = randomBytes(16).toString('hex').slice(0, 31);
      vi.stubEnv('AUTH_SECRET', short);
      const { bodies, errors } = await allInternal();
      for (const body of bodies) expect(body).not.toContain(short);
      expect(errors).not.toContain(short);
      expect(logged(warn)).not.toContain(short);
      expect(logged(info)).not.toContain(short);
    });

    it('AUTH-U-35: an AUTH_SECRET of exactly 32 UTF-8 bytes is accepted', async () => {
      for (const value of [randomBytes(16).toString('hex').slice(0, 32), 'é'.repeat(16)]) {
        expect(Buffer.byteLength(value, 'utf8')).toBe(32);
        vi.stubEnv('AUTH_SECRET', value);
        const response = await me(withCookie('me', 'GET', randomUUID()));
        await expectError(response, 401, 'unauthorized');
        expectNoCookie(response);
      }
    });

    it('AUTH-U-36: DATABASE_URL unset: login answers 500 internal and logs no credentials', async () => {
      vi.stubEnv('DATABASE_URL', undefined);
      const email = freshEmail('u36');
      const password = 'twelve-bytes';
      expect(Buffer.byteLength(password, 'utf8')).toBe(12);
      await expectInternal(await loginWith({ email, password }));
      expect(error).toHaveBeenCalled();
      expect(logged(error)).not.toContain(email);
      expect(logged(error)).not.toContain(password);
    });
  });
});

// --- Integration (TEST_DATABASE_URL) ---

describe.skipIf(!TEST_DATABASE_URL)('against Postgres', { timeout: 20_000 }, () => {
  usePostgres();

  interface Registered {
    email: string;
    password: string;
    user: User;
    cookie: string;
  }

  async function registered(tag: string, password = VALID_PASSWORD): Promise<Registered> {
    const email = freshEmail(tag);
    const response = await registerWith({ email, password });
    expect(response.status).toBe(201);
    const cookie = expectLoginCookie(response);
    return { email, password, user: await userOf(response), cookie };
  }

  async function usersWithEmail(email: string): Promise<number> {
    const rows = await query<{ n: number }>(
      'SELECT count(*)::int AS n FROM users WHERE email = $1',
      [email],
    );
    return rows[0]?.n ?? -1;
  }

  it('AUTH-I-01: register answers 201 with the user and no password', async () => {
    const unique = randomUUID();
    const response = await registerWith({
      email: `  Reg-${unique}@Example.COM `,
      password: VALID_PASSWORD,
    });
    expect(response.status).toBe(201);
    const text = await response.text();
    expect(text).not.toContain(VALID_PASSWORD);
    expect(text).not.toContain('$2');
    const body = JSON.parse(text) as { user: User };
    expect(Object.keys(body)).toEqual(['user']);
    expect(Object.keys(body.user).sort()).toEqual(['createdAt', 'email', 'id']);
    expect(body.user.id).toMatch(UUID_RE);
    expect(body.user.email).toBe(`reg-${unique}@example.com`);
    expect(new Date(body.user.createdAt).toISOString()).toBe(body.user.createdAt);
  });

  it('AUTH-I-02: register sets the login cookie with a 30-day HS256 JWT for the user', async () => {
    const { user, cookie } = await registered('i02');
    expect(decodeProtectedHeader(cookie).alg).toBe('HS256');
    const { payload } = await jwtVerify(cookie, key(secret));
    expect(payload.sub).toBe(user.id);
    expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBe(LOGIN_MAX_AGE);
  });

  it('AUTH-I-03: the stored row holds a cost-12 bcrypt hash, not the password', async () => {
    const { user, password } = await registered('i03');
    const rows = await query<{ email: string; password_hash: string }>(
      'SELECT email, password_hash FROM users WHERE id = $1',
      [user.id],
    );
    expect(rows).toHaveLength(1);
    const [row] = rows;
    if (row === undefined) throw new Error('no row');
    expect(row.email).toBe(user.email);
    expect(row.email).toBe(row.email.toLowerCase());
    expect(row.password_hash).toMatch(BCRYPT_12_RE);
    expect(row.password_hash).not.toBe(password);
    expect(await compare(password, row.password_hash)).toBe(true);
  });

  it('AUTH-I-04: passwords of exactly 8 and 72 bytes register and log in', async () => {
    for (const password of ['é'.repeat(4), 'é'.repeat(36)]) {
      const { email } = await registered('i04', password);
      expect((await loginWith({ email, password })).status).toBe(200);
    }
  });

  it('AUTH-I-05: an email of exactly 254 characters registers, lower-cased, and logs in', async () => {
    const email = emailOfLength(254).toUpperCase();
    const response = await registerWith({ email, password: VALID_PASSWORD });
    expect(response.status).toBe(201);
    const user = await userOf(response);
    expect(user.email).toBe(email.toLowerCase());
    expect(await usersWithEmail(email.toLowerCase())).toBe(1);
    const loggedIn = await loginWith({ email, password: VALID_PASSWORD });
    expect(loggedIn.status).toBe(200);
    expect((await userOf(loggedIn)).id).toBe(user.id);
  });

  it('AUTH-I-07: an email registered earlier, in other case and spacing, answers 409', async () => {
    const { email } = await registered('i07');
    const response = await registerWith({
      email: `  ${email.toUpperCase()} `,
      password: VALID_PASSWORD,
    });
    await expectError(response, 409, 'email_taken');
    expectNoCookie(response);
    expect(await usersWithEmail(email)).toBe(1);
    expect(error).not.toHaveBeenCalled();
  });

  it('AUTH-I-08: two registers of one email at once: one 201, one 409', async () => {
    const email = freshEmail('i08');
    const responses = await Promise.all([
      registerWith({ email, password: VALID_PASSWORD }),
      registerWith({ email, password: VALID_PASSWORD }),
    ]);
    const created = responses.filter((r) => r.status === 201);
    const taken = responses.filter((r) => r.status !== 201);
    expect(created).toHaveLength(1);
    expect(taken).toHaveLength(1);
    const [winner] = created;
    const [loser] = taken;
    if (winner === undefined || loser === undefined) throw new Error('expected two answers');
    expectLoginCookie(winner);
    await expectError(loser, 409, 'email_taken');
    expectNoCookie(loser);
    expect(await usersWithEmail(email)).toBe(1);
  });

  it('AUTH-I-09: register with AUTH_SECRET unset answers 500 and stores no user', async () => {
    vi.stubEnv('AUTH_SECRET', undefined);
    const email = freshEmail('i09');
    await expectInternal(await registerWith({ email, password: VALID_PASSWORD }));
    expect(await usersWithEmail(email)).toBe(0);
  });

  it('AUTH-I-10: login with the right password, mixed case and spaces, answers 200', async () => {
    const { email, password, user } = await registered('i10');
    const response = await loginWith({ email: `  ${mixedCase(email)} `, password });
    expect(response.status).toBe(200);
    const cookie = expectLoginCookie(response);
    expect(await userOf(response)).toEqual(user);
    const { payload } = await jwtVerify(cookie, key(secret));
    expect(payload.sub).toBe(user.id);
  });

  it('AUTH-I-11: a wrong password, an unknown email and an email without @ answer one 401', async () => {
    const { email } = await registered('i11');
    const attempts = [
      { email, password: 'wrong-password' },
      { email: freshEmail('i11-unknown'), password: VALID_PASSWORD },
      { email: `i11-${randomUUID()}.example.com`, password: VALID_PASSWORD },
    ];
    for (const attempt of attempts) {
      warn.mockClear();
      await expectWrongLogin(await loginWith(attempt));
      expect(warn).toHaveBeenCalledTimes(1);
      expect(logged(warn)).not.toContain(attempt.email);
      expect(logged(warn)).not.toContain(attempt.password);
    }
  });

  it('AUTH-I-12: a 73-byte password whose first 72 bytes match does not log in', async () => {
    const password = 'a'.repeat(72);
    const { email } = await registered('i12', password);
    expect((await loginWith({ email, password })).status).toBe(200);
    await expectWrongLogin(await loginWith({ email, password: password + 'b' }));
  });

  it('AUTH-I-13: requireUser and me answer the user of a register or login cookie', async () => {
    const { email, password, user, cookie } = await registered('i13');
    expect(await requireUser(withCookie('me', 'GET', cookie))).toEqual(user);
    const loginCookie = expectLoginCookie(await loginWith({ email, password }));
    for (const value of [cookie, loginCookie]) {
      const response = await me(withCookie('me', 'GET', value));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ user });
    }
  });

  it('AUTH-I-14: logout answers 204 and clears the cookie with the same attributes', async () => {
    const { cookie } = await registered('i14');
    const response = await logout(withCookie('logout', 'POST', cookie));
    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    expectHostPrefixHeader(response);
    expect(response.cookies.get(LOGIN_COOKIE)).toMatchObject({
      value: '',
      maxAge: 0,
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
    });
  });

  it('AUTH-I-15: a valid JWT for a deleted user answers 401', async () => {
    const { user, cookie } = await registered('i15');
    await query('DELETE FROM users WHERE id = $1', [user.id]);
    await expectAllUnauthorized((path, method) => withCookie(path, method, cookie), true, cookie);
  });

  it('AUTH-I-16: logs and answers leak no credentials, hash, secret or JWT', async () => {
    const email = freshEmail('i16');
    const unknownEmail = freshEmail('i16-unknown');
    const password = VALID_PASSWORD;
    const bodies: string[] = [];

    const registeredResponse = await registerWith({ email, password });
    expect(registeredResponse.status).toBe(201);
    const registerJwt = expectLoginCookie(registeredResponse);
    const user = JSON.parse(await registeredResponse.text()) as { user: User };
    bodies.push(JSON.stringify(user));
    expect(info).toHaveBeenCalledWith('auth: user registered', { userId: user.user.id });

    const loggedIn = await loginWith({ email, password });
    expect(loggedIn.status).toBe(200);
    const loginJwt = expectLoginCookie(loggedIn);
    bodies.push(await loggedIn.text());
    expect(info).toHaveBeenCalledWith('auth: login', { userId: user.user.id });

    const wrongPassword = await loginWith({ email, password: 'wrong-password' });
    const unknown = await loginWith({ email: unknownEmail, password });
    const meAnswer = await me(withCookie('me', 'GET', loginJwt));
    const loggedOut = await logout(withCookie('logout', 'POST', loginJwt));
    const garbage = await me(withCookie('me', 'GET', 'garbage'));
    for (const response of [wrongPassword, unknown, garbage]) expectNoCookie(response);
    for (const response of [wrongPassword, unknown, meAnswer, loggedOut, garbage]) {
      bodies.push(await response.text());
    }

    const [row] = await query<{ password_hash: string }>(
      'SELECT password_hash FROM users WHERE id = $1',
      [user.user.id],
    );
    if (row === undefined) throw new Error('no row');

    expect(error).not.toHaveBeenCalled();
    const logs = logged(info) + '\n' + logged(warn);
    for (const hidden of [
      email,
      unknownEmail,
      password,
      row.password_hash,
      secret,
      registerJwt,
      loginJwt,
    ]) {
      expect(logs).not.toContain(hidden);
    }
    for (const body of bodies) {
      for (const hidden of [password, row.password_hash, secret, registerJwt, loginJwt]) {
        expect(body).not.toContain(hidden);
      }
    }
  });

  it('AUTH-I-17: an unknown email still costs one bcrypt compare', async () => {
    const password = VALID_PASSWORD;
    await expectWrongLogin(await loginWith({ email: freshEmail('i17'), password }));
    expect(compare).toHaveBeenCalledTimes(1);
    expect(compare).toHaveBeenCalledWith(password, expect.stringMatching(BCRYPT_12_RE));
  });

  it('AUTH-I-18: a valid login JWT under the old, unprefixed cookie name answers 401', async () => {
    // Signed here, not read through expectLoginCookie, so only the name under test can fail.
    const response = await registerWith({ email: freshEmail('i18'), password: VALID_PASSWORD });
    expect(response.status).toBe(201);
    const { id } = await userOf(response);
    const token = await signJwt({ sub: id });
    expect(await requireUser(withCookie('me', 'GET', token))).toMatchObject({ id });
    await expectAllUnauthorized(
      (path, method) => withCookie(path, method, token, 'skill_scope_login'),
      false,
    );
  });
});
