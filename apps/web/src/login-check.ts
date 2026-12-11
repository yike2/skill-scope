import type { NextRequest, NextResponse } from 'next/server';

export const LOGIN_COOKIE = 'skill_scope_login';

export function loginCheck(request: NextRequest): NextResponse {
  void request;
  throw new Error('not implemented');
}
