import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import type { GradedSession } from '@skill-scope/grader';
import type { Runtime } from '../src/api.ts';
import { MOCK_GRADE_OUTPUTS } from '../src/mock/grade-outputs.ts';

interface TestAccount {
  email: string;
  password: string;
}

const HTML_REASON = '<img src=x onerror=alert(1)><script>alert(1)</script>';
const ORIGIN = 'http://localhost:3000';

/** The section of the results tree whose h2 starts with this machine name. */
function machine(page: Page, name: string): Locator {
  return page.locator('section').filter({
    has: page.getByRole('heading', { level: 2, name: new RegExp(`^${escapeRegExp(name)}`) }),
  });
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function password(email: string): string {
  const accounts = JSON.parse(
    readFileSync(new URL('../src/mock/test-accounts.json', import.meta.url), 'utf8'),
  ) as TestAccount[];
  const found = accounts.find((a) => a.email === email);
  if (found === undefined) throw new Error(`test account ${email} missing`);
  return found.password;
}

/** The quote of the example-plugin:grilling problem in the mock Grader outputs. */
function grillingQuote(): string {
  for (const output of MOCK_GRADE_OUTPUTS) {
    if (output.status !== 'graded') continue;
    for (const result of output.results) {
      if (
        result.target.kind === 'skill' &&
        result.target.name === 'example-plugin:grilling' &&
        'quote' in result &&
        result.quote !== undefined
      ) {
        return result.quote;
      }
    }
  }
  throw new Error('no quote for example-plugin:grilling in the mock Grader outputs');
}

test('E2E-01: log in, open a Skill in the drawer, then its page, with HTML shown as text', async ({
  page,
}) => {
  const dialogs: string[] = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });

  await page.goto('/login');
  await page.getByLabel('Email').fill('full@example.com');
  await page.getByLabel('Password').fill(password('full@example.com'));
  await page.getByRole('button', { name: 'Log in' }).click();

  await expect(page).toHaveURL(/\/results$/);
  const link = machine(page, 'work-laptop').getByRole('link', {
    name: 'example-plugin:grilling',
    exact: true,
  });
  await expect(link).toBeVisible();
  // Read before the click: the open drawer hides the page from the accessibility tree.
  const href = await link.getAttribute('href');
  if (href === null) throw new Error('the name has no href');
  await link.click();

  // A plain click opens the drawer and stays on /results.
  const drawer = page.getByRole('dialog');
  await expect(
    drawer.getByRole('heading', { level: 1, name: 'example-plugin:grilling' }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/results$/);
  await expect(drawer.getByText(grillingQuote(), { exact: true })).toBeVisible();
  await expect(drawer.getByText(HTML_REASON)).toBeVisible();

  // The name is still a link to the detail page of that machine and day.
  await page.goto(href);
  await expect(page).toHaveURL(
    /\/skills\/example-plugin%3Agrilling\?runtime=[^&]+&day=\d{4}-\d{2}-\d{2}$/,
  );
  expect(new URL(page.url()).pathname).toBe('/skills/example-plugin%3Agrilling');
  await expect(
    page.getByRole('heading', { level: 1, name: /example-plugin:grilling/ }),
  ).toBeVisible();
  await expect(page.getByText(grillingQuote(), { exact: true })).toBeVisible();
  await expect(page.getByText(HTML_REASON)).toBeVisible();
  expect(dialogs).toEqual([]);
});

const DARK_CLASS = /(^|\s)dark(\s|$)/;

async function logIn(page: Page): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill('full@example.com');
  await page.getByLabel('Password').fill(password('full@example.com'));
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/results$/);
}

/** Neither the page nor any quote scrolls sideways. */
async function expectNoSidewaysScroll(page: Page, where: string): Promise<void> {
  const pageFits = await page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth,
  );
  expect(pageFits, `${where}: page scroll width`).toBe(true);
  const wideQuotes = await page
    .locator('pre')
    .evaluateAll((pres) => pres.filter((pre) => pre.scrollWidth > pre.clientWidth).length);
  expect(wideQuotes, `${where}: quotes wider than their box`).toBe(0);
}

async function boxOf(locator: Locator, what: string) {
  const box = await locator.boundingBox();
  expect(box, what).not.toBeNull();
  if (box === null) throw new Error(`no box for ${what}`);
  return box;
}

