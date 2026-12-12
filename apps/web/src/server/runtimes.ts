// Runtimes and their tokens over Postgres (docs/tech/web.md 1.3).
import type { NextRequest, NextResponse } from 'next/server';

/** The Runtime a valid token belongs to. */
export interface RuntimeAuth {
  id: string;
  userId: string;
}

export const INVALID_TOKEN = 'Not a valid Runtime token';

/** POST /api/runtimes */
export async function createRuntime(request: NextRequest): Promise<NextResponse> {
  void request;
  throw new Error('not implemented');
}

/** GET /api/runtimes */
export async function listRuntimes(request: NextRequest): Promise<NextResponse> {
  void request;
  throw new Error('not implemented');
}

/** DELETE /api/runtimes/:id */
export async function revokeRuntime(request: NextRequest, id: string): Promise<NextResponse> {
  void request;
  void id;
  throw new Error('not implemented');
}

/** The Runtime of `Authorization: Bearer <token>`, or the 401 or 500 to answer. */
export async function requireRuntime(request: NextRequest): Promise<RuntimeAuth | NextResponse> {
  void request;
  throw new Error('not implemented');
}
