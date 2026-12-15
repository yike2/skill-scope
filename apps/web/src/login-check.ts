import type { NextRequest } from 'next/server.js';
import { NextResponse } from 'next/server.js';

export const LOGIN_COOKIE = '__Host-skill_scope_login';

const OPEN_PATHS = ['/', '/login', '/register'];

// The docs pages (#141) are public: /docs and every path under it.
function isDocsPath(pathname: string): boolean {
  return pathname === '/docs' || pathname.startsWith('/docs/');
}

// Checks only that the login cookie is there and non-empty; the API answers 401 for a stale one.
// A page without it goes to /login with the page as `next`, so login can come back to it.
export function loginCheck(request: NextRequest): NextResponse {
  const { pathname, search } = request.nextUrl;
  if (OPEN_PATHS.includes(pathname) || isDocsPath(pathname)) return NextResponse.next();
  if (request.cookies.get(LOGIN_COOKIE)?.value) return NextResponse.next();
  const login = new URL('/login', request.url);
  login.searchParams.set('next', pathname + search);
  return NextResponse.redirect(login);
}
