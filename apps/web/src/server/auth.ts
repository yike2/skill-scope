// The real auth API over Postgres (docs/tech/web.md 1.2). Stub: implemented in the feat commit.
import type { NextRequest, NextResponse } from 'next/server';
import type { User } from '../api.ts';

/** The logged-in User, or the 401 (no valid login) or 500 to answer. */
export async function requireUser(request: NextRequest): Promise<User | NextResponse> {
  void request;
  throw new Error('not implemented');
}

export async function register(request: NextRequest): Promise<NextResponse> {
  void request;
  throw new Error('not implemented');
}

export async function login(request: NextRequest): Promise<NextResponse> {
  void request;
  throw new Error('not implemented');
}

export async function logout(request: NextRequest): Promise<NextResponse> {
  void request;
  throw new Error('not implemented');
}

export async function me(request: NextRequest): Promise<NextResponse> {
  void request;
  throw new Error('not implemented');
}
