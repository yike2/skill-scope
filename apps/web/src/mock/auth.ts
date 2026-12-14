// Mock of the auth API for local development only (docs/tech/web.md 1.10).
import type { NextRequest } from 'next/server.js';
import { NextResponse } from 'next/server.js';
import type { Credentials, ErrorBody, User } from '../api.ts';
import { LOGIN_COOKIE } from '../login-check.ts';
import { emailStorable, normaliseEmail, passwordLengthOk } from '../server/auth.ts';
import { readJsonObject } from '../server/http.ts';
import testAccounts from './test-accounts.json';

interface MockAccount {
  id: string;
  email: string; // trimmed, lower case
  password: string; // plain text: mock only, no bcrypt
  createdAt: string;
}

interface MockAuthState {
  registered: MockAccount[]; // users registered on the page
  logins: Map<string, string>; // login cookie value → user id
}

// On globalThis so every route bundle and dev reload shares one state for the server's lifetime.
const store = globalThis as typeof globalThis & { skillScopeMockAuth?: MockAuthState };
const state: MockAuthState = (store.skillScopeMockAuth ??= { registered: [], logins: new Map() });

const LOGIN_MAX_AGE = 2592000; // 30 days
const COOKIE_OPTIONS = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' } as const;
const WRONG_LOGIN = 'Wrong email or password';

function error(status: number, code: string, message: string): NextResponse {
  const body: ErrorBody = { error: { code, message } };
  return NextResponse.json(body, { status });
}

export function badRequest(message: string): NextResponse {
  return error(400, 'bad_request', message);
}

function unauthorized(message = 'Not logged in'): NextResponse {
  return error(401, 'unauthorized', message);
}

// In a production build every mock route answers 404, so its public test accounts never log anyone in.
export function inProduction(): boolean {
  return process.env.NODE_ENV === 'production';
}

export function notFound(): NextResponse {
  return error(404, 'not_found', 'Not found');
}

function allAccounts(): MockAccount[] {
  return [...testAccounts, ...state.registered];
}

function toUser({ id, email, createdAt }: MockAccount): User {
  return { id, email, createdAt };
}

/** The body as a JSON object, or the 400 to answer when it is not one. For the CLI routes of the
 *  browser authorization only; the other mock routes read it with the server's readJsonObject. */
export async function readObject(
  request: NextRequest,
): Promise<Record<string, unknown> | NextResponse> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return badRequest('The body must be a JSON object');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return badRequest('The body must be a JSON object');
  }
  return body as Record<string, unknown>;
}

// Answers the parsed credentials, or the 413 or 400 (naming the field) to answer.
async function readCredentials(request: NextRequest): Promise<Credentials | NextResponse> {
  const body = await readJsonObject(request);
  if (body instanceof NextResponse) return body;
  const { email, password } = body;
  if (typeof email !== 'string') return badRequest('The email must be a string');
  if (typeof password !== 'string') return badRequest('The password must be a string');
  return { email, password };
}

function loggedIn(account: MockAccount, status: number): NextResponse {
  const value = crypto.randomUUID();
  state.logins.set(value, account.id);
  const response = NextResponse.json({ user: toUser(account) }, { status });
  response.cookies.set(LOGIN_COOKIE, value, { ...COOKIE_OPTIONS, maxAge: LOGIN_MAX_AGE });
  return response;
}

function loggedInAccount(request: NextRequest): { value: string; account: MockAccount } | null {
  const value = request.cookies.get(LOGIN_COOKIE)?.value;
  if (!value) return null;
  const id = state.logins.get(value);
  if (id === undefined) return null;
  const account = allAccounts().find((a) => a.id === id);
  return account === undefined ? null : { value, account };
}

/** The logged-in User, or the 404 (production) or 401 (no valid login) to answer. */
export function requireUser(request: NextRequest): User | NextResponse {
  if (inProduction()) return notFound();
  const found = loggedInAccount(request);
  if (found === null) return unauthorized();
  return toUser(found.account);
}

export async function register(request: NextRequest): Promise<NextResponse> {
  if (inProduction()) return notFound();
  const credentials = await readCredentials(request);
  if (credentials instanceof NextResponse) return credentials;
  const email = normaliseEmail(credentials.email);
  if (!email.includes('@')) return badRequest('The email must contain @');
  if (!emailStorable(email)) {
    return badRequest('The email must be at most 254 characters with no NUL');
  }
  if (!passwordLengthOk(credentials.password)) {
    return badRequest('The password must be 8 to 72 bytes');
  }
  // No await from here on, so two registers of one email cannot both pass the check.
  if (allAccounts().some((a) => a.email === email)) {
    return error(409, 'email_taken', 'This email is already registered');
  }
  const account: MockAccount = {
    id: crypto.randomUUID(),
    email,
    password: credentials.password,
    createdAt: new Date().toISOString(),
  };
  state.registered.push(account);
  return loggedIn(account, 201);
}

export async function login(request: NextRequest): Promise<NextResponse> {
  if (inProduction()) return notFound();
  const credentials = await readCredentials(request);
  if (credentials instanceof NextResponse) return credentials;
  const email = normaliseEmail(credentials.email);
  const account = allAccounts().find((a) => a.email === email);
  if (account === undefined || account.password !== credentials.password) {
    return unauthorized(WRONG_LOGIN);
  }
  return loggedIn(account, 200);
}

export function logout(request: NextRequest): NextResponse {
  if (inProduction()) return notFound();
  const found = loggedInAccount(request);
  if (found === null) return unauthorized();
  state.logins.delete(found.value);
  const response = new NextResponse(null, { status: 204 });
  response.cookies.set(LOGIN_COOKIE, '', { ...COOKIE_OPTIONS, maxAge: 0 });
  return response;
}

export function me(request: NextRequest): NextResponse {
  if (inProduction()) return notFound();
  const found = loggedInAccount(request);
  if (found === null) return unauthorized();
  return NextResponse.json({ user: toUser(found.account) });
}
