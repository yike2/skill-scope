import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, request, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import type { Runtime } from '../src/api.ts';
import { INSTALL_COMMAND } from '../src/install-command.ts';

interface TestAccount {
  email: string;
  password: string;
}

const ORIGIN = 'http://localhost:3000';
const NEW_PASSWORD = 'valid-password';
const LONG_NAME = 'a'.repeat(100);
const HTML_NAME = '<img src=x onerror=alert(1)>';
const DARK_CLASS = /(^|\s)dark(\s|$)/;
const TOKEN_RE = /^ssr_[A-Za-z0-9_-]{43}$/;
const COMMAND = `skill-scope connect --server ${ORIGIN}`;
const IN_PROGRESS =
  'This Runtime already has a grading run waiting or running. Wait for it to finish.';
const NAME_RULE =
  'The name must be 1 to 100 characters after trimming, with no control or format character';

function password(email: string): string {
  const accounts = JSON.parse(
    readFileSync(new URL('../src/mock/test-accounts.json', import.meta.url), 'utf8'),
  ) as TestAccount[];
  const found = accounts.find((a) => a.email === email);
  if (found === undefined) throw new Error(`test account ${email} missing`);
  return found.password;
}

/** Registers a fresh account, which gets the seeded Runtimes and grading requests. */
async function registerFresh(page: Page, tag: string): Promise<void> {
  await page.goto('/register');
  await page.getByLabel('Email').fill(`${tag}-${randomUUID()}@example.com`);
  await page.getByLabel('Password').fill(NEW_PASSWORD);
  await page.getByRole('button', { name: 'Register' }).click();
  await expect(page).toHaveURL(/\/results$/);
}

async function logIn(page: Page, email: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password(email));
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/results$/);
}

async function openRuntimes(page: Page): Promise<void> {
  await page.goto('/runtimes');
  await expect(page.getByRole('heading', { level: 1, name: 'Runtimes' })).toBeVisible();
}

/** The data row of the Runtimes table that holds this exact name. */
function runtimeRow(page: Page, name: string): Locator {
  return page
    .getByRole('row')
    .filter({ has: page.getByText(name, { exact: true }) })
    .filter({ has: page.getByRole('button', { name: 'Revoke' }) });
}

/** The data rows of the grading requests table. */
function requestRows(page: Page): Locator {
  return page
    .getByRole('row')
    .filter({ has: page.locator('td') })
    .filter({ hasNot: page.getByRole('button', { name: 'Revoke' }) });
}

async function expectNoSidewaysScroll(page: Page, where: string): Promise<void> {
  const pageFits = await page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth,
  );
  expect(pageFits, `${where}: page scroll width`).toBe(true);
}

