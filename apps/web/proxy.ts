import type { NextRequest } from 'next/server';
import { loginCheck } from './src/login-check.ts';

export function proxy(request: NextRequest) {
  return loginCheck(request);
}

export const config = { matcher: ['/((?!api/|_next/static|_next/image|favicon.ico).*)'] };
