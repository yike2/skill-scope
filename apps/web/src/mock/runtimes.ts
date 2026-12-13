// Mock of the Runtime and grading request API for local development only (docs/tech/web.md 1.10).
import type { NextRequest, NextResponse } from 'next/server';

export function listRuntimes(request: NextRequest): NextResponse {
  void request;
  throw new Error('not implemented');
}

export async function createRuntime(request: NextRequest): Promise<NextResponse> {
  void request;
  throw new Error('not implemented');
}

export function revokeRuntime(request: NextRequest, id: string): NextResponse {
  void request;
  void id;
  throw new Error('not implemented');
}

export async function startGrading(request: NextRequest, id: string): Promise<NextResponse> {
  void request;
  void id;
  throw new Error('not implemented');
}

export function listGradingRequests(request: NextRequest): NextResponse {
  void request;
  throw new Error('not implemented');
}
