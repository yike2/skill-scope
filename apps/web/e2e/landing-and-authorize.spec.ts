import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, request, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import type { NewAuthorization, TokenPoll } from '../src/api.ts';
import { INSTALL_COMMAND } from '../src/install-command.ts';
import { connectFakeDaemon } from './fake-daemon.ts';
import type { FakeDaemon } from './fake-daemon.ts';

interface TestAccount {
  email: string;
  password: string;
}

const ORIGIN = 'http://localhost:3000';
const NEW_PASSWORD = 'valid-password';
const LONG_NAME = 'a'.repeat(100);
const DARK_CLASS = /(^|\s)dark(\s|$)/;
const HERO = 'See how your Skills, Subagents and Rule Files perform in real Sessions.';
const TOKEN_RE = /^ssr_[A-Za-z0-9_-]{43}$/;
/** The timeout of every expect that waits for the Runtimes page's 3 s poll. */
const POLL_WAIT = 10_000;

function password(email: string): string {
  const accounts = JSON.parse(
    readFileSync(new URL('../src/mock/test-accounts.json', import.meta.url), 'utf8'),
  ) as TestAccount[];
  const found = accounts.find((a) => a.email === email);
  if (found === undefined) throw new Error(`test account ${email} missing`);
  return found.password;
}

function freshEmail(tag: string): string {
  return `${tag}-${randomUUID()}@example.com`;
}

/** Fills the login form on the current page and submits it. */
async function submitLogin(page: Page, email: string, secret: string): Promise<void> {
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(secret);
  await page.getByRole('button', { name: 'Log in' }).click();
}

async function submitRegister(page: Page, email: string): Promise<void> {
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(NEW_PASSWORD);
  await page.getByRole('button', { name: 'Register' }).click();
}

async function logIn(page: Page): Promise<void> {
  await page.goto('/login');
  await submitLogin(page, 'full@example.com', password('full@example.com'));
  await expect(page).toHaveURL(/\/results$/);
}

async function logOutFromSidebar(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login$/);
}

/** A cookie-less request context that plays the CLI. */
function cliContext(): Promise<APIRequestContext> {
  return request.newContext({ baseURL: ORIGIN });
}

async function createRequest(cli: APIRequestContext, name: string): Promise<NewAuthorization> {
  const response = await cli.post('/api/authorizations', { data: { name } });
  expect(response.status()).toBe(201);
  return (await response.json()) as NewAuthorization;
}

async function poll(cli: APIRequestContext, deviceCode: string): Promise<TokenPoll> {
  const response = await cli.post('/api/authorizations/token', { data: { deviceCode } });
  expect(response.status()).toBe(200);
  return (await response.json()) as TokenPoll;
}

async function expectNoSidewaysScroll(page: Page, where: string): Promise<void> {
  const pageFits = await page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth,
  );
  expect(pageFits, `${where}: page scroll width`).toBe(true);
}

test('E2E-04: the landing page, logged out and logged in, and a refused next', async ({
  page,
  context,
}) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: HERO })).toBeVisible();
  const header = page.locator('header');
  await expect(header.getByRole('link', { name: 'Log in', exact: true })).toBeVisible();
  await expect(header.getByRole('link', { name: 'Register', exact: true })).toBeVisible();

  // Copy install command puts the install command on the clipboard.
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ORIGIN });
  await page.getByRole('button', { name: 'Copy install command' }).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(INSTALL_COMMAND);
  const figure = page.locator('figure');
  const framedSkill = figure.getByText('example-plugin:grilling', { exact: true });
  await expect(framedSkill).toBeVisible();

  // The frame is inert: a click on a link inside it goes nowhere.
  expect(
    await framedSkill.evaluate((el) => el.closest('[inert]') !== null),
    'the framed link sits inside an inert element',
  ).toBe(true);
  const left = page
    .waitForURL((u) => u.pathname !== '/', { timeout: 3000 })
    .then(
      () => true,
      () => false,
    );
  await framedSkill.click({ force: true });
  expect(await left, 'a click inside the frame navigated').toBe(false);

  // Tab from the top of the page to the footer: focus never lands inside the figure.
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: HERO })).toBeVisible();
  let reachedFooter = false;
  for (let i = 0; i < 100 && !reachedFooter; i++) {
    await page.keyboard.press('Tab');
    const focus = await page.evaluate(() => {
      const active = document.activeElement;
      return {
        inFigure: active !== null && (document.querySelector('figure')?.contains(active) ?? false),
        inFooter: active !== null && (document.querySelector('footer')?.contains(active) ?? false),
        label: active?.textContent ?? '',
      };
    });
    expect(focus.inFigure, `Tab ${i + 1} focused "${focus.label}" inside the figure`).toBe(false);
    reachedFooter = focus.inFooter;
  }
  expect(reachedFooter, 'Tab reaches the footer').toBe(true);

  // Register from the header, then come back to / logged in.
  await header.getByRole('link', { name: 'Register', exact: true }).click();
  await expect(page).toHaveURL(/\/register$/);
  await submitRegister(page, freshEmail('e2e04'));
  await expect(page).toHaveURL(/\/results$/);
  await page.goto('/');
  await header.getByRole('link', { name: 'Open Evaluation Results' }).click();
  await expect(page).toHaveURL(/\/results$/);

  // A next that leaves the site is refused.
  for (const next of ['//evil.example', '/..//evil.example']) {
    await logOutFromSidebar(page);
    await page.goto(`/login?next=${next}`);
    await submitLogin(page, 'full@example.com', password('full@example.com'));
    await expect(page).toHaveURL(`${ORIGIN}/results`);
  }
});

