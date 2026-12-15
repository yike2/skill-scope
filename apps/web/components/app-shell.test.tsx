// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { AppShell } from './app-shell.tsx';
import { ThemeProvider } from './theme-provider.tsx';

const navigation = vi.hoisted(() => ({
  router: { replace: (() => {}) as (url: string) => void },
  pathname: '/results',
}));

vi.mock('next/navigation', () => ({
  useRouter: () => navigation.router,
  usePathname: () => navigation.pathname,
}));

const CREATED_AT = '2026-12-01T00:00:00.000Z';
const USER_ID = '6f1c2a4e-8b3d-4c7a-9e21-0d5b7f3a1c01';

let replace: Mock<(url: string) => void>;
let fetchMock: Mock<typeof fetch>;
let me: () => Promise<Response>;
let logout: () => Promise<Response>;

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

function matchMediaStub(query: string): MediaQueryList {
  return {
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  } as MediaQueryList;
}

beforeEach(() => {
  replace = vi.fn<(url: string) => void>();
  navigation.router = { replace };
  navigation.pathname = '/results';
  me = () => Promise.resolve(answer(200, { user: meUser('full@example.com') }));
  logout = () => Promise.resolve(answer(204, null));
  fetchMock = vi.fn<typeof fetch>((input) => {
    const url = urlOf(input);
    if (url === '/api/auth/me') return me();
    if (url === '/api/auth/logout') return logout();
    return Promise.resolve(answer(404, { error: 'not found' }));
  });
  vi.stubGlobal('fetch', fetchMock);
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn(matchMediaStub),
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  document.documentElement.className = '';
});

function meUser(email: string): { id: string; email: string; createdAt: string } {
  return { id: USER_ID, email, createdAt: CREATED_AT };
}

function renderShell(): ReturnType<typeof render> {
  return render(
    <ThemeProvider>
      <AppShell>
        <p>Page content</p>
      </AppShell>
    </ThemeProvider>,
  );
}

function meCalls(): number {
  return fetchMock.mock.calls.filter(([input]) => urlOf(input) === '/api/auth/me').length;
}

/** After fetch was called for /api/auth/me and pending promises were flushed. */
async function settle(): Promise<void> {
  await waitFor(() => {
    expect(meCalls()).toBeGreaterThanOrEqual(1);
  });
  await act(async () => {});
}

function sidebar(): HTMLElement {
  const found = Array.from(document.querySelectorAll<HTMLElement>('[data-slot="sidebar"]'));
  expect(found, 'one sidebar').toHaveLength(1);
  const [el] = found;
  if (el === undefined) throw new Error('no sidebar');
  return el;
}

function menu(): HTMLElement {
  const found = Array.from(sidebar().querySelectorAll<HTMLElement>('[data-sidebar="menu"]'));
  expect(found, 'one sidebar menu').toHaveLength(1);
  const [el] = found;
  if (el === undefined) throw new Error('no sidebar menu');
  return el;
}

function resultsLink(): HTMLElement {
  const links = within(sidebar()).queryAllByRole('link', { name: 'Evaluation Results' });
  expect(links, 'the Evaluation Results link').toHaveLength(1);
  const [link] = links;
  if (link === undefined) throw new Error('no Evaluation Results link');
  return link;
}

function runtimesLink(): HTMLElement {
  const links = within(sidebar()).queryAllByRole('link', { name: 'Runtimes' });
  expect(links, 'the Runtimes link').toHaveLength(1);
  const [link] = links;
  if (link === undefined) throw new Error('no Runtimes link');
  return link;
}

/** No email shown, and the rest of the shell still renders. */
function expectShellWithoutEmail(): void {
  const side = sidebar();
  expect(side.textContent ?? '').not.toContain('@');
  expect(within(side).queryAllByText('Skill Scope').length).toBeGreaterThanOrEqual(1);
  expect(resultsLink().getAttribute('href')).toBe('/results');
  expect(screen.queryAllByRole('button', { name: 'Log out' })).toHaveLength(1);
}

