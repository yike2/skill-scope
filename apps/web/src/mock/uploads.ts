// Mock of GET /api/uploads for local development only (docs/tech/web.md 1.10).
import type { NextRequest, NextResponse } from 'next/server';

/** Mock of GET /api/uploads (docs/tech/web.md 1.5, 1.10): the mock Grader outputs as the Upload history. */
export function listUploads(request: NextRequest): NextResponse {
  void request;
  throw new Error('not implemented');
}
