// Browser authorization over Postgres (docs/tech/web.md 1.3).
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { NextRequest } from 'next/server.js';
import { NextResponse } from 'next/server.js';
import type {
  Authorization,
  AuthorizationStatus,
  NewAuthorization,
  TokenPoll,
  User,
} from '../api.ts';
import { checkRuntimeName, RUNTIME_NAME_RULE } from '../runtime-name.ts';
import { USER_CODE_ALPHABET, normaliseUserCode } from '../user-code.ts';
import { requireUser } from './auth.ts';
import { query } from './db.ts';
import { badRequest, error, internalError, readJsonObject, requestOrigin } from './http.ts';
import { newToken, tokenHash } from './runtimes.ts';

export const EXPIRES_IN = 600; // seconds
export const INTERVAL = 5; // seconds
const MAX_DRAWS = 10;

interface RequestRow {
  user_code: string;
  name: string;
  status: 'pending' | 'authorized' | 'denied' | 'used';
  user_id: string | null;
  expires_at: Date;
  expired: boolean; // expires_at <= now(), by Postgres time
}

const ROW_COLUMNS = 'user_code, name, status, user_id, expires_at, expires_at <= now() AS expired';

/** 8 letters of USER_CODE_ALPHABET drawn with randomInt, as XXXX-XXXX. Shared with the mock. */
export function drawUserCode(): string {
  let letters = '';
  for (let i = 0; i < 8; i++) {
    letters += USER_CODE_ALPHABET.charAt(randomInt(USER_CODE_ALPHABET.length));
  }
  return `${letters.slice(0, 4)}-${letters.slice(4)}`;
}

function notFound(): NextResponse {
  return error(404, 'not_found', 'No such authorization request');
}

// used and denied are final; otherwise an expired request answers expired.
function statusOf(row: Pick<RequestRow, 'status' | 'expired'>): AuthorizationStatus {
  if (row.status === 'used' || row.status === 'denied') return row.status;
  return row.expired ? 'expired' : row.status;
}

function toAuthorization(row: RequestRow): NextResponse {
  const authorization: Authorization = {
    userCode: row.user_code,
    name: row.name,
    status: statusOf(row),
    expiresAt: row.expires_at.toISOString(),
  };
  return NextResponse.json({ authorization });
}

/** POST /api/authorizations (no login) */
export async function createAuthorization(request: NextRequest): Promise<NextResponse> {
  try {
    const body = await readJsonObject(request);
    if (body instanceof NextResponse) return body;
    const name = checkRuntimeName(body.name);
    if (name === null) return badRequest(RUNTIME_NAME_RULE);
    // Kept a day after expiry, so a late poll still answers expired; then the code is free again.
    await query("DELETE FROM authorization_requests WHERE expires_at < now() - interval '1 day'");
    const deviceCode = randomBytes(32).toString('base64url');
    let userCode: string | undefined;
    for (let draw = 0; draw < MAX_DRAWS && userCode === undefined; draw++) {
      const [row] = await query<{ user_code: string }>(
        'INSERT INTO authorization_requests ' +
          '(device_code_hash, user_code, name, status, expires_at, created_at) ' +
          "VALUES ($1, $2, $3, 'pending', now() + $4 * interval '1 second', now()) " +
          'ON CONFLICT (user_code) DO NOTHING RETURNING user_code',
        [tokenHash(deviceCode), drawUserCode(), name, EXPIRES_IN],
      );
      userCode = row?.user_code;
    }
    if (userCode === undefined) throw new Error('No free user code was drawn');
    const verificationUri = `${requestOrigin(request)}/authorize`;
    const answer: NewAuthorization = {
      deviceCode,
      userCode,
      verificationUri,
      verificationUriComplete: `${verificationUri}?code=${userCode}`,
      expiresIn: EXPIRES_IN,
      interval: INTERVAL,
    };
    console.info('authorizations: created');
    return NextResponse.json(answer, { status: 201 });
  } catch (cause) {
    return internalError('authorizations', cause);
  }
}