/** Creates a Runtime through the dialog and answers the token it shows; the dialog stays open. */
async function createInDialog(page: Page, name: string): Promise<string> {
  await page.getByRole('button', { name: 'Create Runtime' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByRole('button', { name: 'Create' }).click();
  const token = dialog.locator('code').filter({ hasText: /^ssr_/ });
  await expect(token).toHaveCount(1);
  return (await token.textContent()) ?? '';
}

test('E2E-08: the Runtimes page: create with the token once, start grading, revoke', async ({
  page,
  context,
}) => {
  await registerFresh(page, 'e2e08');

  // Open Runtimes from the sidebar.
  const link = page.getByRole('link', { name: 'Runtimes' });
  await link.click();
  await expect(page).toHaveURL(`${ORIGIN}/runtimes`);
  await expect(link).toHaveAttribute('aria-current', 'page');

  // The seed.
  const work = runtimeRow(page, 'work-laptop');
  const home = runtimeRow(page, 'home-desktop');
  await expect(work.getByText('online', { exact: true })).toBeVisible();
  await expect(work.getByRole('button', { name: 'Start grading' })).toBeEnabled();
  await expect(home.getByText('offline', { exact: true })).toBeVisible();
  await expect(home.getByRole('button', { name: 'Start grading' })).toBeDisabled();
  const requests = requestRows(page);
  for (const status of ['waiting', 'running', 'done', 'failed']) {
    await expect(requests.getByText(status, { exact: true })).toHaveCount(1);
  }
  await expect(requests.filter({ hasText: '12 graded' })).toHaveCount(1);
  await expect(
    requests.filter({ hasText: 'Another grading run is using this database' }),
  ).toHaveCount(1);

  // Create e2e-laptop: the token once, apart from the install and connect commands, and copy it.
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ORIGIN });
  const token = await createInDialog(page, 'e2e-laptop');
  expect(token).toMatch(TOKEN_RE);
  const dialog = page.getByRole('dialog');
  expect(INSTALL_COMMAND, 'the install command').not.toBe('');
  const install = dialog.locator('code').filter({ hasText: INSTALL_COMMAND });
  await expect(install).toHaveText(INSTALL_COMMAND);
  expect((await install.textContent()) ?? '').not.toContain(token);
  const command = dialog.locator('code').filter({ hasText: '--server' });
  await expect(command).toHaveText(COMMAND);
  expect((await command.textContent()) ?? '').not.toContain(token);
  const codes = await dialog.locator('code').allTextContents();
  expect(codes.indexOf(INSTALL_COMMAND), 'the install command').toBeGreaterThanOrEqual(0);
  expect(codes.indexOf(INSTALL_COMMAND), 'install before connect').toBeLessThan(
    codes.indexOf(COMMAND),
  );
  await dialog.getByRole('button', { name: 'Copy token' }).click();
  await expect(dialog.getByText('Copied.', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(token);
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await page.content()).not.toContain(token);
  const firstRow = page
    .getByRole('row')
    .filter({ has: page.getByRole('button', { name: 'Revoke' }) })
    .first();
  await expect(firstRow.getByText('e2e-laptop', { exact: true })).toBeVisible();
  await expect(firstRow.getByText('offline', { exact: true })).toBeVisible();

  // Start grading on work-laptop with another model and the default limits.
  await work.getByRole('button', { name: 'Start grading' }).click();
  const grading = page.getByRole('dialog');
  await grading.getByLabel('Model', { exact: true }).selectOption('other');
  await grading.getByLabel('Model name').fill('claude-sonnet-4-5');
  await grading.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const newest = requests.first();
  await expect(newest.getByText('waiting', { exact: true })).toBeVisible();
  await expect(newest).toContainText('claude-sonnet-4-5');
  await expect(newest).toContainText('work-laptop');

  // A second start on it: run_in_progress.
  await work.getByRole('button', { name: 'Start grading' }).click();
  await grading.getByLabel('Model', { exact: true }).selectOption('sonnet');
  await grading.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(grading.getByRole('alert')).toHaveText(IN_PROGRESS);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // Revoke e2e-laptop: Cancel keeps it, confirming removes it.
  const created = runtimeRow(page, 'e2e-laptop');
  await created.getByRole('button', { name: 'Revoke' }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm.getByRole('heading', { name: 'Revoke e2e-laptop?' })).toBeVisible();
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(created).toHaveCount(1);
  await created.getByRole('button', { name: 'Revoke' }).click();
  await confirm.getByRole('button', { name: 'Revoke' }).click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(created).toHaveCount(0);

  // Revoke work-laptop: the new request fails with Runtime revoked.
  await work.getByRole('button', { name: 'Revoke' }).click();
  await confirm.getByRole('button', { name: 'Revoke' }).click();
  await expect(work).toHaveCount(0);
  const revoked = requests.filter({ hasText: 'claude-sonnet-4-5' });
  await expect(revoked.getByText('failed', { exact: true })).toBeVisible();
  await expect(revoked).toContainText('Runtime revoked');
  await expect(revoked).toContainText('Revoked Runtime');
});

test('E2E-09: names show as text, a refused name creates nothing, and another user gets 404', async ({
  page,
}) => {
  let dialogs = 0;
  page.on('dialog', (dialog) => {
    dialogs += 1;
    void dialog.dismiss();
  });
  await registerFresh(page, 'e2e09');
  await openRuntimes(page);

  // An HTML name shows as text.
  await createInDialog(page, HTML_NAME);
  await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();
  await expect(runtimeRow(page, HTML_NAME)).toHaveCount(1);
  await expect(page.locator('main img')).toHaveCount(0);
  expect(dialogs, 'no browser dialog fired').toBe(0);

  // A name of only spaces is refused with the rule and adds no row.
  const before = await page
    .getByRole('row')
    .filter({ has: page.getByRole('button', { name: 'Revoke' }) })
    .count();
  await page.getByRole('button', { name: 'Create Runtime' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill('   ');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(dialog.getByRole('alert')).toHaveText(NAME_RULE);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(
    page.getByRole('row').filter({ has: page.getByRole('button', { name: 'Revoke' }) }),
  ).toHaveCount(before);

  // empty@example.com, in a cookie-less context, cannot touch this user's Runtime.
  const listed = await page.request.get('/api/runtimes');
  expect(listed.status()).toBe(200);
  const { runtimes } = (await listed.json()) as { runtimes: Runtime[] };
  const target = runtimes.find((r) => r.name === 'work-laptop');
  if (target === undefined) throw new Error('no seeded work-laptop');
  const other = await request.newContext({ baseURL: ORIGIN });
  const login = await other.post('/api/auth/login', {
    data: { email: 'empty@example.com', password: password('empty@example.com') },
  });
  expect(login.status()).toBe(200);
  const setCookie = login.headers()['set-cookie'] ?? '';
  const cookie = setCookie.split(';')[0] ?? '';
  expect(cookie).toMatch(/^skill_scope_login=.+/);
  const headers = { cookie };
  const id = encodeURIComponent(target.id);
  expect((await other.delete(`/api/runtimes/${id}`, { headers })).status()).toBe(404);
  const started = await other.post(`/api/runtimes/${id}/grading-requests`, {
    headers,
    data: { model: 'sonnet' },
  });
  expect(started.status()).toBe(404);
  await other.dispose();
  await page.reload();
  await expect(runtimeRow(page, 'work-laptop')).toHaveCount(1);
});

test.describe('at 390 px with a dark system colour scheme', () => {
  test.use({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' });

  test('E2E-10: /runtimes and its dialogs fit 390 px in dark', async ({ page }) => {
    const html = page.locator('html');
    await registerFresh(page, 'e2e10');
    await openRuntimes(page);

    await createInDialog(page, LONG_NAME);
    await expect(html).toHaveClass(DARK_CLASS);
    await expectNoSidewaysScroll(page, 'the create dialog showing a token');
    await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();
    await expect(runtimeRow(page, LONG_NAME)).toHaveCount(1);
    await expectNoSidewaysScroll(page, '/runtimes with a 100-character name');

    await runtimeRow(page, 'work-laptop').getByRole('button', { name: 'Start grading' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(html).toHaveClass(DARK_CLASS);
    await expectNoSidewaysScroll(page, 'the grading dialog');
  });
});

test('E2E-11: the page polls only while a grading request is open', async ({ page }) => {
  const isRequests = (url: string): boolean => new URL(url).pathname === '/api/grading-requests';

  await registerFresh(page, 'e2e11');
  const first = page.waitForResponse((r) => isRequests(r.url()));
  await page.goto('/runtimes');
  await first;
  await page.waitForRequest((r) => isRequests(r.url()), { timeout: 4000 });

  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await logIn(page, 'empty@example.com');
  const firstEmpty = page.waitForResponse((r) => isRequests(r.url()));
  await page.goto('/runtimes');
  await firstEmpty;
  const second = await page
    .waitForRequest((r) => isRequests(r.url()), { timeout: 4000 })
    .then(
      () => true,
      () => false,
    );
  expect(second, 'a second GET /api/grading-requests within 4 s').toBe(false);
});

test('E2E-16: a done grading request shows its estimated cost', async ({ page }) => {
  await registerFresh(page, 'e2e16');
  await openRuntimes(page);

  const done = requestRows(page).filter({
    hasText: '12 graded, 3 skipped, 1 failed, 15 uploaded, estimated cost $1.84',
  });
  await expect(done).toHaveCount(1);
  await expect(done).toBeVisible();
});
