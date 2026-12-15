import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import type { GradingRequest, Runtime } from '../src/api.ts';
import { connectFakeDaemon } from './fake-daemon.ts';
import type { FakeDaemon } from './fake-daemon.ts';

const NEW_PASSWORD = 'valid-password';
const RUNTIME_NAME = 'e2e-cost-laptop';
const DEFAULT_LIMITS = { days: 7, skipChangedWithinMinutes: 30, limit: 20 };

/** Registers a fresh account, which has no Runtimes, grading requests or uploads. */
async function registerFresh(page: Page, tag: string): Promise<void> {
  await page.goto('/register');
  await page.getByLabel('Email').fill(`${tag}-${randomUUID()}@example.com`);
  await page.getByLabel('Password').fill(NEW_PASSWORD);
  await page.getByRole('button', { name: 'Register' }).click();
  await expect(page).toHaveURL(/\/results$/);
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

/** Creates a Runtime through the dialog, closes it, and answers the token it showed. */
async function createRuntime(page: Page, name: string): Promise<string> {
  await page.getByRole('button', { name: 'Create Runtime' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByRole('button', { name: 'Create' }).click();
  const code = dialog.locator('code').filter({ hasText: /^ssr_/ });
  await expect(code).toHaveCount(1);
  const token = (await code.textContent()) ?? '';
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  return token;
}

/** Waits until GET /api/runtimes lists the Runtime online, then reloads the page. */
async function waitOnline(page: Page, name: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const listed = await page.request.get('/api/runtimes');
        const { runtimes } = (await listed.json()) as { runtimes: Runtime[] };
        return runtimes.find((r) => r.name === name)?.online;
      },
      { timeout: 10_000 },
    )
    .toBe(true);
  await page.reload();
}

test('E2E-20: a done grading request from the daemon shows its estimated cost', async ({
  page,
}) => {
  let daemon: FakeDaemon | undefined;
  try {
    await registerFresh(page, 'e2e20');
    await page.goto('/runtimes');
    await expect(page.getByRole('heading', { level: 1, name: 'Runtimes' })).toBeVisible();

    const token = await createRuntime(page, RUNTIME_NAME);
    daemon = await connectFakeDaemon(token);
    await waitOnline(page, RUNTIME_NAME);
    const row = runtimeRow(page, RUNTIME_NAME);
    await expect(row.getByText('online', { exact: true })).toBeVisible();

    // Start grading with sonnet and the default limits.
    await row.getByRole('button', { name: 'Start grading' }).click();
    const grading = page.getByRole('dialog');
    await grading.getByLabel('Model', { exact: true }).selectOption('sonnet');
    await grading.getByRole('button', { name: 'Start', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const grade = await daemon.nextGrade();
    expect(grade).toEqual({
      type: 'grade',
      requestId: expect.any(String),
      options: { model: 'sonnet', ...DEFAULT_LIMITS },
    });

    // The daemon reports started, then done with the run's estimated cost.
    const newest = requestRows(page).first();
    daemon.send({ type: 'started', requestId: grade.requestId });
    await expect(newest.getByText('running', { exact: true })).toBeVisible();
    daemon.send({
      type: 'done',
      requestId: grade.requestId,
      counts: { graded: 2, skipped: 1, failed: 0, estimatedCostUsd: 0.31 },
    });
    await expect(newest.getByText('done', { exact: true })).toBeVisible();
    await expect(newest).toContainText('2 graded, 1 skipped, 0 failed, 0 uploaded');
    await expect(newest.locator('td').last()).toHaveText('$0.31', { useInnerText: true });

    // GET /api/grading-requests answers the cost on that request.
    const listed = await page.request.get('/api/grading-requests');
    expect(listed.status()).toBe(200);
    const { requests } = (await listed.json()) as { requests: GradingRequest[] };
    const done = requests.find((r) => r.id === grade.requestId);
    expect(done?.status).toBe('done');
    expect(done?.counts?.estimatedCostUsd).toBe(0.31);

    // The server kept the daemon's connection open.
    expect(await Promise.race([daemon.closed, Promise.resolve('open')])).toBe('open');
  } finally {
    daemon?.close();
  }
});
