// Mock of GET /api/report for local development only (docs/tech/web.md 1.10).
import { buildReport } from '@skill-scope/report';
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { requireUser } from './auth.ts';
import { MOCK_GRADE_OUTPUTS } from './grade-outputs.ts';

export function report(request: NextRequest): NextResponse {
  const user = requireUser(request);
  if (user instanceof NextResponse) return user;
  const outputs = user.email === 'empty@example.com' ? [] : MOCK_GRADE_OUTPUTS;
  return NextResponse.json({ report: buildReport(outputs) });
}
