// The real auth API over Postgres (docs/tech/web.md 1.2).
import { randomUUID } from 'node:crypto';
import { compare, hash } from 'bcryptjs';
import { jwtVerify, SignJWT } from 'jose';
import type { JWTPayload } from 'jose';
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import type { Credentials, ErrorBody, User } from '../api.ts';
import { LOGIN_COOKIE } from '../login-check.ts';
import { isUniqueViolation, loggableError, query } from './db.ts';

interface UserRow {
  id: string;
  email: string;
  created_at: Date;
}

const BCRYPT_COST = 12;
const LOGIN_MAX_AGE = 2592000; // 30 days, the JWT expiry
const COOKIE_OPTIONS = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' } as const;
const WRONG_LOGIN = 'Wrong email or password';
const MAX_BODY_BYTES = 1_048_576;
const MIN_SECRET_BYTES = 32;
const MAX_EMAIL_LENGTH = 254;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Hashed on first need, so an unknown email costs one bcrypt compare like a wrong password.
let dummyHash: Promise<string> | undefined;

function error(status: number, code: string, message: string): NextResponse {
  const body: ErrorBody = { error: { code, message } };
  return NextResponse.json(body, { status });
}

function badRequest(message: string): NextResponse {
  return error(400, 'bad_request', message);
}

function unauthorized(message = 'Not logged in'): NextResponse {
  return error(401, 'unauthorized', message);
}

function tooLarge(): NextResponse {
  return error(413, 'payload_too_large', 'The body must be at most 1 MB');
}

// The details go to the server log only (1.8).
function internalError(cause: unknown): NextResponse {
  console.error('auth: internal error', loggableError(cause));
  return error(500, 'internal', 'Internal error');
}

function failedLogin(): NextResponse {
  console.warn('auth: login failed');
  return unauthorized(WRONG_LOGIN);
}

function invalidCookie(): NextResponse {
  console.warn('auth: invalid login cookie');
  return unauthorized();
}

function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

// Postgres text refuses NUL, and the unique index refuses very long values.
function emailStorable(email: string): boolean {
  return !email.includes('\u0000') && email.length <= MAX_EMAIL_LENGTH;
}

function passwordLengthOk(password: string): boolean {
  const bytes = Buffer.byteLength(password, 'utf8');
  return bytes >= 8 && bytes <= 72;
}

// Answers the parsed credentials, or the 413 or 400 (naming the field) to answer.
async function readCredentials(request: NextRequest): Promise<Credentials | NextResponse> {
  // Only JSON, so a cross-site form (text/plain, urlencoded) cannot log anyone in.
  const mediaType = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (mediaType !== 'application/json') {
    return badRequest('The body must be sent as application/json');
  }
  if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) return tooLarge();
  // Counted while reading, so a body over the limit is never read in full.
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  if (request.body) {
    const reader = request.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BODY_BYTES) {
        await reader.cancel();
        return tooLarge();
      }
      chunks.push(value);
    }
  }
  const text = Buffer.concat(chunks).toString('utf8');
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return badRequest('The body must be a JSON object');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return badRequest('The body must be a JSON object');
  }
  const { email, password } = body as Record<string, unknown>;
  if (typeof email !== 'string') return badRequest('The email must be a string');
  if (typeof password !== 'string') return badRequest('The password must be a string');
  return { email, password };
}

// Throws (and so answers 500) when AUTH_SECRET is unset or too short; never shows its value.
function authSecret(): Uint8Array {
  const secret = process.env.AUTH_SECRET ?? '';
  if (Buffer.byteLength(secret, 'utf8') < MIN_SECRET_BYTES) {
    throw new Error('AUTH_SECRET is not set or shorter than 32 bytes');
  }
  return new TextEncoder().encode(secret);
}

// One `now` for iat and exp, so exp - iat is always LOGIN_MAX_AGE.
function signLogin(userId: string, key: Uint8Array): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT()
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(userId)
    .setIssuedAt(now)
    .setExpirationTime(now + LOGIN_MAX_AGE)
    .sign(key);
}