test.describe('at 390 px', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('E2E-02: every page fits 390 px, list rows stack, the sidebar opens from a trigger', async ({
    page,
  }) => {
    await logIn(page);

    // The list page.
    const nameLink = machine(page, 'work-laptop').getByRole('link', {
      name: 'example-plugin:grilling',
      exact: true,
    });
    await expect(nameLink).toBeVisible();
    await expectNoSidewaysScroll(page, '/results');
    // One table per day now: every container fits.
    const tableContainers = page.locator('[data-slot="table-container"]');
    expect(await tableContainers.count()).toBeGreaterThanOrEqual(2);
    const wideTables = await tableContainers.evaluateAll(
      (els) => els.filter((el) => el.scrollWidth > el.clientWidth).length,
    );
    expect(wideTables, '/results: table containers wider than their box').toBe(0);
    // The row inside the machine: a has locator is matched inside the row, which holds no section.
    const row = machine(page, 'work-laptop')
      .locator('tr')
      .filter({ has: page.getByRole('link', { name: 'example-plugin:grilling', exact: true }) });
    const name = await boxOf(nameLink, 'name link');
    const count = await boxOf(row.getByText('1 problem', { exact: true }), 'problem count');
    expect(name.y < count.y + count.height && count.y < name.y + name.height, 'one line').toBe(
      true,
    );
    const badge = await boxOf(row.locator('[data-slot="badge"]').first(), 'first badge');
    expect(badge.y).toBeGreaterThanOrEqual(name.y + name.height);
    await expect(page.getByRole('button', { name: 'Toggle Sidebar' })).toBeVisible();

    // The detail pages and the page of an object not in the Report.
    const details: [string, Locator][] = [
      [
        '/skills/example-plugin%3Agrilling',
        page.getByRole('heading', { level: 1, name: 'example-plugin:grilling' }),
      ],
      [
        '/rule-files?path=%2Fhome%2Fuser%2Fexample%2FCLAUDE.md',
        page.getByRole('heading', { level: 1, name: '/home/user/example/CLAUDE.md' }),
      ],
      ['/skills/unknown-skill', page.getByText('No Evaluation Result for this Skill.')],
    ];
    for (const [path, ready] of details) {
      await page.goto(path);
      await expect(ready).toBeVisible();
      await expectNoSidewaysScroll(page, path);
      await expect(page.getByRole('button', { name: 'Toggle Sidebar' })).toBeVisible();
    }

    // Log out from the sidebar sheet.
    await page.getByRole('button', { name: 'Toggle Sidebar' }).click();
    await page.getByRole('button', { name: 'Log out' }).click();
    await expect(page).toHaveURL(/\/login$/);

    for (const path of ['/login', '/register']) {
      await page.goto(path);
      await expect(page.getByLabel('Email')).toBeVisible();
      await expectNoSidewaysScroll(page, path);
    }
  });
});

