import { NextRequest } from 'next/server';
import type { NextResponse } from 'next/server';
import { describe, expect, it } from 'vitest';
import { LOGIN_COOKIE, loginCheck } from './login-check.ts';

function check(path: string, cookie?: string): NextResponse {
  const headers: Record<string, string> = cookie === undefined ? {} : { cookie };
  return loginCheck(new NextRequest(`http://localhost${path}`, { headers }));
}

function expectRedirect(response: NextResponse): void {
  expect(response.status).toBe(307);
  const location = response.headers.get('location');
  expect(location).not.toBeNull();
  expect(new URL(location ?? '', 'http://localhost').pathname).toBe('/login');
}

function expectPass(response: NextResponse): void {
  expect(response.headers.get('location')).toBeNull();
  expect(response.headers.get('x-middleware-next')).toBe('1');
}

describe('loginCheck', () => {
  it('CHECK-01: /results without the cookie redirects to /login', () => {
    expectRedirect(check('/results'));
  });

  it('CHECK-02: another page path without the cookie redirects to /login', () => {
    expectRedirect(check('/runtimes'));
  });

  it('CHECK-03: /results with an empty cookie value redirects to /login', () => {
    expectRedirect(check('/results', `${LOGIN_COOKIE}=`));
  });

  it('CHECK-04: /results with only a cookie of another name redirects to /login', () => {
    expectRedirect(check('/results', 'other=abc'));
  });

  it('CHECK-05: /login without the cookie passes', () => {
    expectPass(check('/login'));
  });

  it('CHECK-06: /register without the cookie passes', () => {
    expectPass(check('/register'));
  });

  it('CHECK-07: /results with a non-empty login cookie passes', () => {
    expect(LOGIN_COOKIE).toBe('skill_scope_login');
    expectPass(check('/results', `${LOGIN_COOKIE}=some-login-id`));
  });

  it('CHECK-08: /login-help without the cookie redirects to /login', () => {
    expectRedirect(check('/login-help'));
  });
});
