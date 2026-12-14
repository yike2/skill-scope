import type { NextRequest } from 'next/server.js';
import { NextResponse } from 'next/server.js';

export const LOGIN_COOKIE = 'skill_scope_login';

const OPEN_PATHS = ['/login', '/register'];

// Checks only that the login cookie is there and non-empty; the API answers 401 for a stale one.
export function loginCheck(request: NextRequest): NextResponse {
  if (OPEN_PATHS.includes(request.nextUrl.pathname)) return NextResponse.next();
  if (request.cookies.get(LOGIN_COOKIE)?.value) return NextResponse.next();
  return NextResponse.redirect(new URL('/login', request.url));
}
