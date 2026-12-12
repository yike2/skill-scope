// Uploads of Grader outputs, the Upload history and the report over Postgres (docs/tech/web.md 1.5, 1.6).
import type { GradeOutput } from '@skill-scope/grader';
import type { NextRequest, NextResponse } from 'next/server';

export const MAX_OUTPUTS = 100;
export const MAX_SESSION_ID_LENGTH = 200;

/** The outputs of an upload body, or the 400 message naming the first field that fails. */
export function readOutputs(body: Record<string, unknown>): GradeOutput[] | string {
  void body;
  throw new Error('not implemented');
}

/** POST /api/uploads */
export async function storeUploads(request: NextRequest): Promise<NextResponse> {
  void request;
  throw new Error('not implemented');
}

/** GET /api/uploads */
export async function listUploads(request: NextRequest): Promise<NextResponse> {
  void request;
  throw new Error('not implemented');
}

/** GET /api/report */
export async function report(request: NextRequest): Promise<NextResponse> {
  void request;
  throw new Error('not implemented');
}
