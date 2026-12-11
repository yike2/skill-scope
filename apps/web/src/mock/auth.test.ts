import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import type { NextResponse } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ErrorBody, User } from '../api.ts';
import { LOGIN_COOKIE } from '../login-check.ts';
import { login, logout, me, register } from './auth.ts';
import testAccounts from './test-accounts.json';

const BASE = 'http://localhost/api/auth';
const VALID_PASSWORD = 'valid-password';

function freshEmail(tag: string): string {
  return `${tag}-${randomUUID()}@example.com`;
}

function account(email: string): (typeof testAccounts)[number] {
  const found = testAccounts.find((a) => a.email === email);
  if (found === undefined) throw new Error(`test account ${email} missing`);
  return found;
}

function post(path: string, body: string): NextRequest {
  return new NextRequest(`${BASE}/${path}`, {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/json' },
  });
}

function withCookie(path: string, method: string, value: string): NextRequest {
  return new NextRequest(`${BASE}/${path}`, {
    method,
    headers: { cookie: `${LOGIN_COOKIE}=${value}` },
  });
}

function registerWith(body: unknown): Promise<NextResponse> {
  return register(post('register', JSON.stringify(body)));
}

function loginWith(body: unknown): Promise<NextResponse> {
  return login(post('login', JSON.stringify(body)));
}

function loginCookieOf(response: NextResponse): string {
  const value = response.cookies.get(LOGIN_COOKIE)?.value;
  if (value === undefined || value === '') throw new Error('no login cookie in the answer');
  return value;
}

async function userOf(response: NextResponse): Promise<User> {
  const body = (await response.json()) as { user: User };
  expect(JSON.stringify(body)).not.toContain('"password"');
  return body.user;
}

function expectCookieSet(response: NextResponse): void {
  expect(response.cookies.get(LOGIN_COOKIE)).toMatchObject({
    value: expect.stringMatching(/.+/),
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 2592000,
  });
}

