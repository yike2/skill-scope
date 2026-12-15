import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, request, test } from '@playwright/test';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import type { GradedSession } from '@skill-scope/grader';
import type { Runtime, Upload, UploadResult } from '../src/api.ts';
import { INSTALL_COMMAND, LATEST_RELEASE_URL } from '../src/install-command.ts';
import { connectFakeDaemon } from './fake-daemon.ts';
import type { FakeDaemon } from './fake-daemon.ts';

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
const COMMAND = `skill-scope connect --server ${ORIGIN} --with-token`;
const IN_PROGRESS =
  'This Runtime already has a grading run waiting or running. Wait for it to finish.';
const NO_RUNTIMES = 'No Runtimes yet. Create one to connect a machine.';
const NO_REQUESTS = 'No grading requests yet.';
/** The timeout of every expect that waits for the page's 3 s poll. */
const POLL_WAIT = 10_000;
const DEFAULT_LIMITS = { days: 7, skipChangedWithinMinutes: 30, limit: 20 };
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

/** Registers a fresh account, which has no Runtimes, grading requests or uploads. */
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

/** The Runtime of this name in GET /api/runtimes, as the logged-in page sees it. */
async function listedRuntime(page: Page, name: string): Promise<Runtime> {
  const listed = await page.request.get('/api/runtimes');
  expect(listed.status()).toBe(200);
  const { runtimes } = (await listed.json()) as { runtimes: Runtime[] };
  const found = runtimes.find((r) => r.name === name);
  if (found === undefined) throw new Error(`no Runtime named ${name}`);
  return found;
}

/** Waits until the row of this name on the open page shows online; no reload, so the poll shows it. */
async function waitOnline(page: Page, name: string): Promise<void> {
  await expect(runtimeRow(page, name).getByText('online', { exact: true })).toBeVisible({
    timeout: POLL_WAIT,
  });
}

/** A login cookie header of a test account, in a context of its own. */
async function loggedInContext(
  email: string,
): Promise<{ context: APIRequestContext; headers: Record<string, string> }> {
  const context = await request.newContext({ baseURL: ORIGIN });
  const login = await context.post('/api/auth/login', {
    data: { email, password: password(email) },
  });
  expect(login.status()).toBe(200);
  const cookie = (login.headers()['set-cookie'] ?? '').split(';')[0] ?? '';
  expect(cookie).toMatch(/^__Host-skill_scope_login=.+/);
  return { context, headers: { cookie } };
}