async function loggedIn(user: User, status: 200 | 201, key: Uint8Array): Promise<NextResponse> {
  const response = NextResponse.json({ user }, { status });
  response.cookies.set(LOGIN_COOKIE, await signLogin(user.id, key), {
    ...COOKIE_OPTIONS,
    maxAge: LOGIN_MAX_AGE,
  });
  return response;
}

function toUser({ id, email, created_at }: UserRow): User {
  return { id, email, createdAt: created_at.toISOString() };
}

/** The logged-in User, or the 401 (no valid login) or 500 to answer. */
export async function requireUser(request: NextRequest): Promise<User | NextResponse> {
  try {
    const token = request.cookies.get(LOGIN_COOKIE)?.value;
    if (!token) return unauthorized();
    const key = authSecret();
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, key, { algorithms: ['HS256'] }));
    } catch {
      return invalidCookie();
    }
    if (typeof payload.sub !== 'string' || !UUID_RE.test(payload.sub)) return invalidCookie();
    const [row] = await query<UserRow>('SELECT id, email, created_at FROM users WHERE id = $1', [
      payload.sub,
    ]);
    if (row === undefined) return invalidCookie();
    return toUser(row);
  } catch (cause) {
    return internalError(cause);
  }
}

export async function register(request: NextRequest): Promise<NextResponse> {
  try {
    const key = authSecret();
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
    const passwordHash = await hash(credentials.password, BCRYPT_COST);
    let row: UserRow | undefined;
    try {
      [row] = await query<UserRow>(
        'INSERT INTO users (id, email, password_hash, created_at) VALUES ($1, $2, $3, now()) ' +
          'RETURNING id, email, created_at',
        [randomUUID(), email, passwordHash],
      );
    } catch (cause) {
      // The unique constraint alone decides, so two registers at once cannot both succeed.
      if (isUniqueViolation(cause)) {
        return error(409, 'email_taken', 'This email is already registered');
      }
      throw cause;
    }
    if (row === undefined) throw new Error('INSERT answered no row');
    const user = toUser(row);
    console.info('auth: user registered', { userId: user.id });
    return await loggedIn(user, 201, key);
  } catch (cause) {
    return internalError(cause);
  }
}

export async function login(request: NextRequest): Promise<NextResponse> {
  try {
    const key = authSecret();
    const credentials = await readCredentials(request);
    if (credentials instanceof NextResponse) return credentials;
    const email = normaliseEmail(credentials.email);
    // Such an email or password could never be registered: the one 401, with no query.
    if (!emailStorable(email) || !passwordLengthOk(credentials.password)) return failedLogin();
    const [row] = await query<UserRow & { password_hash: string }>(
      'SELECT id, email, password_hash, created_at FROM users WHERE email = $1',
      [email],
    );
    if (row === undefined) {
      dummyHash ??= hash(randomUUID(), BCRYPT_COST);
      await compare(credentials.password, await dummyHash);
      return failedLogin();
    }
    if (!(await compare(credentials.password, row.password_hash))) return failedLogin();
    const user = toUser(row);
    console.info('auth: login', { userId: user.id });
    return await loggedIn(user, 200, key);
  } catch (cause) {
    return internalError(cause);
  }
}

// me and logout need no 500 wrapper of their own: requireUser answers every error it meets.
export async function logout(request: NextRequest): Promise<NextResponse> {
  const user = await requireUser(request);
  if (user instanceof NextResponse) return user;
  // The JWT itself stays valid until it expires (docs/dev/security.md A07).
  const response = new NextResponse(null, { status: 204 });
  response.cookies.set(LOGIN_COOKIE, '', { ...COOKIE_OPTIONS, maxAge: 0 });
  return response;
}

export async function me(request: NextRequest): Promise<NextResponse> {
  const user = await requireUser(request);
  if (user instanceof NextResponse) return user;
  return NextResponse.json({ user });
}
