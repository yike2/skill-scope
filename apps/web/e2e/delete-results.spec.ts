import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, request, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import type { EvaluationResult, GradedSession } from '@skill-scope/grader';
import type { Upload } from '../src/api.ts';

// Deleting results from the server: a Skill in a day, a day, and the dialogs at 390 px (#126).

interface TestAccount {
  email: string;
  password: string;
}

const ORIGIN = 'http://localhost:3000';
const DARK_CLASS = /(^|\s)dark(\s|$)/;

test.use({ timezoneId: 'UTC' });

function password(email: string): string {
  const accounts = JSON.parse(
    readFileSync(new URL('../src/mock/test-accounts.json', import.meta.url), 'utf8'),
  ) as TestAccount[];
  const found = accounts.find((a) => a.email === email);
  if (found === undefined) throw new Error(`test account ${email} missing`);
  return found.password;
}

function skill(name: string): EvaluationResult {
  return {
    target: { kind: 'skill', name },
    reason: 'No made-up work came up in this made-up Session.',
    invocation: 'not_relevant',
    evidence: [],
  };
}

function graded(sessionId: string, cost: number, results: EvaluationResult[]): GradedSession {
  return {
    status: 'graded',
    sessionId,
    grader: { model: 'sonnet', promptVersion: 'test00000001' },
    usage: [],
    estimatedCostUsd: cost,
    results,
  };
}

/** Registers a fresh account, uploads two outputs from one new Runtime and opens /results. */
async function freshWithUploads(page: Page, tag: string): Promise<void> {
  await page.goto('/register');
  await page.getByLabel('Email').fill(`${tag}-${randomUUID()}@example.com`);
  await page.getByLabel('Password').fill('valid-password');
  await page.getByRole('button', { name: 'Register' }).click();
  await expect(page).toHaveURL(/\/results$/);
  const created = await page.request.post('/api/runtimes', { data: { name: 'e2e-deleter' } });
  expect(created.status()).toBe(201);
  const { token } = (await created.json()) as { token: string };
  const stored = await page.request.post(`${ORIGIN}/api/uploads`, {
    headers: { authorization: `Bearer ${token}` },
    data: {
      outputs: [
        graded(randomUUID(), 0.1, [skill('made-up-keep'), skill('made-up-drop')]),
        graded(randomUUID(), 0.2, [skill('made-up-drop')]),
      ],
    },
  });
  expect(stored.status()).toBe(200);
  await page.goto('/results');
}

function machine(page: Page, name: string): Locator {
  return page.locator('section').filter({
    has: page.getByRole('heading', { level: 2, name: new RegExp(`^${name}`) }),
  });
}

async function fullUploads(): Promise<Upload[]> {
  const context = await request.newContext({ baseURL: ORIGIN });
  const login = await context.post('/api/auth/login', {
    data: { email: 'full@example.com', password: password('full@example.com') },
  });
  expect(login.status()).toBe(200);
  const listed = await context.get('/api/uploads');
  const { uploads } = (await listed.json()) as { uploads: Upload[] };
  await context.dispose();
  return uploads;
}

/** The one upload day the page shows, so the test does not depend on the clock around midnight. */
async function dayShown(page: Page): Promise<string> {
  const days = page.getByRole('heading', { level: 3 });
  await expect(days).toHaveCount(1);
  const day = ((await days.textContent()) ?? '').trim();
  expect(day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  return day;
}

async function pageFits(page: Page): Promise<boolean> {
  return page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
}

test('E2E-24: delete one Skill in a day, then the day; other users keep their results', async ({
  page,
}) => {
  const theirsBefore = await fullUploads();
  await freshWithUploads(page, 'e2e24');
  const mine = machine(page, 'e2e-deleter');
  await expect(mine.getByRole('link', { name: 'made-up-drop', exact: true })).toBeVisible();

  const today = await dayShown(page);
  await mine
    .getByRole('button', { name: `Delete results of Skill made-up-drop on ${today}` })
    .click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('cannot be undone');
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(mine.getByRole('link', { name: 'made-up-drop', exact: true })).toHaveCount(0);
  await expect(mine.getByRole('link', { name: 'made-up-keep', exact: true })).toBeVisible();
  await expect(mine.getByRole('heading', { level: 3, name: today })).toBeVisible();
  // The outputs stay, so their costs stay.
  await expect(mine.getByText('Estimated cost $0.30', { exact: true }).first()).toBeVisible();

  await mine.getByRole('button', { name: `Delete results of e2e-deleter on ${today}` }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(page.locator('section')).toHaveCount(0);
  const listed = (await (await page.request.get('/api/uploads')).json()) as { uploads: Upload[] };
  expect(listed.uploads).toEqual([]);

  expect(await fullUploads()).toEqual(theirsBefore);
});

test.describe('at 390 px with a dark system colour scheme', () => {
  test.use({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' });

  test('E2E-25: the tree and every delete dialog fit 390 px', async ({ page }) => {
    await freshWithUploads(page, 'e2e25');
    await expect(page.locator('html')).toHaveClass(DARK_CLASS);
    await expect(machine(page, 'e2e-deleter')).toHaveCount(1);
    expect(await pageFits(page), '/results at 390 px').toBe(true);

    const today = await dayShown(page);
    for (const name of [
      'Delete all results of e2e-deleter',
      `Delete results of e2e-deleter on ${today}`,
      `Delete results of Skill made-up-drop on ${today}`,
    ]) {
      await page.getByRole('button', { name, exact: true }).click();
      const dialog = page.getByRole('alertdialog');
      await expect(dialog).toBeVisible();
      expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth), name).toBe(true);
      expect(await pageFits(page), `${name} at 390 px`).toBe(true);
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(dialog).toHaveCount(0);
    }
  });
});
