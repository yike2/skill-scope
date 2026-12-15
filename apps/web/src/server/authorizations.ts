// Browser authorization over Postgres (docs/tech/web.md 1.3). Stub: #84 implements it.
import type { NextRequest, NextResponse } from 'next/server.js';

export const EXPIRES_IN = 600; // seconds
export const INTERVAL = 5; // seconds

/** 8 letters of USER_CODE_ALPHABET drawn with randomInt, as XXXX-XXXX. Shared with the mock. */
export function drawUserCode(): string {
  throw new Error('not implemented');
}

/** POST /api/authorizations (no login) */
export function createAuthorization(request: NextRequest): Promise<NextResponse> {
  void request;
  throw new Error('not implemented');
}

/** POST /api/authorizations/token (device code in the body) */
export function pollToken(request: NextRequest): Promise<NextResponse> {
  void request;
  throw new Error('not implemented');
}

/** GET /api/authorizations/:userCode (login) */
export function readAuthorization(request: NextRequest, userCode: string): Promise<NextResponse> {
  void request;
  void userCode;
  throw new Error('not implemented');
}

/** POST /api/authorizations/:userCode/authorize (login) */
export function authorize(request: NextRequest, userCode: string): Promise<NextResponse> {
  void request;
  void userCode;
  throw new Error('not implemented');
}

/** POST /api/authorizations/:userCode/deny (login) */
export function deny(request: NextRequest, userCode: string): Promise<NextResponse> {
  void request;
  void userCode;
  throw new Error('not implemented');
}
