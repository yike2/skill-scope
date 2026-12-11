import type { NextRequest, NextResponse } from 'next/server';

export async function register(request: NextRequest): Promise<NextResponse> {
  void request;
  throw new Error('not implemented');
}

export async function login(request: NextRequest): Promise<NextResponse> {
  void request;
  throw new Error('not implemented');
}

export function logout(request: NextRequest): NextResponse {
  void request;
  throw new Error('not implemented');
}

export function me(request: NextRequest): NextResponse {
  void request;
  throw new Error('not implemented');
}
