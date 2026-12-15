// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import type { Authorization, AuthorizationStatus } from '../src/api.ts';
import { AuthorizeCard } from './authorize-card.tsx';

const navigation = vi.hoisted(() => ({
  router: { replace: (() => {}) as (url: string) => void },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => navigation.router,
}));

const CODE = 'WDJB-MJHT';
const READ_URL = `/api/authorizations/${CODE}`;
const AUTHORIZE_URL = `/api/authorizations/${CODE}/authorize`;
const DENY_URL = `/api/authorizations/${CODE}/deny`;
const LOGIN_URL = '/login?next=%2Fauthorize%3Fcode%3DWDJB-MJHT';
const EXPIRES_AT = '2026-12-01T00:10:00.000Z';
const LONG_NAME = 'a'.repeat(100);
const HTML_NAME = '<img src=x onerror=alert(1)><script>alert(1)</script>';

const MALFORMED = 'This code is not valid. Codes look like WDJB-MJHT.';
const UNKNOWN = 'No request has this code. Check the code in your terminal.';
const WARNING =
  'Authorize only a request you just started in your terminal, and check that it shows the same code.';
const AUTHORIZED = 'Authorized. Return to your terminal.';
const DENIED = 'Denied. Nothing was connected.';
const EXPIRED = 'This request expired. Start again in your terminal.';
const USED = 'This request was already used.';
const ERROR = 'Something went wrong. Try again.';

type Handler = () => Promise<Response>;

let replace: Mock<(url: string) => void>;
let fetchMock: Mock<typeof fetch>;
let routes: Record<string, Handler>;

function answer(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as Response;
}

function urlOf(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') return input;
  return input instanceof URL ? input.pathname : input.url;
}

function authorization(status: AuthorizationStatus, name = 'e2e-laptop'): Authorization {
  return { userCode: CODE, name, status, expiresAt: EXPIRES_AT };
}

function withStatus(status: AuthorizationStatus, name?: string): Handler {
  return () => Promise.resolve(answer(200, { authorization: authorization(status, name) }));
}

function failing(status: number): Handler {
  return () =>
    Promise.resolve(answer(status, { error: { code: 'x', message: `answered ${status}` } }));
}

const networkError: Handler = () => Promise.reject(new TypeError('Failed to fetch'));

function deferred(): { handler: Handler; resolve: (response: Response) => void } {
  let resolve: (response: Response) => void = () => {};
  const promise = new Promise<Response>((r) => {
    resolve = r;
  });
  return { handler: () => promise, resolve };
}

