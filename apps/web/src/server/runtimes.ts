// Runtimes and their tokens over Postgres (docs/tech/web.md 1.3).
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { NextRequest } from 'next/server.js';
import type { WebSocket } from 'ws';
import { NextResponse } from 'next/server.js';
import type { GradingProgress, Runtime } from '../api.ts';
import { checkRuntimeName, RUNTIME_NAME_RULE } from '../runtime-name.ts';
import { requireUser } from './auth.ts';
import { query } from './db.ts';
import { badRequest, error, internalError, readJsonObject, unauthorized, UUID_RE } from './http.ts';

const SOCKETS = Symbol.for('skill-scope.runtime-sockets');

/** One open Runtime WebSocket, the grading requests sent on it that are not finished yet and their last progress. */
export interface RuntimeSocket {
  socket: WebSocket;
  sent: Set<string>; // request ids
  progress: Map<string, GradingProgress>; // request id → last report
}

/** The open sockets by Runtime id, one map on globalThis (Symbol.for('skill-scope.runtime-sockets')). */
export function runtimeSockets(): Map<string, RuntimeSocket> {
  // server.ts and the Next.js route handlers load separate copies of this module.
  const global = globalThis as { [SOCKETS]?: Map<string, RuntimeSocket> };
  return (global[SOCKETS] ??= new Map());
}

/** The registry entry of a Runtime whose socket is OPEN, else undefined. */
export function openSocket(runtimeId: string): RuntimeSocket | undefined {
  const entry = runtimeSockets().get(runtimeId);
  if (entry === undefined || entry.socket.readyState !== entry.socket.OPEN) return undefined;
  return entry;
}

/** The Runtime a valid token belongs to. */
export interface RuntimeAuth {
  id: string;
  userId: string;
}

interface RuntimeRow {
  id: string;
  name: string;
  created_at: Date;
  last_upload_at: Date | null;
}

export const INVALID_TOKEN = 'Not a valid Runtime token';
// The scheme exactly `Bearer`, one space, then `ssr_` and 32 bytes in base64url.
const BEARER_RE = /^Bearer (ssr_[A-Za-z0-9_-]{43})$/;

export function newToken(): string {
  return `ssr_${randomBytes(32).toString('base64url')}`;
}

export function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

// Never logs the header, token or hash.
function invalidToken(): undefined {
  console.warn('runtimes: invalid token');
  return undefined;
}

export function noSuchRuntime(): NextResponse {
  return error(404, 'not_found', 'No such Runtime');
}

function toRuntime({ id, name, created_at, last_upload_at }: RuntimeRow): Runtime {
  return {
    id,
    name,
    online: openSocket(id) !== undefined,
    createdAt: created_at.toISOString(),
    lastUploadAt: last_upload_at?.toISOString() ?? null,
  };
}

/** POST /api/runtimes */
export async function createRuntime(request: NextRequest): Promise<NextResponse> {
  try {
    const user = await requireUser(request);
    if (user instanceof NextResponse) return user;
    const body = await readJsonObject(request);
    if (body instanceof NextResponse) return body;
    const name = checkRuntimeName(body.name);
    if (name === null) return badRequest(RUNTIME_NAME_RULE);
    const token = newToken();
    const [row] = await query<RuntimeRow>(
      'INSERT INTO runtimes (id, user_id, name, token_hash, created_at) ' +
        'VALUES ($1, $2, $3, $4, now()) RETURNING id, name, created_at, last_upload_at',
      [randomUUID(), user.id, name, tokenHash(token)],
    );
    if (row === undefined) throw new Error('INSERT answered no row');
    const runtime = toRuntime(row);
    console.info('runtimes: created', { userId: user.id, runtimeId: runtime.id });
    return NextResponse.json({ runtime, token }, { status: 201 });
  } catch (cause) {
    return internalError('runtimes', cause);
  }
}

/** GET /api/runtimes */
export async function listRuntimes(request: NextRequest): Promise<NextResponse> {
  try {
    const user = await requireUser(request);
    if (user instanceof NextResponse) return user;
    const rows = await query<RuntimeRow>(
      'SELECT id, name, created_at, last_upload_at FROM active_runtimes WHERE user_id = $1 ' +
        'ORDER BY created_at DESC, id DESC',
      [user.id],
    );
    return NextResponse.json({ runtimes: rows.map(toRuntime) });
  } catch (cause) {
    return internalError('runtimes', cause);
  }
}

/** DELETE /api/runtimes/:id */
export async function revokeRuntime(request: NextRequest, id: string): Promise<NextResponse> {
  try {
    const user = await requireUser(request);
    if (user instanceof NextResponse) return user;
    // Postgres would refuse it as a uuid: no such Runtime, with no query.
    if (!UUID_RE.test(id)) return noSuchRuntime();
    // One statement, so the revoke and the failed requests commit together. The row is kept, so the
    // outputs and requests keep its id; the replaced hash refuses its token even to code that does
    // not read active_runtimes.
    const rows = await query<{ id: string }>(
      'WITH revoked AS (' +
        "UPDATE runtimes SET revoked_at = now(), token_hash = 'revoked:' || id " +
        'WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id' +
        '), failed AS (' +
        "UPDATE grading_requests SET status = 'failed', error = 'Runtime revoked', finished_at = now() " +
        'WHERE user_id = $2 AND runtime_id IN (SELECT id FROM revoked) ' +
        "AND status IN ('waiting', 'running')" +
        ') SELECT id FROM revoked',
      [id, user.id],
    );
    if (rows.length === 0) {
      // It may be another user's id (docs/dev/security.md A09).
      console.warn('runtimes: revoke of an unknown Runtime', { userId: user.id });
      return noSuchRuntime();
    }
    // Its requests are failed already, so the close finds none open (3.2).
    runtimeSockets().get(id)?.socket.close(4401, 'Runtime revoked');
    console.info('runtimes: revoked', { userId: user.id, runtimeId: id });
    return new NextResponse(null, { status: 204 });
  } catch (cause) {
    return internalError('runtimes', cause);
  }
}

/**
 * The Runtime of an Authorization header value, or undefined when it is missing, malformed,
 * unknown or revoked. Warns (never the header, token or hash) for a malformed, unknown or revoked
 * one; no warning and no query for a missing or empty one. Throws on a database error.
 */
export async function runtimeForAuthorization(
  header: string | null | undefined,
): Promise<RuntimeAuth | undefined> {
  if (!header) return undefined;
  const token = BEARER_RE.exec(header)?.[1];
  if (token === undefined) return invalidToken();
  const [row] = await query<{ id: string; user_id: string }>(
    'SELECT id, user_id FROM active_runtimes WHERE token_hash = $1',
    [tokenHash(token)],
  );
  if (row === undefined) return invalidToken();
  return { id: row.id, userId: row.user_id };
}

/** The Runtime of `Authorization: Bearer <token>`, or the 401 or 500 to answer. */
export async function requireRuntime(request: NextRequest): Promise<RuntimeAuth | NextResponse> {
  try {
    const runtime = await runtimeForAuthorization(request.headers.get('authorization'));
    return runtime ?? unauthorized(INVALID_TOKEN);
  } catch (cause) {
    return internalError('runtimes', cause);
  }
}
