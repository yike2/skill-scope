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

/** The `next` query value of a redirect's location. */
function nextOf(response: NextResponse): string | null {
  expect(response.status).toBe(307);
  const location = response.headers.get('location');
  expect(location).not.toBeNull();
  const url = new URL(location ?? '', 'http://localhost');
  expect(url.pathname).toBe('/login');
  return url.searchParams.get('next');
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
    expect(LOGIN_COOKIE).toBe('__Host-skill_scope_login');
    expectPass(check('/results', `${LOGIN_COOKIE}=some-login-id`));
  });

  it('CHECK-08: /login-help without the cookie redirects to /login', () => {
    expectRedirect(check('/login-help'));
  });

  it('CHECK-09: / passes without the cookie and with one', () => {
    expectPass(check('/'));
    expectPass(check('/', `${LOGIN_COOKIE}=some-login-id`));
  });

  it('CHECK-10: /runtimes without the cookie redirects with next=/runtimes', () => {
    expect(nextOf(check('/runtimes'))).toBe('/runtimes');
  });

  it('CHECK-11: /authorize?code=WDJB-MJHT without the cookie keeps the query in next', () => {
    expect(nextOf(check('/authorize?code=WDJB-MJHT'))).toBe('/authorize?code=WDJB-MJHT');
  });

  it('CHECK-12: an encoded detail path keeps its encoding in next', () => {
    expect(nextOf(check('/skills/example-plugin%3Agrilling'))).toBe(
      '/skills/example-plugin%3Agrilling',
    );
    expect(nextOf(check('/rule-files?path=%2Fhome%2Fuser%2FCLAUDE.md'))).toBe(
      '/rule-files?path=%2Fhome%2Fuser%2FCLAUDE.md',
    );
  });

  it('CHECK-13: /login?next=%2Fresults and /register?next=%2Fresults without the cookie pass', () => {
    expectPass(check('/login?next=%2Fresults'));
    expectPass(check('/register?next=%2Fresults'));
  });

  it('CHECK-14: /results with only the old, unprefixed cookie name redirects to /login', () => {
    expectRedirect(check('/results', 'skill_scope_login=some-login-id'));
  });

  it('CHECK-15: /docs and every page under it pass without the cookie and with one', () => {
    for (const path of ['/docs', '/docs/', '/docs/install', '/docs/cli-reference']) {
      expectPass(check(path));
      expectPass(check(path, `${LOGIN_COOKIE}=some-login-id`));
    }
  });

  it('CHECK-16: a path that only starts with the letters docs redirects to /login', () => {
    expect(nextOf(check('/docsx'))).toBe('/docsx');
    expect(nextOf(check('/docs-old/install'))).toBe('/docs-old/install');
  });
});
