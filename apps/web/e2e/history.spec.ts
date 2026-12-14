import { readFileSync } from 'node:fs';
import { expect, request, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';

interface TestAccount {
  email: string;
  password: string;
}

const ORIGIN = 'http://localhost:3000';
const S1 = '00000000-0000-4000-8000-000000000001';
const S2 = '00000000-0000-4000-8000-000000000002';
const S3 = '00000000-0000-4000-8000-000000000003';
const HTML = '<img src=x onerror=alert(1)><script>alert(1)</script>';
const NOTE =
  'Each row holds everything uploaded for one Session: its Grader output, shown in full when you open it. Raw Sessions and code are never uploaded.';
const EMPTY_NOTE =
  'No uploads yet. Uploads appear after the first grading run started from the web page.';
const SKIPPED =
  'Skipped: the Session was too long to grade (612,480 characters, over the limit of 400,000).';
const DARK_CLASS = /(^|\s)dark(\s|$)/;
const SHIPPED_MAX_WIDTH = 384; // sm:max-w-sm
const WIDENED_MAX_WIDTH = 576; // sm:max-w-xl

function password(email: string): string {
  const accounts = JSON.parse(
    readFileSync(new URL('../src/mock/test-accounts.json', import.meta.url), 'utf8'),
  ) as TestAccount[];
  const found = accounts.find((a) => a.email === email);
  if (found === undefined) throw new Error(`test account ${email} missing`);
  return found.password;
}

async function logIn(page: Page, email: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password(email));
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/results$/);
}

async function openHistory(page: Page): Promise<void> {
  await page.goto('/history');
  await expect(page.getByRole('heading', { level: 1, name: 'Upload history' })).toBeVisible();
}

/** The body rows of the Upload history table. */
function bodyRows(page: Page): Locator {
  return page.locator('table tbody tr');
}

/** The body row whose button is named by this Session id. */
function rowOf(page: Page, sessionId: string): Locator {
  return bodyRows(page).filter({
    has: page.getByRole('button', { name: sessionId, exact: true }),
  });
}

function rowButton(page: Page, sessionId: string): Locator {
  return rowOf(page, sessionId).getByRole('button', { name: sessionId, exact: true });
}

/** Opens the panel of this Session and answers its dialog. */
async function openPanel(page: Page, sessionId: string): Promise<Locator> {
  await rowButton(page, sessionId).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  return dialog;
}