function expectNoCookie(response: NextResponse): void {
  expect(response.cookies.get(LOGIN_COOKIE)).toBeUndefined();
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

async function rejectedRegister(
  response: NextResponse,
  status: number,
  code: string,
  field?: string,
): Promise<void> {
  await expectError(response, status, code, field);
  expectNoCookie(response);
}

describe('register', () => {
  it('REG-01: a new email with a valid password answers 201 with the user', async () => {
    const email = freshEmail('reg01');
    const response = await registerWith({ email, password: VALID_PASSWORD });
    expect(response.status).toBe(201);
    const user = await userOf(response);
    expect(typeof user.id).toBe('string');
    expect(user.id).not.toBe('');
    expect(user.email).toBe(email);
    expect(Number.isNaN(Date.parse(user.createdAt))).toBe(false);
    expect(new Date(user.createdAt).toISOString()).toBe(user.createdAt);
  });

  it('REG-02: a new email with a valid password sets the login cookie', async () => {
    const response = await registerWith({ email: freshEmail('reg02'), password: VALID_PASSWORD });
    expectCookieSet(response);
  });

  it('REG-03: the cookie from a register works for me', async () => {
    const email = freshEmail('reg03');
    const registered = await registerWith({ email, password: VALID_PASSWORD });
    const registeredUser = await userOf(registered);
    const response = me(withCookie('me', 'GET', loginCookieOf(registered)));
    expect(response.status).toBe(200);
    const user = await userOf(response);
    expect(user.id).toBe(registeredUser.id);
    expect(user.email).toBe(email);
  });

  it('REG-04: a user registered in this process logs in', async () => {
    const email = freshEmail('reg04');
    const registeredUser = await userOf(await registerWith({ email, password: VALID_PASSWORD }));
    const response = await loginWith({ email, password: VALID_PASSWORD });
    expect(response.status).toBe(200);
    expect((await userOf(response)).id).toBe(registeredUser.id);
  });

  it('REG-05: the email is trimmed, then lower-cased', async () => {
    const unique = randomUUID();
    const response = await registerWith({
      email: `  New-${unique}@Example.COM `,
      password: VALID_PASSWORD,
    });
    expect(response.status).toBe(201);
    expect((await userOf(response)).email).toBe(`new-${unique}@example.com`);
  });

  it('REG-06: a password of 4 two-byte characters (8 bytes) is accepted', async () => {
    const response = await registerWith({
      email: freshEmail('reg06'),
      password: 'é'.repeat(4),
    });
    expect(response.status).toBe(201);
  });

  it('REG-07: a password of 72 bytes is accepted', async () => {
    const response = await registerWith({ email: freshEmail('reg07'), password: 'a'.repeat(72) });
    expect(response.status).toBe(201);
  });

  it('REG-08: the password is not trimmed (6 letters and 2 spaces are 8 bytes)', async () => {
    const response = await registerWith({ email: freshEmail('reg08'), password: ' abcdef ' });
    expect(response.status).toBe(201);
  });

  it('REG-09: a body that is not JSON answers 400 naming body', async () => {
    const response = await register(post('register', 'not json'));
    await rejectedRegister(response, 400, 'bad_request', 'body');
  });

  it('REG-10: a JSON array body answers 400 naming body', async () => {
    const response = await register(post('register', '[]'));
    await rejectedRegister(response, 400, 'bad_request', 'body');
  });

  it('REG-11: a JSON null body answers 400 naming body', async () => {
    const response = await register(post('register', 'null'));
    await rejectedRegister(response, 400, 'bad_request', 'body');
  });

  it('REG-12: a missing email answers 400 naming email', async () => {
    const response = await registerWith({ password: VALID_PASSWORD });
    await rejectedRegister(response, 400, 'bad_request', 'email');
  });

  it('REG-13: an email that is not a string answers 400 naming email', async () => {
    const response = await registerWith({ email: 42, password: VALID_PASSWORD });
    await rejectedRegister(response, 400, 'bad_request', 'email');
  });

  it('REG-14: a missing password answers 400 naming password', async () => {
    const response = await registerWith({ email: freshEmail('reg14') });
    await rejectedRegister(response, 400, 'bad_request', 'password');
  });

  it('REG-15: a password that is not a string answers 400 naming password', async () => {
    const response = await registerWith({ email: freshEmail('reg15'), password: 12345678 });
    await rejectedRegister(response, 400, 'bad_request', 'password');
  });

  it('REG-16: an email without @ answers 400 naming email', async () => {
    const response = await registerWith({
      email: `reg16-${randomUUID()}.example.com`,
      password: VALID_PASSWORD,
    });
    await rejectedRegister(response, 400, 'bad_request', 'email');
  });

  it('REG-17: an email of only spaces answers 400 naming email', async () => {
    const response = await registerWith({ email: '   ', password: VALID_PASSWORD });
    await rejectedRegister(response, 400, 'bad_request', 'email');
  });

  it('REG-18: a password of 7 bytes answers 400 naming password', async () => {
    const response = await registerWith({ email: freshEmail('reg18'), password: 'a'.repeat(7) });
    await rejectedRegister(response, 400, 'bad_request', 'password');
  });

  it('REG-19: a password of 73 bytes answers 400 naming password', async () => {
    const response = await registerWith({ email: freshEmail('reg19'), password: 'a'.repeat(73) });
    await rejectedRegister(response, 400, 'bad_request', 'password');
  });

  it('REG-20: a password of 37 two-byte characters (74 bytes) answers 400 naming password', async () => {
    const response = await registerWith({
      email: freshEmail('reg20'),
      password: 'é'.repeat(37),
    });
    await rejectedRegister(response, 400, 'bad_request', 'password');
  });

  it('REG-21: the email of a test account answers 409 email_taken', async () => {
    const response = await registerWith({ email: 'full@example.com', password: VALID_PASSWORD });
    await rejectedRegister(response, 409, 'email_taken');
  });

  it('REG-22: an email registered earlier answers 409 email_taken', async () => {
    const email = freshEmail('reg22');
    expect((await registerWith({ email, password: VALID_PASSWORD })).status).toBe(201);
    const response = await registerWith({ email, password: VALID_PASSWORD });
    await rejectedRegister(response, 409, 'email_taken');
  });

  it('REG-23: an email registered earlier, in different case, answers 409 email_taken', async () => {
    const email = freshEmail('reg23');
    expect((await registerWith({ email, password: VALID_PASSWORD })).status).toBe(201);
    const response = await registerWith({ email: email.toUpperCase(), password: VALID_PASSWORD });
    await rejectedRegister(response, 409, 'email_taken');
  });

  it('REG-24: an email registered earlier, with surrounding spaces, answers 409 email_taken', async () => {
    const email = freshEmail('reg24');
    expect((await registerWith({ email, password: VALID_PASSWORD })).status).toBe(201);
    const response = await registerWith({ email: `  ${email} `, password: VALID_PASSWORD });
    await rejectedRegister(response, 409, 'email_taken');
  });

  it('REG-25: two registers of the same email at once: one 201, one 409', async () => {
    const email = freshEmail('reg25');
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
    expectCookieSet(winner);
    await rejectedRegister(loser, 409, 'email_taken');
  });

  it('REG-26: register never changes the test accounts', async () => {
    const before = structuredClone(testAccounts);
    expect(
      (await registerWith({ email: freshEmail('reg26'), password: VALID_PASSWORD })).status,
    ).toBe(201);
    expect(
      (await registerWith({ email: 'empty@example.com', password: VALID_PASSWORD })).status,
    ).toBe(409);
    expect(testAccounts).toEqual(before);
  });
});

describe('login', () => {
  it('LOGIN-01: full@example.com logs in with its password', async () => {
    const full = account('full@example.com');
    const response = await loginWith({ email: full.email, password: full.password });
    expect(response.status).toBe(200);
    expect(await userOf(response)).toEqual({
      id: full.id,
      email: full.email,
      createdAt: full.createdAt,
    });
    expectCookieSet(response);
  });

  it('LOGIN-02: empty@example.com logs in with its password', async () => {
    const empty = account('empty@example.com');
    const response = await loginWith({ email: empty.email, password: empty.password });
    expect(response.status).toBe(200);
    expect(await userOf(response)).toEqual({
      id: empty.id,
      email: empty.email,
      createdAt: empty.createdAt,
    });
    expectCookieSet(response);
  });

  it('LOGIN-03: the email in mixed case logs in', async () => {
    const full = account('full@example.com');
    const response = await loginWith({ email: 'Full@Example.COM', password: full.password });
    expect(response.status).toBe(200);
    expect((await userOf(response)).email).toBe('full@example.com');
  });

  it('LOGIN-04: the email with surrounding spaces logs in', async () => {
    const full = account('full@example.com');
    const response = await loginWith({ email: '  full@example.com ', password: full.password });
    expect(response.status).toBe(200);
    expect((await userOf(response)).email).toBe('full@example.com');
  });

  it('LOGIN-05: a wrong password answers 401 with no cookie', async () => {
    const response = await loginWith({ email: 'full@example.com', password: 'wrong-password' });
    await expectError(response, 401, 'unauthorized');
    expectNoCookie(response);
  });

  it('LOGIN-06: an unknown email answers the same 401 body as a wrong password', async () => {
    const wrongPassword = await expectError(
      await loginWith({ email: 'full@example.com', password: 'wrong-password' }),
      401,
      'unauthorized',
    );
    const response = await loginWith({ email: freshEmail('login06'), password: VALID_PASSWORD });
    const unknownEmail = await expectError(response, 401, 'unauthorized');
    expect(unknownEmail).toEqual(wrongPassword);
    expectNoCookie(response);
  });

  it('LOGIN-07: a body that is not JSON answers 400 naming body', async () => {
    const response = await login(post('login', 'not json'));
    await expectError(response, 400, 'bad_request', 'body');
    expectNoCookie(response);
  });

  it('LOGIN-08: a JSON array body answers 400 naming body', async () => {
    const response = await login(post('login', '[]'));
    await expectError(response, 400, 'bad_request', 'body');
    expectNoCookie(response);
  });

  it('LOGIN-09: a JSON null body answers 400 naming body', async () => {
    const response = await login(post('login', 'null'));
    await expectError(response, 400, 'bad_request', 'body');
    expectNoCookie(response);
  });

  it('LOGIN-10: an email without @ and a 3-byte password answer 401, not 400', async () => {
    const wrongPassword = await expectError(
      await loginWith({ email: 'full@example.com', password: 'wrong-password' }),
      401,
      'unauthorized',
    );
    const response = await loginWith({ email: `login10-${randomUUID()}`, password: 'abc' });
    const body = await expectError(response, 401, 'unauthorized');
    expect(body).toEqual(wrongPassword);
    expectNoCookie(response);
  });

  it('LOGIN-11: a missing password answers 400 naming password', async () => {
    const response = await loginWith({ email: 'full@example.com' });
    await expectError(response, 400, 'bad_request', 'password');
    expectNoCookie(response);
  });
});

async function loginCookie(email: string): Promise<string> {
  const found = account(email);
  return loginCookieOf(await loginWith({ email: found.email, password: found.password }));
}

describe('me', () => {
  it('ME-01: no cookie answers 401', async () => {
    const response = me(new NextRequest(`${BASE}/me`));
    await expectError(response, 401, 'unauthorized');
  });

  it('ME-02: an empty cookie value answers 401', async () => {
    const response = me(withCookie('me', 'GET', ''));
    await expectError(response, 401, 'unauthorized');
  });

  it('ME-03: an unknown cookie value answers 401', async () => {
    const response = me(withCookie('me', 'GET', randomUUID()));
    await expectError(response, 401, 'unauthorized');
  });

  it('ME-04: the cookie of a login that logged out answers 401', async () => {
    const value = await loginCookie('full@example.com');
    expect(logout(withCookie('logout', 'POST', value)).status).toBe(204);
    const response = me(withCookie('me', 'GET', value));
    await expectError(response, 401, 'unauthorized');
  });

  it('ME-05: each login cookie answers its own user', async () => {
    for (const email of ['full@example.com', 'empty@example.com']) {
      const found = account(email);
      const response = me(withCookie('me', 'GET', await loginCookie(email)));
      expect(response.status).toBe(200);
      expect(await userOf(response)).toEqual({
        id: found.id,
        email: found.email,
        createdAt: found.createdAt,
      });
    }
  });
});

describe('logout', () => {
  it('OUT-01: a valid login answers 204 and clears the cookie', async () => {
    const value = await loginCookie('full@example.com');
    const response = logout(withCookie('logout', 'POST', value));
    expect(response.status).toBe(204);
    const cleared = response.cookies.get(LOGIN_COOKIE);
    expect(cleared).toBeDefined();
    expect(cleared?.path).toBe('/');
    const expires = cleared?.expires;
    const expiredInPast = expires !== undefined && new Date(expires).getTime() < Date.now();
    expect(cleared?.maxAge === 0 || expiredInPast).toBe(true);
  });

  it('OUT-02: no cookie answers 401', async () => {
    const response = logout(new NextRequest(`${BASE}/logout`, { method: 'POST' }));
    await expectError(response, 401, 'unauthorized');
  });

  it('OUT-03: a logged-out or unknown cookie answers 401', async () => {
    const value = await loginCookie('empty@example.com');
    expect(logout(withCookie('logout', 'POST', value)).status).toBe(204);
    await expectError(logout(withCookie('logout', 'POST', value)), 401, 'unauthorized');
    await expectError(logout(withCookie('logout', 'POST', randomUUID())), 401, 'unauthorized');
  });
});

describe('test accounts file', () => {
  it('ACCT-01: holds full@example.com and empty@example.com', () => {
    const emails = testAccounts.map((a) => a.email);
    expect(emails).toContain('full@example.com');
    expect(emails).toContain('empty@example.com');
  });

  it('ACCT-02: emails are distinct, trimmed and lower case', () => {
    const emails = testAccounts.map((a) => a.email);
    expect(new Set(emails).size).toBe(emails.length);
    for (const email of emails) {
      expect(email).toBe(email.trim());
      expect(email).toBe(email.toLowerCase());
    }
  });

  it('ACCT-03: passwords are 8 to 72 bytes', () => {
    for (const { password } of testAccounts) {
      const bytes = Buffer.byteLength(password, 'utf8');
      expect(bytes).toBeGreaterThanOrEqual(8);
      expect(bytes).toBeLessThanOrEqual(72);
    }
  });
});

describe('production', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('PROD-01: with NODE_ENV=production every mock route answers 404 and sets no cookie', async () => {
    const value = await loginCookie('full@example.com');
    const full = account('full@example.com');
    vi.stubEnv('NODE_ENV', 'production');
    const answers = [
      await registerWith({ email: freshEmail('prod'), password: VALID_PASSWORD }),
      await loginWith({ email: full.email, password: full.password }),
      me(withCookie('me', 'GET', value)),
      logout(withCookie('logout', 'POST', value)),
    ];
    for (const response of answers) {
      await expectError(response, 404, 'not_found');
      expectNoCookie(response);
    }
  });
});