describe('AppShell', () => {
  it('SHELL-01: the sidebar holds the product name and the page sits in main', async () => {
    renderShell();
    await settle();
    const side = sidebar();
    expect(within(side).queryAllByText('Skill Scope').length).toBeGreaterThanOrEqual(1);
    const content = screen.getByText('Page content');
    expect(content.closest('main')).not.toBeNull();
    expect(side.contains(content)).toBe(false);
  });

  it('SHELL-02: the sidebar menu links are Evaluation Results, Runtimes and Docs, Evaluation Results current on /results', async () => {
    renderShell();
    await settle();
    expect(
      within(menu())
        .queryAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Evaluation Results', 'Runtimes', 'Docs']);
    const docs = within(menu()).getByRole('link', { name: 'Docs' });
    expect(docs.getAttribute('href')).toBe('/docs');
    expect(docs.hasAttribute('aria-current')).toBe(false);
    const results = resultsLink();
    expect(results.getAttribute('href')).toBe('/results');
    expect(results.getAttribute('aria-current')).toBe('page');
    const runtimes = runtimesLink();
    expect(runtimes.getAttribute('href')).toBe('/runtimes');
    expect(runtimes.hasAttribute('aria-current')).toBe(false);
    expect(within(sidebar()).queryAllByRole('link', { name: 'History' })).toHaveLength(0);
  });

  it('SHELL-03: Evaluation Results is current on the detail pages', async () => {
    for (const path of ['/skills/example-plugin%3Agrilling', '/subagents/Explore', '/rule-files']) {
      navigation.pathname = path;
      renderShell();
      await settle();
      expect(resultsLink().getAttribute('aria-current'), path).toBe('page');
      cleanup();
    }
  });

  it('SHELL-04: Evaluation Results is not current on another page', async () => {
    navigation.pathname = '/runtimes';
    renderShell();
    await settle();
    expect(resultsLink().hasAttribute('aria-current')).toBe(false);
  });

  it('SHELL-16: only the current entry carries data-active, which the active style keys on', async () => {
    navigation.pathname = '/runtimes';
    const { unmount } = renderShell();
    await settle();
    expect(resultsLink().hasAttribute('data-active'), 'inactive entry').toBe(false);
    unmount();

    navigation.pathname = '/results';
    renderShell();
    await settle();
    expect(resultsLink().hasAttribute('data-active'), 'active entry').toBe(true);
  });

  it("SHELL-05: the sidebar shows the user's email", async () => {
    renderShell();
    await waitFor(() => {
      expect(sidebar().textContent ?? '').toContain('full@example.com');
    });
    expect(meCalls()).toBe(1);
  });

  it('SHELL-06: an email holding HTML shows as text', async () => {
    const email = '<img src=x onerror=alert(1)>@example.com';
    me = () => Promise.resolve(answer(200, { user: meUser(email) }));
    renderShell();
    const shown = await within(sidebar()).findByText(email);
    expect(shown.textContent).toBe(email);
    expect(shown.children).toHaveLength(0);
    expect(sidebar().querySelector('img')).toBeNull();
    expect(sidebar().querySelector('script')).toBeNull();
  });

  it('SHELL-07: a 401 from me shows no email', async () => {
    me = () => Promise.resolve(answer(401, { error: 'Not logged in.' }));
    renderShell();
    await settle();
    expectShellWithoutEmail();
  });

  it('SHELL-08: a 500 from me shows no email', async () => {
    me = () => Promise.resolve(answer(500, { error: 'Server error.' }));
    renderShell();
    await settle();
    expectShellWithoutEmail();
  });

  it('SHELL-09: a network error from me shows no email', async () => {
    me = () => Promise.reject(new TypeError('Failed to fetch'));
    renderShell();
    await settle();
    expectShellWithoutEmail();
  });

  it('SHELL-10: Log out posts the logout request, then goes to /login', async () => {
    renderShell();
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Log out' }));
    await waitFor(() => {
      expect(replace).toHaveBeenCalledTimes(1);
    });
    expect(replace).toHaveBeenCalledWith('/login');
    const call = fetchMock.mock.calls.find(([input]) => urlOf(input) === '/api/auth/logout');
    expect(call, 'a logout request').toBeDefined();
    expect(call?.[1]?.method).toBe('POST');
  });

  it('SHELL-11: Log out goes to /login also when the request fails', async () => {
    const failures: (() => Promise<Response>)[] = [
      () => Promise.reject(new TypeError('Failed to fetch')),
      () => Promise.resolve(answer(500, { error: 'Server error.' })),
    ];
    for (const failure of failures) {
      replace.mockClear();
      logout = failure;
      renderShell();
      await settle();
      fireEvent.click(screen.getByRole('button', { name: 'Log out' }));
      await waitFor(() => {
        expect(replace).toHaveBeenCalledTimes(1);
      });
      expect(replace).toHaveBeenCalledWith('/login');
      await act(async () => {});
      expect(replace).toHaveBeenCalledTimes(1);
      cleanup();
    }
  });

  it('SHELL-12: the theme switch sits in the sidebar', async () => {
    renderShell();
    await settle();
    for (const name of ['System', 'Light', 'Dark']) {
      expect(within(sidebar()).queryAllByRole('radio', { name }), name).toHaveLength(1);
    }
  });

  it('SHELL-13: a 200 from me without a user shows no email', async () => {
    for (const body of [{}, { user: null }]) {
      me = () => Promise.resolve(answer(200, body));
      renderShell();
      await settle();
      expectShellWithoutEmail();
      cleanup();
    }
  });

  it('SHELL-17: the product name in the sidebar and in the mobile top bar is a link to / named Skill Scope home', async () => {
    renderShell();
    await settle();
    const inSidebar = within(sidebar()).queryAllByRole('link', { name: 'Skill Scope home' });
    expect(inSidebar, 'one home link in the sidebar').toHaveLength(1);
    const all = screen.queryAllByRole('link', { name: 'Skill Scope home' });
    expect(all, 'the sidebar link and the top bar link').toHaveLength(2);
    const topBar = all.find((link) => !sidebar().contains(link));
    expect(topBar?.closest('header'), 'the top bar link sits in a header').not.toBeNull();
    for (const link of all) {
      expect(link.getAttribute('href')).toBe('/');
      expect(link.textContent ?? '').toContain('Skill Scope');
      expect(link.hasAttribute('aria-current')).toBe(false);
    }
    expect(within(menu()).queryAllByRole('link', { name: 'Skill Scope home' })).toHaveLength(0);
  });

  it('SHELL-14: Runtimes is current on /runtimes, Evaluation Results is not', async () => {
    navigation.pathname = '/runtimes';
    renderShell();
    await settle();
    expect(runtimesLink().getAttribute('aria-current')).toBe('page');
    expect(resultsLink().hasAttribute('aria-current')).toBe(false);
  });
});