test.describe('at 390 px with a dark system colour scheme', () => {
  test.use({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' });

  test('E2E-05: at 390 px with a dark system scheme, nothing scrolls sideways', async ({
    page,
  }) => {
    const html = page.locator('html');

    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: HERO })).toBeVisible();
    await expect(html).toHaveClass(DARK_CLASS);
    await expectNoSidewaysScroll(page, '/ logged out');

    await logIn(page);
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'Open Evaluation Results' }).first()).toBeVisible();
    await expect(html).toHaveClass(DARK_CLASS);
    await expectNoSidewaysScroll(page, '/ logged in');

    await page.goto('/authorize');
    await expect(page.getByLabel('Code')).toBeVisible();
    await expect(html).toHaveClass(DARK_CLASS);
    await expectNoSidewaysScroll(page, '/authorize');

    const cli = await cliContext();
    const created = await createRequest(cli, LONG_NAME);
    await page.goto(created.verificationUriComplete);
    await expect(page.getByText(LONG_NAME, { exact: true })).toBeVisible();
    await expect(html).toHaveClass(DARK_CLASS);
    await expectNoSidewaysScroll(page, '/authorize with a long name');
    await cli.dispose();
  });
});

test('E2E-06: the CLI is authorized from the browser, a GET changes nothing, a new user can register on the way, and a denied request is refused', async ({
  page,
  browser,
}) => {
  const cli = await cliContext();

  // Authorize, logged out at first.
  const first = await createRequest(cli, 'e2e-laptop');
  await page.goto(first.verificationUriComplete);
  await expect(page).toHaveURL(/\/login\?/);
  const loginUrl = new URL(page.url());
  expect(loginUrl.pathname).toBe('/login');
  expect(loginUrl.searchParams.get('next')).toBe(`/authorize?code=${first.userCode}`);
  await submitLogin(page, 'full@example.com', password('full@example.com'));
  await expect(page).toHaveURL(`${ORIGIN}/authorize?code=${first.userCode}`);
  await expect(page.getByText('e2e-laptop', { exact: true })).toBeVisible();
  await expect(page.getByText(first.userCode, { exact: true })).toBeVisible();

  const get = await page.request.get(`/api/authorizations/${first.userCode}/authorize`);
  expect(get.status()).toBe(405);
  expect(await poll(cli, first.deviceCode)).toEqual({ status: 'pending' });

  await page.getByRole('button', { name: 'Authorize' }).click();
  await expect(
    page.getByText('Authorized. Return to your terminal.', { exact: true }),
  ).toBeVisible();
  const collected = await poll(cli, first.deviceCode);
  expect(collected).toEqual({
    status: 'authorized',
    token: expect.stringMatching(/^ssr_/),
    email: 'full@example.com',
  });
  expect(await poll(cli, first.deviceCode)).toEqual({ status: 'used' });

  // A new user registers on the way and comes back to the request.
  const second = await createRequest(cli, 'e2e-laptop-2');
  const fresh = await browser.newContext();
  const freshPage = await fresh.newPage();
  await freshPage.goto(second.verificationUriComplete);
  await expect(freshPage).toHaveURL(/\/login\?/);
  await freshPage.getByRole('link', { name: 'Create an account' }).click();
  await expect(freshPage).toHaveURL(/\/register\?/);
  await submitRegister(freshPage, freshEmail('e2e06'));
  await expect(freshPage).toHaveURL(`${ORIGIN}/authorize?code=${second.userCode}`);
  await expect(freshPage.getByText('e2e-laptop-2', { exact: true })).toBeVisible();
  await expect(freshPage.getByText(second.userCode, { exact: true })).toBeVisible();
  await fresh.close();

  // Deny.
  const third = await createRequest(cli, 'e2e-laptop-3');
  await page.goto(third.verificationUriComplete);
  await expect(page.getByText('e2e-laptop-3', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Deny' }).click();
  await expect(page.getByText('Denied. Nothing was connected.', { exact: true })).toBeVisible();
  expect(await poll(cli, third.deviceCode)).toEqual({ status: 'denied' });

  await cli.dispose();
});

test('E2E-07: every response carries the framing headers', async ({ page }) => {
  const anonymous = await cliContext();
  const headersOf: [string, Record<string, string>][] = [];

  const landing = await anonymous.get('/', { maxRedirects: 0 });
  expect(landing.status()).toBe(200);
  headersOf.push(['/ logged out', landing.headers()]);

  const login = await anonymous.get('/login', { maxRedirects: 0 });
  expect(login.status()).toBe(200);
  headersOf.push(['/login', login.headers()]);

  const api = await anonymous.post('/api/authorizations', { data: { name: 'e2e-headers' } });
  expect(api.status()).toBe(201);
  headersOf.push(['POST /api/authorizations', api.headers()]);

  await logIn(page);
  const authorizePage = await page.goto('/authorize');
  expect(authorizePage, 'a response for /authorize').not.toBeNull();
  expect(new URL(page.url()).pathname).toBe('/authorize');
  headersOf.push(['/authorize logged in', (await authorizePage?.allHeaders()) ?? {}]);

  for (const [where, headers] of headersOf) {
    expect(headers['content-security-policy'], where).toBe("frame-ancestors 'none'");
    expect(headers['x-frame-options'], where).toBe('DENY');
  }
  await anonymous.dispose();
});

test('E2E-21: a machine authorized in the browser gets a real Runtime that connects, shows online and is revocable', async ({
  browser,
}) => {
  const cli = await cliContext();
  const fresh = await browser.newContext();
  let daemon: FakeDaemon | undefined;
  try {
    // The CLI starts a request; the page link is on this server.
    const name = `e2e-browser-${randomUUID()}`;
    const created = await createRequest(cli, name);
    expect(created.verificationUriComplete.startsWith(`${ORIGIN}/authorize?code=`)).toBe(true);

    // A freshly registered user authorizes it.
    const email = freshEmail('e2e21');
    const page = await fresh.newPage();
    await page.goto('/register');
    await submitRegister(page, email);
    await expect(page).toHaveURL(/\/results$/);
    await page.goto(created.verificationUriComplete);
    await expect(page.getByText(name, { exact: true })).toBeVisible();
    await expect(page.getByText(created.userCode, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Authorize' }).click();
    await expect(
      page.getByText('Authorized. Return to your terminal.', { exact: true }),
    ).toBeVisible();

    // The poll gets a real Runtime token and that user's email, once.
    const collected = await poll(cli, created.deviceCode);
    expect(collected).toEqual({
      status: 'authorized',
      token: expect.stringMatching(TOKEN_RE),
      email,
    });
    if (collected.status !== 'authorized') throw new Error('not authorized');
    expect(await poll(cli, created.deviceCode)).toEqual({ status: 'used' });

    // The request is bound to the new user: another account gets 404.
    const other = await request.newContext({ baseURL: ORIGIN });
    const login = await other.post('/api/auth/login', {
      data: { email: 'full@example.com', password: password('full@example.com') },
    });
    expect(login.status()).toBe(200);
    const cookie = (login.headers()['set-cookie'] ?? '').split(';')[0] ?? '';
    expect(cookie).toMatch(/^__Host-skill_scope_login=.+/);
    const read = await other.get(`/api/authorizations/${created.userCode}`, {
      headers: { cookie },
    });
    expect(read.status()).toBe(404);
    await other.dispose();

    // The new user's Runtimes page lists it under its name, offline.
    await page.goto('/runtimes');
    await expect(page.getByRole('heading', { level: 1, name: 'Runtimes' })).toBeVisible();
    const row = page
      .getByRole('row')
      .filter({ has: page.getByText(name, { exact: true }) })
      .filter({ has: page.getByRole('button', { name: 'Revoke' }) });
    await expect(row).toHaveCount(1);
    await expect(row.getByText('offline', { exact: true })).toBeVisible();

    // A daemon connects with the token: online without a reload.
    daemon = await connectFakeDaemon(collected.token);
    await expect(row.getByText('online', { exact: true })).toBeVisible({ timeout: POLL_WAIT });

    // Revoke closes the daemon with 4401 and removes the row.
    await row.getByRole('button', { name: 'Revoke' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke' }).click();
    await expect(row).toHaveCount(0);
    expect(await daemon.closed).toBe(4401);
  } finally {
    daemon?.close();
    await fresh.close();
    await cli.dispose();
  }
});
