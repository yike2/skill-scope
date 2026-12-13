// Mock of the browser authorization API for local development only (docs/tech/web.md 1.10).
import type { NextRequest, NextResponse } from 'next/server';

export async function createAuthorization(request: NextRequest): Promise<NextResponse> {
  void request;
  throw new Error('not implemented');
}

export async function pollToken(request: NextRequest): Promise<NextResponse> {
  void request;
  throw new Error('not implemented');
}

export function readAuthorization(request: NextRequest, userCode: string): NextResponse {
  void request;
  void userCode;
  throw new Error('not implemented');
}

export function authorize(request: NextRequest, userCode: string): NextResponse {
  void request;
  void userCode;
  throw new Error('not implemented');
}

export function deny(request: NextRequest, userCode: string): NextResponse {
  void request;
  void userCode;
  throw new Error('not implemented');
}
