// Mock of GET /api/report for local development only (docs/tech/web.md 1.10).
import { buildReport } from '@skill-scope/report';
import type { NextRequest } from 'next/server.js';
import { NextResponse } from 'next/server.js';
import { requireUser } from './auth.ts';
import { mockOutputsOf } from './grade-outputs.ts';

export function report(request: NextRequest): NextResponse {
  const user = requireUser(request);
  if (user instanceof NextResponse) return user;
  const outputs = mockOutputsOf(user.email);
  return NextResponse.json({ report: buildReport(outputs) });
}