async function closePanel(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

async function fitsWidth(locator: Locator): Promise<boolean> {
  return locator.evaluate((el) => el.scrollWidth <= el.clientWidth);
}

/** The dialog's left edge and width once its slide-in has ended. */
async function settledBox(dialog: Locator): Promise<{ x: number; width: number }> {
  let last = '';
  await expect
    .poll(async () => {
      const box = await dialog.boundingBox();
      const now = box === null ? '' : `${box.x}/${box.width}`;
      const stable = now !== '' && now === last;
      last = now;
      return stable;
    })
    .toBe(true);
  const box = await dialog.boundingBox();
  if (box === null) throw new Error('the dialog has no box');
  return { x: box.x, width: box.width };
}

test('E2E-12: the Upload history and its details panel', async ({ page }) => {
  let dialogs = 0;
  page.on('dialog', (shown) => {
    dialogs += 1;
    void shown.dismiss();
  });
  await logIn(page, 'full@example.com');

  // Open History from the sidebar.
  const link = page.getByRole('link', { name: 'History' });
  await link.click();
  await expect(page).toHaveURL(`${ORIGIN}/history`);
  await expect(link).toHaveAttribute('aria-current', 'page');
  await expect(page.getByText(NOTE, { exact: true })).toBeVisible();

  // Three rows, newest first.
  const rows = bodyRows(page);
  await expect(rows).toHaveCount(3);
  const expected: [string, string, string][] = [
    [S3, 'skipped', 'work-laptop'],
    [S2, 'graded', 'work-laptop'],
    [S1, 'graded', 'Revoked Runtime'],
  ];
  for (const [index, [sessionId, status, runtime]] of expected.entries()) {
    const row = rows.nth(index);
    await expect(row.getByRole('button', { name: sessionId, exact: true })).toHaveCount(1);
    await expect(row.getByText(status, { exact: true })).toHaveCount(1);
    await expect(row.getByText(runtime, { exact: true })).toHaveCount(1);
  }

  // S2's panel: HTML as text, both Grader failures, a cannot judge badge.
  await rowButton(page, S2).click();
  const panel = page.getByRole('dialog', { name: new RegExp(S2) });
  await expect(panel).toBeVisible();
  await expect(panel.getByText(HTML, { exact: true })).toBeVisible();
  await expect(panel.locator('img')).toHaveCount(0);
  expect(dialogs, 'no browser dialog fired').toBe(0);
  await expect(panel.getByText('Grader failure', { exact: true })).toHaveCount(2);
  await expect(panel.getByText('model call failed', { exact: true })).toHaveCount(2);
  await expect(panel.getByText('cannot judge', { exact: true }).first()).toBeVisible();
  await closePanel(page);

  // S3's panel from the keyboard.
  await rowButton(page, S3).focus();
  await page.keyboard.press('Enter');
  const skipped = page.getByRole('dialog', { name: new RegExp(S3) });
  await expect(skipped).toBeVisible();
  await expect(skipped.getByText(SKIPPED, { exact: true })).toBeVisible();
  expect(dialogs, 'no browser dialog fired').toBe(0);
});

test('E2E-13: an account with no uploads, a request without a login, and no upload without a Runtime token', async ({
  page,
}) => {
  await logIn(page, 'empty@example.com');
  await openHistory(page);
  await expect(page.getByText(EMPTY_NOTE, { exact: true })).toBeVisible();
  await expect(page.locator('table')).toHaveCount(0);

  const listed = await page.request.get('/api/uploads');
  expect(listed.status()).toBe(200);
  expect(await listed.json()).toEqual({ uploads: [] });

  const anonymous = await request.newContext({ baseURL: ORIGIN });
  expect((await anonymous.get('/api/uploads')).status()).toBe(401);
  await anonymous.dispose();

  // The route exists for the daemon; a login cookie is not a Runtime token.
  expect((await page.request.post('/api/uploads', { data: { outputs: [] } })).status()).toBe(401);
});

test.describe('with a dark system colour scheme', () => {
  test.use({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' });

  test('E2E-14: rows stack at 390 px and the panel is full width there, wider at 1280 px', async ({
    page,
  }) => {
    await logIn(page, 'full@example.com');
    await openHistory(page);

    // 390 px, panel closed.
    await expect(page.locator('html')).toHaveClass(DARK_CLASS);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
      'page scroll width at 390 px',
    ).toBe(true);
    const container = page.locator('[data-slot="table-container"]');
    await expect(container).toHaveCount(1);
    expect(await fitsWidth(container), 'table container scroll width at 390 px').toBe(true);
    const s2 = rowOf(page, S2);
    const buttonBox = await rowButton(page, S2).boundingBox();
    const badgeBox = await s2.getByText('graded', { exact: true }).boundingBox();
    if (buttonBox === null || badgeBox === null) throw new Error('S2 row not laid out');
    expect(Math.abs(buttonBox.y - badgeBox.y), 'Session id and status on one line').toBeLessThan(4);
    await expect(s2.getByText('Runtime', { exact: true })).toBeVisible();
    await expect(s2.getByText('Uploaded', { exact: true })).toBeVisible();

    // 390 px, S2's panel open: full width, at the right edge, no sideways scroll.
    const narrow = await openPanel(page, S2);
    const narrowBox = await settledBox(narrow);
    expect(await fitsWidth(narrow), 'panel scroll width at 390 px').toBe(true);
    expect(Math.round(narrowBox.width)).toBe(390);
    expect(Math.round(narrowBox.x + narrowBox.width)).toBe(390);
    await closePanel(page);

    // 1280 px, panel closed: the column headers name the cells, so the row labels are hidden.
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(s2.getByText('Runtime', { exact: true })).toBeHidden();
    await expect(s2.getByText('Uploaded', { exact: true })).toBeHidden();

    // 1280 px, S2's panel open: wider than the shipped width, at most the widened one.
    const wide = await openPanel(page, S2);
    const wideBox = await settledBox(wide);
    expect(wideBox.width).toBeGreaterThan(SHIPPED_MAX_WIDTH);
    expect(wideBox.width).toBeLessThanOrEqual(WIDENED_MAX_WIDTH);
    expect(Math.round(wideBox.x + wideBox.width)).toBe(1280);
  });
});

test('E2E-15: the estimated cost of each Session and their total', async ({ page }) => {
  await logIn(page, 'full@example.com');
  await openHistory(page);

  await expect(page.getByText('Estimated cost of these Sessions: $0.78.')).toBeVisible();
  await expect(rowOf(page, S2).getByText('$0.47', { exact: true })).toBeVisible();
  await expect(rowOf(page, S3).getByText('$0.00', { exact: true })).toBeVisible();

  const panel = await openPanel(page, S2);
  await expect(panel.getByText('Estimated cost', { exact: true })).toBeVisible();
  await expect(panel.getByText('$0.47', { exact: true })).toBeVisible();
});