beforeEach(() => {
  replace = vi.fn<(url: string) => void>();
  navigation.router = { replace };
  routes = { [`GET ${READ_URL}`]: withStatus('pending') };
  fetchMock = vi.fn<typeof fetch>((input, init) => {
    const handler = routes[`${init?.method ?? 'GET'} ${urlOf(input)}`];
    return handler === undefined ? Promise.resolve(answer(599, null)) : handler();
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function calls(): string[] {
  return fetchMock.mock.calls.map(([input, init]) => `${init?.method ?? 'GET'} ${urlOf(input)}`);
}

/** Lets pending promises and effects run. */
async function flush(): Promise<void> {
  await act(async () => {});
}

function codeField(): HTMLElement {
  return screen.getByLabelText('Code');
}

function enterCode(value: string): void {
  fireEvent.change(codeField(), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
}

function expectNoActions(): void {
  expect(screen.queryAllByRole('button', { name: 'Authorize' })).toHaveLength(0);
  expect(screen.queryAllByRole('button', { name: 'Deny' })).toHaveLength(0);
}

async function renderPending(name?: string): Promise<void> {
  if (name !== undefined) routes[`GET ${READ_URL}`] = withStatus('pending', name);
  render(<AuthorizeCard code={CODE} />);
  await screen.findByRole('button', { name: 'Authorize' });
}

/** The skeleton's placeholders (shadcn Skeleton), hidden ones included. */
function placeholders(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-slot="skeleton"]'));
}

describe('AuthorizeCard', () => {
  it('AUTHZ-PAGE-01: with no code, the enter form shows and nothing is fetched', async () => {
    render(<AuthorizeCard code={null} />);
    await flush();
    expect(screen.getByRole('heading', { level: 1, name: 'Authorize a Runtime' })).toBeDefined();
    expect(codeField()).toBeDefined();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('AUTHZ-PAGE-02: a malformed code from the URL shows the alert and the form, with no fetch', async () => {
    render(<AuthorizeCard code="ABCD-EFGH" />);
    await flush();
    expect(screen.getByRole('alert').textContent).toBe(MALFORMED);
    expect(codeField()).toBeDefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('AUTHZ-PAGE-03: a non-ASCII code from the URL is malformed', async () => {
    render(<AuthorizeCard code={'WDJB-MJHſ'} />);
    await flush();
    expect(screen.getByRole('alert').textContent).toBe(MALFORMED);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('AUTHZ-PAGE-04: a typed malformed code shows the alert and does not navigate', async () => {
    render(<AuthorizeCard code={null} />);
    enterCode('WDJB-MJH1');
    await flush();
    expect(screen.getByRole('alert').textContent).toBe(MALFORMED);
    expect(replace).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('AUTHZ-PAGE-05: a typed valid code navigates to its normalised URL', async () => {
    render(<AuthorizeCard code={null} />);
    enterCode('wdjb mjht');
    await waitFor(() => {
      expect(replace).toHaveBeenCalledTimes(1);
    });
    expect(replace).toHaveBeenCalledWith('/authorize?code=WDJB-MJHT');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('AUTHZ-PAGE-06: a code from the URL is normalised before the GET', async () => {
    render(<AuthorizeCard code="wdjb-mjht" />);
    await waitFor(() => {
      expect(calls()).toEqual([`GET ${READ_URL}`]);
    });
  });

  it('AUTHZ-PAGE-07: a 404 shows the unknown message and the form', async () => {
    routes[`GET ${READ_URL}`] = failing(404);
    render(<AuthorizeCard code={CODE} />);
    expect(await screen.findByText(UNKNOWN)).toBeDefined();
    expect(codeField()).toBeDefined();
    expectNoActions();
  });

  it('AUTHZ-PAGE-08: a pending request shows the name, the code, the warning and both buttons', async () => {
    await renderPending();
    expect(screen.getAllByText('e2e-laptop', { exact: true }).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(CODE, { exact: true }).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(WARNING)).toBeDefined();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeDefined();
  });

  it('AUTHZ-PAGE-09: a name holding HTML shows as text', async () => {
    await renderPending(HTML_NAME);
    const shown = screen.getByText(HTML_NAME, { exact: true });
    expect(shown.textContent).toBe(HTML_NAME);
    expect(document.body.querySelector('img')).toBeNull();
    expect(document.body.querySelector('script')).toBeNull();
  });

  it('AUTHZ-PAGE-10: a 100-character name with no spaces sits in a break-all element', async () => {
    await renderPending(LONG_NAME);
    expect(screen.getByText(LONG_NAME, { exact: true }).closest('.break-all')).not.toBeNull();
  });

  it('AUTHZ-PAGE-11: Authorize posts, disables both buttons while it runs, then shows authorized', async () => {
    let release: (response: Response) => void = () => {};
    routes[`POST ${AUTHORIZE_URL}`] = () =>
      new Promise<Response>((resolve) => {
        release = resolve;
      });
    await renderPending();
    fireEvent.click(screen.getByRole('button', { name: 'Authorize' }));
    await waitFor(() => {
      expect(calls()).toContain(`POST ${AUTHORIZE_URL}`);
    });
    expect(screen.getByRole('button', { name: 'Authorize' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: 'Deny' }).hasAttribute('disabled')).toBe(true);
    await act(async () => {
      release(answer(200, { authorization: authorization('authorized') }));
    });
    expect(await screen.findByText(AUTHORIZED)).toBeDefined();
    expectNoActions();
  });

  it('AUTHZ-PAGE-12: Deny posts, then shows denied', async () => {
    routes[`POST ${DENY_URL}`] = withStatus('denied');
    await renderPending();
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    expect(await screen.findByText(DENIED)).toBeDefined();
    expect(calls()).toContain(`POST ${DENY_URL}`);
  });

  it('AUTHZ-PAGE-13: Authorize answered expired shows the expired text', async () => {
    routes[`POST ${AUTHORIZE_URL}`] = withStatus('expired');
    await renderPending();
    fireEvent.click(screen.getByRole('button', { name: 'Authorize' }));
    expect(await screen.findByText(EXPIRED)).toBeDefined();
  });

  it('AUTHZ-PAGE-14: Authorize or Deny answered 404 shows the unknown text', async () => {
    for (const [button, url] of [
      ['Authorize', AUTHORIZE_URL],
      ['Deny', DENY_URL],
    ] as const) {
      routes[`POST ${url}`] = failing(404);
      await renderPending();
      fireEvent.click(screen.getByRole('button', { name: button }));
      expect(await screen.findByText(UNKNOWN), button).toBeDefined();
      cleanup();
    }
  });

  it('AUTHZ-PAGE-15: Authorize or Deny answered 500, or a rejected fetch, shows the error text', async () => {
    for (const [button, url] of [
      ['Authorize', AUTHORIZE_URL],
      ['Deny', DENY_URL],
    ] as const) {
      for (const [what, handler] of [
        ['500', failing(500)],
        ['rejected fetch', networkError],
      ] as const) {
        routes[`POST ${url}`] = handler;
        await renderPending();
        fireEvent.click(screen.getByRole('button', { name: button }));
        expect(await screen.findByText(ERROR), `${button}, ${what}`).toBeDefined();
        cleanup();
      }
    }
  });

  it.each([
    ['authorized', AUTHORIZED],
    ['denied', DENIED],
    ['expired', EXPIRED],
    ['used', USED],
  ] as const)(
    'AUTHZ-PAGE-16: a loaded final state shows its text and no buttons: %s',
    async (status, text) => {
      routes[`GET ${READ_URL}`] = withStatus(status);
      render(<AuthorizeCard code={CODE} />);
      expect(await screen.findByText(text)).toBeDefined();
      expectNoActions();
      expect(screen.queryAllByLabelText('Code')).toHaveLength(0);
    },
  );

  it('AUTHZ-PAGE-17: a 401 on load goes to login with this page as next', async () => {
    routes[`GET ${READ_URL}`] = failing(401);
    render(<AuthorizeCard code="wdjb-mjht" />);
    await waitFor(() => {
      expect(replace).toHaveBeenCalledTimes(1);
    });
    expect(replace).toHaveBeenCalledWith(LOGIN_URL);
  });

  it('AUTHZ-PAGE-18: a 401 on Authorize or Deny goes to login with this page as next', async () => {
    for (const [button, url] of [
      ['Authorize', AUTHORIZE_URL],
      ['Deny', DENY_URL],
    ] as const) {
      replace.mockClear();
      routes[`POST ${url}`] = failing(401);
      await renderPending();
      fireEvent.click(screen.getByRole('button', { name: button }));
      await waitFor(() => {
        expect(replace, button).toHaveBeenCalledTimes(1);
      });
      expect(replace, button).toHaveBeenCalledWith(LOGIN_URL);
      cleanup();
    }
  });

  it('AUTHZ-PAGE-19: a 500 or a network error on load shows the error text', async () => {
    for (const [what, handler] of [
      ['500', failing(500)],
      ['network error', networkError],
    ] as const) {
      routes[`GET ${READ_URL}`] = handler;
      render(<AuthorizeCard code={CODE} />);
      expect(await screen.findByText(ERROR), what).toBeDefined();
      expectNoActions();
      cleanup();
    }
  });

  it('AUTHZ-PAGE-20: while the request loads, its card shows only skeleton lines; they are gone once it is pending', async () => {
    const pending = deferred();
    routes[`GET ${READ_URL}`] = pending.handler;
    render(<AuthorizeCard code={CODE} />);
    await flush();
    const card = document.querySelector<HTMLElement>('[data-slot="card"]');
    expect(card, 'the card').not.toBeNull();
    const shown = placeholders();
    expect(shown.length, 'placeholders').toBeGreaterThan(0);
    for (const placeholder of shown) {
      const hidden = placeholder.closest('[aria-hidden="true"]');
      expect(hidden, 'inside an aria-hidden element').not.toBeNull();
      expect(card !== null && hidden !== null && card.contains(hidden), 'inside the card').toBe(
        true,
      );
    }
    expect(screen.queryAllByRole('status', { hidden: true })).toHaveLength(0);
    expect(screen.queryAllByRole('alert', { hidden: true })).toHaveLength(0);
    expectNoActions();
    expect(screen.queryByLabelText('Code')).toBeNull();
    expect(document.querySelectorAll('input')).toHaveLength(0);
    pending.resolve(answer(200, { authorization: authorization('pending') }));
    await screen.findByRole('button', { name: 'Authorize' });
    expect(placeholders()).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Deny' })).toBeDefined();
  });

  it('AUTHZ-PAGE-21: a failed load replaces the skeleton lines with its message', async () => {
    for (const [status, message] of [
      [404, UNKNOWN],
      [500, ERROR],
    ] as const) {
      const pending = deferred();
      routes[`GET ${READ_URL}`] = pending.handler;
      render(<AuthorizeCard code={CODE} />);
      await flush();
      expect(placeholders().length, `placeholders before the ${status}`).toBeGreaterThan(0);
      pending.resolve(answer(status, { error: { code: 'x', message: `answered ${status}` } }));
      expect(await screen.findByText(message), String(status)).toBeDefined();
      if (status === 404) expect(codeField()).toBeDefined();
      expect(placeholders(), `placeholders after the ${status}`).toHaveLength(0);
      expectNoActions();
      cleanup();
    }
  });
});