/** POST /api/authorizations/token (device code in the body) */
export async function pollToken(request: NextRequest): Promise<NextResponse> {
  try {
    const body = await readJsonObject(request);
    if (body instanceof NextResponse) return body;
    if (typeof body.deviceCode !== 'string') return badRequest('The deviceCode must be a string');
    const hash = tokenHash(body.deviceCode);
    const token = newToken();
    // One statement: of two polls at once, the second's UPDATE waits for the first, finds the
    // request used and so inserts no Runtime.
    const [collected] = await query<{ id: string; user_id: string; email: string }>(
      'WITH collected AS (' +
        "UPDATE authorization_requests SET status = 'used' " +
        "WHERE device_code_hash = $1 AND status = 'authorized' AND expires_at > now() " +
        'RETURNING user_id, name' +
        '), created AS (' +
        'INSERT INTO runtimes (id, user_id, name, token_hash, created_at) ' +
        'SELECT $2, user_id, name, $3, now() FROM collected RETURNING id, user_id' +
        ') SELECT created.id, created.user_id, users.email FROM created ' +
        'JOIN users ON users.id = created.user_id',
      [hash, randomUUID(), tokenHash(token)],
    );
    if (collected !== undefined) {
      console.info('authorizations: token collected', {
        userId: collected.user_id,
        runtimeId: collected.id,
      });
      const answer: TokenPoll = { status: 'authorized', token, email: collected.email };
      // The token is answered once: no cache may keep it.
      return NextResponse.json(answer, { headers: { 'Cache-Control': 'no-store' } });
    }
    const [row] = await query<Pick<RequestRow, 'status' | 'expired'>>(
      'SELECT status, expires_at <= now() AS expired FROM authorization_requests ' +
        'WHERE device_code_hash = $1',
      [hash],
    );
    if (row === undefined) return notFound();
    const status = statusOf(row);
    // Authorized after the statement above: no authorized answer goes out without a token, and
    // the next poll collects it.
    return NextResponse.json({
      status: status === 'authorized' ? 'pending' : status,
    } satisfies TokenPoll);
  } catch (cause) {
    return internalError('authorizations', cause);
  }
}

// The logged-in user and the code, or the error to answer (401, 400).
async function check(
  request: NextRequest,
  userCode: string,
): Promise<{ user: User; code: string } | NextResponse> {
  const user = await requireUser(request);
  if (user instanceof NextResponse) return user;
  const code = normaliseUserCode(userCode);
  if (code === null) return badRequest('The code is not valid');
  return { user, code };
}

// The request as the user may see it; one bound to another user answers 404, as if it did not exist.
async function lookUp(user: User, code: string): Promise<NextResponse> {
  const [row] = await query<RequestRow>(
    `SELECT ${ROW_COLUMNS} FROM authorization_requests WHERE user_code = $1`,
    [code],
  );
  if (row === undefined) return notFound();
  if (row.user_id !== null && row.user_id !== user.id) {
    console.warn('authorizations: request of another user', { userId: user.id });
    return notFound();
  }
  return toAuthorization(row);
}

/** GET /api/authorizations/:userCode (login) */
export async function readAuthorization(
  request: NextRequest,
  userCode: string,
): Promise<NextResponse> {
  try {
    const checked = await check(request, userCode);
    if (checked instanceof NextResponse) return checked;
    return await lookUp(checked.user, checked.code);
  } catch (cause) {
    return internalError('authorizations', cause);
  }
}

// Only a pending, unexpired request changes, in one conditional UPDATE, so of two decisions at
// once exactly one wins; any other answers its current state.
async function decide(
  request: NextRequest,
  userCode: string,
  status: 'authorized' | 'denied',
): Promise<NextResponse> {
  try {
    const checked = await check(request, userCode);
    if (checked instanceof NextResponse) return checked;
    const { user, code } = checked;
    const [row] = await query<RequestRow>(
      'UPDATE authorization_requests SET status = $2, user_id = $3 ' +
        "WHERE user_code = $1 AND status = 'pending' AND expires_at > now() " +
        `RETURNING ${ROW_COLUMNS}`,
      [code, status, user.id],
    );
    if (row === undefined) return await lookUp(user, code);
    console.info(`authorizations: ${status}`, { userId: user.id });
    return toAuthorization(row);
  } catch (cause) {
    return internalError('authorizations', cause);
  }
}

/** POST /api/authorizations/:userCode/authorize (login) */
export function authorize(request: NextRequest, userCode: string): Promise<NextResponse> {
  return decide(request, userCode, 'authorized');
}

/** POST /api/authorizations/:userCode/deny (login) */
export function deny(request: NextRequest, userCode: string): Promise<NextResponse> {
  return decide(request, userCode, 'denied');
}
