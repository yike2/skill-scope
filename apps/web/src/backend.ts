// The switch between the mock and the real server for the route handlers (docs/tech/web.md 1.10).
import type { NextRequest, NextResponse } from 'next/server.js';

type Answer = NextResponse | Promise<NextResponse>;

export interface Backend {
  register(request: NextRequest): Answer;
  login(request: NextRequest): Answer;
  logout(request: NextRequest): Answer;
  me(request: NextRequest): Answer;
  listRuntimes(request: NextRequest): Answer;
  createRuntime(request: NextRequest): Answer;
  revokeRuntime(request: NextRequest, id: string): Answer;
  startGrading(request: NextRequest, runtimeId: string): Answer;
  listGradingRequests(request: NextRequest): Answer;
  listUploads(request: NextRequest): Answer;
  storeUploads(request: NextRequest): Answer;
  report(request: NextRequest): Answer;
  readAuthorization(request: NextRequest, userCode: string): Answer;
  authorize(request: NextRequest, userCode: string): Answer;
  deny(request: NextRequest, userCode: string): Answer;
}

/** The mock with USE_MOCK=1, otherwise the server. */
export function backend(): Backend {
  throw new Error('not implemented');
}
