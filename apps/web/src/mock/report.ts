// Mock of GET /api/report for local development only (docs/tech/web.md 1.10).
import type { NextRequest } from 'next/server';
import type { NextResponse } from 'next/server';

export function report(request: NextRequest): NextResponse {
  void request;
  throw new Error('not implemented');
}
