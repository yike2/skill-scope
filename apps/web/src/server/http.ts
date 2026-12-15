// The JSON body reader and error answers shared by the server modules (docs/tech/web.md 1.2, 1.8).
import type { NextRequest } from 'next/server.js';
import { NextResponse } from 'next/server.js';
import type { ErrorBody } from '../api.ts';
import { loggableError } from './db.ts';

const MB = 1_048_576;
/** The limit of every body but an upload. */
export const MAX_BODY_BYTES = MB;
/** The limit of a POST /api/uploads body. */
export const MAX_UPLOAD_BYTES = 5 * MB;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A finite number of at least 0: an estimated cost in US dollars (1.4, 1.5). */
export function isCostUsd(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function error(status: number, code: string, message: string): NextResponse {
  const body: ErrorBody = { error: { code, message } };
  return NextResponse.json(body, { status });
}

export function badRequest(message: string): NextResponse {
  return error(400, 'bad_request', message);
}

export function unauthorized(message = 'Not logged in'): NextResponse {
  return error(401, 'unauthorized', message);
}

function tooLarge(maxBytes: number): NextResponse {
  return error(413, 'payload_too_large', `The body must be at most ${maxBytes / MB} MB`);
}

/** Logs `${where}: internal error` and answers 500; the details go to the server log only (1.8). */
export function internalError(where: string, cause: unknown): NextResponse {
  console.error(`${where}: internal error`, loggableError(cause));
  return error(500, 'internal', 'Internal error');
}

/**
 * The JSON object of a body sent as application/json, read counting bytes up to `maxBytes`;
 * or the 400 (naming body) or 413 to answer.
 */
export async function readJsonObject(
  request: NextRequest,
  maxBytes: number = MAX_BODY_BYTES,
): Promise<Record<string, unknown> | NextResponse> {
  // Only JSON, so a cross-site form (text/plain, urlencoded) cannot send a body.
  const mediaType = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (mediaType !== 'application/json') {
    return badRequest('The body must be sent as application/json');
  }
  if (Number(request.headers.get('content-length')) > maxBytes) return tooLarge(maxBytes);
  // Counted while reading, so a body over the limit is never read in full.
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  if (request.body) {
    const reader = request.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        return tooLarge(maxBytes);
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
  return body as Record<string, unknown>;
}

/**
 * The origin the client used: `https` when X-Forwarded-Proto is `https` (set by the edge proxy;
 * Next.js sets it from the socket otherwise), with the Host header. Falls back to
 * request.nextUrl.origin when there is no Host header or the two do not form a URL.
 */
export function requestOrigin(request: NextRequest): string {
  const host = request.headers.get('host');
  if (!host) return request.nextUrl.origin;
  const forwarded = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
  const protocol = forwarded === 'https' ? 'https' : 'http';
  try {
    return new URL(`${protocol}://${host}`).origin;
  } catch {
    return request.nextUrl.origin;
  }
}