test('E2E-08: the Runtimes page: create with the token once, connect, start grading, revoke', async ({
  page,
  context,
}) => {
  let daemon: FakeDaemon | undefined;
  try {
    await registerFresh(page, 'e2e08');

    // Open Runtimes from the sidebar: a fresh account has nothing yet.
    const link = page.getByRole('link', { name: 'Runtimes' });
    await link.click();
    await expect(page).toHaveURL(`${ORIGIN}/runtimes`);
    await expect(link).toHaveAttribute('aria-current', 'page');
    await expect(page.getByText(NO_RUNTIMES, { exact: true })).toBeVisible();
    await expect(page.getByText(NO_REQUESTS, { exact: true })).toBeVisible();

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
    // The connect command is copied too; read from the clipboard, since two notes now say Copied.
    await dialog.getByRole('button', { name: 'Copy connect command' }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(COMMAND);
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await page.content()).not.toContain(token);
    const created = runtimeRow(page, 'e2e-laptop');
    await expect(created.getByText('offline', { exact: true })).toBeVisible();
    await expect(created.getByRole('button', { name: 'Start grading' })).toBeDisabled();

    // Offline, Reconnect shows the daemon command; Done closes it.
    await created.getByRole('button', { name: 'Reconnect' }).click();
    const reconnect = page.getByRole('dialog');
    await expect(reconnect.locator('code')).toHaveText(['skill-scope daemon']);
    await reconnect.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // The fake daemon connects with the token: the Runtime is online, with no Reconnect.
    daemon = await connectFakeDaemon(token);
    await waitOnline(page, 'e2e-laptop');
    await expect(created.getByText('online', { exact: true })).toBeVisible();
    await expect(created.getByRole('button', { name: 'Start grading' })).toBeEnabled();
    await expect(created.getByRole('button', { name: 'Reconnect' })).toHaveCount(0);

    // Start grading with another model and the default limits: the daemon gets exactly that.
    await created.getByRole('button', { name: 'Start grading' }).click();
    const grading = page.getByRole('dialog');
    await grading.getByLabel('Model', { exact: true }).selectOption('other');
    await grading.getByLabel('Model name').fill('claude-sonnet-4-5');
    await grading.getByRole('button', { name: 'Start', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const grade = await daemon.nextGrade();
    expect(grade).toEqual({
      type: 'grade',
      requestId: expect.any(String),
      options: { model: 'claude-sonnet-4-5', ...DEFAULT_LIMITS },
    });
    const requests = requestRows(page);
    const newest = requests.first();
    await expect(newest.getByText('waiting', { exact: true })).toBeVisible();
    await expect(newest).toContainText('e2e-laptop');

    // A second start on it: run_in_progress.
    await created.getByRole('button', { name: 'Start grading' }).click();
    await grading.getByLabel('Model', { exact: true }).selectOption('sonnet');
    await grading.getByRole('button', { name: 'Start', exact: true }).click();
    await expect(grading.getByRole('alert')).toHaveText(IN_PROGRESS);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // The daemon reports started, progress, then done: running with a bar, then done with the
    // counts and a dash in the Cost column.
    daemon.send({ type: 'started', requestId: grade.requestId });
    await expect(newest.getByText('running', { exact: true })).toBeVisible();
    daemon.send({ type: 'progress', requestId: grade.requestId, done: 1, total: 2 });
    const bar = newest.getByRole('progressbar', { name: 'Grading progress' });
    await expect(bar).toBeVisible();
    await expect(bar).toHaveAttribute('aria-valuenow', '1');
    await expect(bar).toHaveAttribute('aria-valuemax', '2');
    await expect(newest.getByText('1 of 2 Sessions', { exact: true })).toBeVisible();
    daemon.send({
      type: 'done',
      requestId: grade.requestId,
      counts: { graded: 2, skipped: 1, failed: 0 },
    });
    await expect(newest.getByText('done', { exact: true })).toBeVisible();
    await expect(newest).toContainText('2 graded, 1 skipped, 0 failed, 0 uploaded');
    await expect(newest).not.toContainText('estimated cost');
    await expect(newest).not.toContainText('$');
    await expect(newest.locator('td').last()).toContainText('No cost');
    await expect(newest.getByRole('progressbar')).toHaveCount(0);
    await expect(newest).not.toContainText('of 2 Sessions');

    // A start after done is waiting again.
    await created.getByRole('button', { name: 'Start grading' }).click();
    await grading.getByLabel('Model', { exact: true }).selectOption('sonnet');
    await grading.getByRole('button', { name: 'Start', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const again = await daemon.nextGrade();
    expect(again.requestId).not.toBe(grade.requestId);
    await expect(requests.first().getByText('waiting', { exact: true })).toBeVisible();

    // The daemon finishes it; a start on the preselected default sends no model at all.
    daemon.send({ type: 'started', requestId: again.requestId });
    daemon.send({
      type: 'done',
      requestId: again.requestId,
      counts: { graded: 0, skipped: 0, failed: 0 },
    });
    await expect(requests.first().getByText('done', { exact: true })).toBeVisible();
    await created.getByRole('button', { name: 'Start grading' }).click();
    await expect(grading.getByLabel('Model', { exact: true })).toHaveValue('default');
    await grading.getByRole('button', { name: 'Start', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const byDefault = await daemon.nextGrade();
    expect(byDefault).toStrictEqual({
      type: 'grade',
      requestId: expect.any(String),
      options: DEFAULT_LIMITS,
    });
    await expect(requests.first().getByText('waiting', { exact: true })).toBeVisible();

    // Revoke: Cancel keeps it; confirming removes it, fails the open request, closes the daemon.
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
    const revoked = requests.first();
    await expect(revoked.getByText('failed', { exact: true })).toBeVisible();
    await expect(revoked).toContainText('Runtime revoked');
    await expect(revoked).toContainText('Revoked Runtime');
    // The failed request shows the update hint, linking to the latest Release.
    await expect(revoked).toContainText(
      'If this keeps failing, update the CLI on that machine to the latest release.',
    );
    expect(LATEST_RELEASE_URL, 'the latest Release page').not.toBe('');
    await expect(revoked.getByRole('link', { name: 'the latest release' })).toHaveAttribute(
      'href',
      LATEST_RELEASE_URL,
    );
    expect(await daemon.closed).toBe(4401);
  } finally {
    daemon?.close();
  }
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

  // empty@example.com, in a cookie-less context, cannot touch the Runtime this user created.
  const target = await listedRuntime(page, HTML_NAME);
  const other = await loggedInContext('empty@example.com');
  const id = encodeURIComponent(target.id);
  const headers = other.headers;
  expect((await other.context.delete(`/api/runtimes/${id}`, { headers })).status()).toBe(404);
  const started = await other.context.post(`/api/runtimes/${id}/grading-requests`, {
    headers,
    data: { model: 'sonnet' },
  });
  expect(started.status()).toBe(404);
  await other.context.dispose();
  await page.reload();
  await expect(runtimeRow(page, HTML_NAME)).toHaveCount(1);
});

test.describe('at 390 px with a dark system colour scheme', () => {
  test.use({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' });

  test('E2E-10: /runtimes and its dialogs fit 390 px in dark', async ({ page }) => {
    let daemon: FakeDaemon | undefined;
    try {
      const html = page.locator('html');
      await registerFresh(page, 'e2e10');
      await openRuntimes(page);

      const token = await createInDialog(page, LONG_NAME);
      await expect(html).toHaveClass(DARK_CLASS);
      await expectNoSidewaysScroll(page, 'the create dialog showing a token');
      await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();
      await expect(runtimeRow(page, LONG_NAME)).toHaveCount(1);
      await expectNoSidewaysScroll(page, '/runtimes with a 100-character name');

      await runtimeRow(page, LONG_NAME).getByRole('button', { name: 'Reconnect' }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await expect(html).toHaveClass(DARK_CLASS);
      await expectNoSidewaysScroll(page, 'the Reconnect dialog with a 100-character name');
      await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);

      daemon = await connectFakeDaemon(token);
      await waitOnline(page, LONG_NAME);
      await runtimeRow(page, LONG_NAME).getByRole('button', { name: 'Start grading' }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await expect(html).toHaveClass(DARK_CLASS);
      await expectNoSidewaysScroll(page, 'the grading dialog');

      // A running request with a bar and long counts still fits.
      await page.getByRole('dialog').getByRole('button', { name: 'Start', exact: true }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      const grade = await daemon.nextGrade();
      daemon.send({ type: 'started', requestId: grade.requestId });
      daemon.send({
        type: 'progress',
        requestId: grade.requestId,
        done: 123456789012,
        total: 999999999999,
      });
      const running = requestRows(page).first();
      await expect(running.getByRole('progressbar', { name: 'Grading progress' })).toBeVisible();
      await expect(
        running.getByText('123456789012 of 999999999999 Sessions', { exact: true }),
      ).toBeVisible();
      await expect(html).toHaveClass(DARK_CLASS);
      await expectNoSidewaysScroll(page, 'a running request with long progress counts');
    } finally {
      daemon?.close();
    }
  });
});

test('E2E-11: the page polls every 3 s and shows Runtime changes without a reload', async ({
  page,
}) => {
  const isRequests = (url: string): boolean => new URL(url).pathname === '/api/grading-requests';
  let daemon: FakeDaemon | undefined;
  try {
    // A fresh account has no Runtime and no request: the page still polls.
    await registerFresh(page, 'e2e11');
    let loads = 0;
    page.on('load', () => {
      loads += 1;
    });
    const first = page.waitForResponse((r) => isRequests(r.url()));
    await page.goto('/runtimes');
    await first;
    await page.waitForRequest((r) => isRequests(r.url()), { timeout: 5000 });

    // A Runtime created elsewhere (as another tab would) appears without a reload.
    const created = await page.request.post('/api/runtimes', { data: { name: 'e2e-elsewhere' } });
    expect(created.status()).toBe(201);
    const { token } = (await created.json()) as { token: string };
    const row = runtimeRow(page, 'e2e-elsewhere');
    await expect(row.getByText('offline', { exact: true })).toBeVisible({ timeout: POLL_WAIT });

    // The fake daemon connects: the row shows online without a reload.
    daemon = await connectFakeDaemon(token);
    await waitOnline(page, 'e2e-elsewhere');
    await expect(row.getByRole('button', { name: 'Start grading' })).toBeEnabled();

    // Start grading: the daemon gets the grade message.
    await row.getByRole('button', { name: 'Start grading' }).click();
    await page.getByRole('dialog').getByLabel('Model', { exact: true }).selectOption('sonnet');
    await page.getByRole('dialog').getByRole('button', { name: 'Start', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await daemon.nextGrade();

    // Closing the daemon fails the request and the Runtime goes offline, without a reload.
    daemon.close();
    await daemon.closed;
    const failed = requestRows(page).first();
    await expect(failed.getByText('failed', { exact: true })).toBeVisible({ timeout: POLL_WAIT });
    await expect(failed).toContainText('Runtime disconnected', { timeout: POLL_WAIT });
    await expect(row.getByText('offline', { exact: true })).toBeVisible({ timeout: POLL_WAIT });
    await expect(row.getByRole('button', { name: 'Start grading' })).toBeDisabled();
    expect(loads, 'no reload after the first load').toBe(1);
  } finally {
    daemon?.close();
  }
});

test('E2E-16: a done grading request shows its estimated cost', async ({ page }) => {
  await logIn(page, 'full@example.com');
  await openRuntimes(page);

  const done = requestRows(page).filter({
    hasText: '12 graded, 3 skipped, 1 failed, 15 uploaded',
  });
  await expect(done).toHaveCount(1);
  await expect(done).toBeVisible();
  await expect(done.locator('td').last()).toHaveText('$1.84', { useInnerText: true });
  for (const name of ['work-laptop', 'home-desktop']) {
    const row = runtimeRow(page, name);
    await expect(row.getByText('offline', { exact: true })).toBeVisible();
    await expect(row.getByRole('button', { name: 'Start grading' })).toBeDisabled();
  }
});

/** A made-up graded output: no real Session content. */
function madeUpOutput(sessionId: string): GradedSession {
  return {
    status: 'graded',
    sessionId,
    grader: { model: 'made-up-model', promptVersion: 'made-up-1' },
    usage: [],
    results: [
      {
        target: { kind: 'skill', name: 'made-up-skill' },
        reason: 'No made-up work came up in this made-up Session.',
        invocation: 'not_relevant',
        evidence: [],
      },
    ],
  };
}

test('E2E-19: a connected Runtime uploads with its token, and the upload shows on /results', async ({
  page,
}) => {
  let daemon: FakeDaemon | undefined;
  try {
    await registerFresh(page, 'e2e19');
    await openRuntimes(page);
    const token = await createInDialog(page, 'e2e-uploader');
    await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();
    daemon = await connectFakeDaemon(token);
    await waitOnline(page, 'e2e-uploader');
    await runtimeRow(page, 'e2e-uploader').getByRole('button', { name: 'Start grading' }).click();
    await page.getByRole('dialog').getByLabel('Model', { exact: true }).selectOption('sonnet');
    await page.getByRole('dialog').getByRole('button', { name: 'Start', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const grade = await daemon.nextGrade();
    daemon.send({ type: 'started', requestId: grade.requestId });

    const sessionId = randomUUID();
    const body = { outputs: [madeUpOutput(sessionId)] };

    // A malformed and an unknown well-formed token store nothing.
    const unknownToken = `ssr_${randomBytes(32).toString('base64url')}`;
    for (const authorization of ['Bearer not-a-token', `Bearer ${unknownToken}`]) {
      const refused = await page.request.post('/api/uploads', {
        headers: { authorization },
        data: body,
      });
      expect(refused.status(), authorization.slice(0, 12)).toBe(401);
    }
    const listedBefore = await page.request.get('/api/uploads');
    expect(await listedBefore.json()).toEqual({ uploads: [] });

    // With the Runtime's token: stored, then already stored.
    const headers = { authorization: `Bearer ${token}` };
    const stored = await page.request.post('/api/uploads', { headers, data: body });
    expect(stored.status()).toBe(200);
    expect((await stored.json()) as UploadResult).toEqual({
      stored: [sessionId],
      alreadyStored: [],
    });
    const repeated = await page.request.post('/api/uploads', { headers, data: body });
    expect(repeated.status()).toBe(200);
    expect((await repeated.json()) as UploadResult).toEqual({
      stored: [],
      alreadyStored: [sessionId],
    });

    // The daemon reports done: one uploaded, no cost.
    daemon.send({
      type: 'done',
      requestId: grade.requestId,
      counts: { graded: 1, skipped: 0, failed: 0 },
    });
    const done = requestRows(page).first();
    await expect(done.getByText('done', { exact: true })).toBeVisible();
    await expect(done).toContainText('1 graded, 0 skipped, 0 failed, 1 uploaded');
    await expect(done).not.toContainText('estimated cost');
    await expect(done).not.toContainText('$');
    await expect(done.locator('td').last()).toContainText('No cost');

    // The upload shows as a machine named after its Runtime on /results.
    await page.goto('/results');
    const machine = page.locator('section').filter({
      has: page.getByRole('heading', { level: 2, name: /^e2e-uploader/ }),
    });
    await expect(machine).toHaveCount(1);
    await expect(machine.getByRole('link', { name: 'made-up-skill', exact: true })).toBeVisible();
    const runtime = await listedRuntime(page, 'e2e-uploader');
    const uploads = (await (await page.request.get('/api/uploads')).json()) as {
      uploads: Upload[];
    };
    expect(uploads.uploads.map((u) => u.sessionId)).toEqual([sessionId]);
    expect(uploads.uploads[0]).toEqual({
      sessionId,
      runtimeId: runtime.id,
      runtimeName: 'e2e-uploader',
      runtimeRevoked: false,
      runtimeCreatedAt: runtime.createdAt,
      uploadedAt: expect.any(String),
      output: madeUpOutput(sessionId),
    });

    // Without a login the list is refused; a login cookie is not a Runtime token.
    const anonymous = await request.newContext({ baseURL: ORIGIN });
    expect((await anonymous.get('/api/uploads')).status()).toBe(401);
    await anonymous.dispose();
    expect((await page.request.post('/api/uploads', { data: { outputs: [] } })).status()).toBe(401);

    // Another user sees none of it.
    const other = await loggedInContext('empty@example.com');
    const theirs = await other.context.get('/api/uploads', { headers: other.headers });
    expect(await theirs.json()).toEqual({ uploads: [] });
    await other.context.dispose();
  } finally {
    daemon?.close();
  }
});
