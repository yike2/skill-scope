import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { MOCK_GRADE_OUTPUTS } from '../src/mock/grade-outputs.ts';

interface TestAccount {
  email: string;
  password: string;
}

const HTML_REASON = '<img src=x onerror=alert(1)><script>alert(1)</script>';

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

test('E2E-01: log in, open the list page, open a Skill page with HTML shown as text', async ({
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
  const link = page.getByRole('link', { name: 'example-plugin:grilling', exact: true });
  await expect(link).toBeVisible();
  await link.click();

  await expect(page).toHaveURL(/\/skills\/example-plugin%3Agrilling$/);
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
    const nameLink = page.getByRole('link', { name: 'example-plugin:grilling', exact: true });
    await expect(nameLink).toBeVisible();
    await expectNoSidewaysScroll(page, '/results');
    const tableContainer = page.locator('[data-slot="table-container"]');
    await expect(tableContainer).toHaveCount(1);
    const tableFits = await tableContainer.evaluate((el) => el.scrollWidth <= el.clientWidth);
    expect(tableFits, '/results: table container scroll width').toBe(true);
    const row = page.locator('tr').filter({ has: nameLink });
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