test.describe('with a dark system colour scheme', () => {
  test.use({ colorScheme: 'dark' });

  test('E2E-03: pages follow the system until a choice is saved, and the choice is kept', async ({
    page,
  }) => {
    const html = page.locator('html');
    await page.goto('/login');
    await expect(html).toHaveClass(DARK_CLASS);

    await logIn(page);
    await page.getByRole('radio', { name: 'Light' }).click();
    await expect(html).not.toHaveClass(DARK_CLASS);

    await page.reload();
    await expect(page.getByRole('radio', { name: 'Light' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(html).not.toHaveClass(DARK_CLASS);

    await page.getByRole('button', { name: 'Log out' }).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByLabel('Email')).toBeVisible();
    await expect(html).not.toHaveClass(DARK_CLASS);

    await logIn(page);
    await page.getByRole('radio', { name: 'System' }).click();
    await expect(html).toHaveClass(DARK_CLASS);
  });
});

test.describe('the results tree', () => {
  test.use({ timezoneId: 'UTC' });

  test('E2E-22: machines and days, a revoked machine marked, per-day details in the drawer', async ({
    page,
  }) => {
    await logIn(page);
    const sections = page.locator('section');
    await expect(sections).toHaveCount(2);
    const work = machine(page, 'work-laptop');
    const old = machine(page, 'old-laptop');
    await expect(sections.nth(0)).toContainText('work-laptop');
    await expect(sections.nth(1)).toContainText('old-laptop');
    await expect(work.getByRole('heading', { level: 3, name: '2026-12-10' })).toBeVisible();
    await expect(old.getByRole('heading', { level: 3, name: '2026-12-03' })).toBeVisible();
    await expect(
      old.locator('[data-slot="badge"]').getByText('revoked', { exact: true }),
    ).toBeVisible();
    await expect(
      work.locator('[data-slot="badge"]').getByText('revoked', { exact: true }),
    ).toHaveCount(0);
    for (const section of [work, old]) {
      await expect(
        section.getByRole('link', { name: 'example-plugin:grilling', exact: true }),
      ).toBeVisible();
    }

    // Collapsing work-laptop hides its table; old-laptop's stays.
    await work.locator('summary').first().click();
    await expect(work.locator('table')).toBeHidden();
    await expect(old.locator('table')).toBeVisible();

    const link = old.getByRole('link', { name: 'example-plugin:grilling', exact: true });
    await expect(link).toHaveAttribute('href', /\?runtime=[^&]+&day=2026-12-03$/);
    await link.click();
    await expect(page).toHaveURL(/\/results$/);
    const panel = page.getByRole('dialog').locator('aside');
    await expect(panel.getByText('old-laptop')).toBeVisible();
    await expect(panel.getByText('2026-12-03', { exact: true })).toBeVisible();
  });

  test('E2E-26: /results indents each day and its table under the machine', async ({ page }) => {
    await logIn(page);
    const work = machine(page, 'work-laptop');
    const h2 = work.getByRole('heading', { level: 2 });
    const day = work.locator('details details').filter({
      has: page.getByRole('heading', { level: 3, name: '2026-12-10' }),
    });
    const h3 = day.getByRole('heading', { level: 3, name: '2026-12-10' });
    await expect(h3).toBeVisible();
    const machineBox = await h2.boundingBox();
    const dayBox = await h3.boundingBox();
    const summaryBox = await day.locator('summary').boundingBox();
    const tableBox = await day.locator('table').boundingBox();
    if (machineBox === null || dayBox === null || summaryBox === null || tableBox === null) {
      throw new Error('a heading, the day summary or the table has no box');
    }
    // Both headings follow their summary's disclosure marker, so the markers cancel out.
    expect(dayBox.x - machineBox.x).toBeGreaterThanOrEqual(16);
    expect(tableBox.x).toBeGreaterThanOrEqual(summaryBox.x);
  });

  test('E2E-23: a revoked machine stays in the results, marked revoked, and leaves /runtimes', async ({
    page,
  }) => {
    await page.goto('/register');
    await page.getByLabel('Email').fill(`e2e23-${randomUUID()}@example.com`);
    await page.getByLabel('Password').fill('valid-password');
    await page.getByRole('button', { name: 'Register' }).click();
    await expect(page).toHaveURL(/\/results$/);

    const created = await page.request.post('/api/runtimes', { data: { name: 'e2e-revoked' } });
    expect(created.status()).toBe(201);
    const { runtime, token } = (await created.json()) as { runtime: Runtime; token: string };
    const sessionId = randomUUID();
    const output: GradedSession = {
      status: 'graded',
      sessionId,
      grader: { model: 'sonnet', promptVersion: 'test00000001' },
      usage: [],
      estimatedCostUsd: 0.12,
      results: [
        {
          target: { kind: 'skill', name: 'made-up-skill' },
          reason: 'No made-up work came up in this made-up Session.',
          invocation: 'not_relevant',
          evidence: [],
        },
      ],
    };
    const stored = await page.request.post(`${ORIGIN}/api/uploads`, {
      headers: { authorization: `Bearer ${token}` },
      data: { outputs: [output] },
    });
    expect(stored.status()).toBe(200);
    expect((await page.request.delete(`/api/runtimes/${runtime.id}`)).status()).toBe(204);

    await page.goto('/results');
    const revoked = machine(page, 'e2e-revoked');
    await expect(revoked).toHaveCount(1);
    await expect(
      revoked.locator('[data-slot="badge"]').getByText('revoked', { exact: true }),
    ).toBeVisible();
    await expect(revoked.getByRole('link', { name: 'made-up-skill', exact: true })).toBeVisible();

    await page.goto('/runtimes');
    await expect(page.getByRole('heading', { level: 1, name: 'Runtimes' })).toBeVisible();
    await expect(page.getByText('e2e-revoked', { exact: true })).toHaveCount(0);
  });
});
