import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';

interface TestAccount {
  email: string;
  password: string;
}

const ORIGIN = 'http://localhost:3000';
const EMAIL = 'no-consent@example.com';
const NOTE =
  'The text of these results was not uploaded. The detailed report is on the machine that graded them: give this prompt to your coding agent there.';
const PROMPT =
  'The detailed report of this Skill Scope grading is on this machine, in ~/.skill-scope/skill-scope.db. Run `skill-scope report` to print it and show it to me.';
const DARK_CLASS = /(^|\s)dark(\s|$)/;

function password(email: string): string {
  const accounts = JSON.parse(
    readFileSync(new URL('../src/mock/test-accounts.json', import.meta.url), 'utf8'),
  ) as TestAccount[];
  const found = accounts.find((a) => a.email === email);
  if (found === undefined) throw new Error(`test account ${email} missing`);
  return found.password;
}

async function logIn(page: Page): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByLabel('Password').fill(password(EMAIL));
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/results$/);
}

function noteIn(scope: Page | Locator): Locator {
  return scope.getByText(NOTE, { exact: true });
}

/** The prompt preview: the code element holding the prompt. */
function previewIn(scope: Page | Locator): Locator {
  return scope.locator('code').filter({ hasText: PROMPT });
}

function problemHeadings(page: Page): Locator {
  return page.getByRole('heading', { name: /^Problem \d+$/ });
}

async function openSkill(page: Page): Promise<void> {
  await page.goto('/skills/example-plugin%3Agrilling');
  await expect(
    page.getByRole('heading', { level: 1, name: 'example-plugin:grilling' }),
  ).toBeVisible();
}

/** The preview's height is one line and its content is wider than its box. */
async function expectOneCutLine(preview: Locator, where: string): Promise<void> {
  const { oneLine, cut } = await preview.evaluate((el) => {
    const style = getComputedStyle(el);
    const parsed = parseFloat(style.lineHeight);
    const line = Number.isNaN(parsed) ? parseFloat(style.fontSize) * 1.5 : parsed;
    const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    return {
      oneLine: el.clientHeight - padding <= line + 1,
      cut: el.scrollWidth > el.clientWidth,
    };
  });
  expect(oneLine, `${where}: prompt preview on one line`).toBe(true);
  expect(cut, `${where}: prompt preview cut`).toBe(true);
}

async function pageFits(page: Page): Promise<boolean> {
  return page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
}

test('E2E-17: results uploaded without consent show the note and a copyable prompt', async ({
  page,
  context,
}) => {
  let dialogs = 0;
  page.on('dialog', (shown) => {
    dialogs += 1;
    void shown.dismiss();
  });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ORIGIN });
  await logIn(page);

  // A Skill whose problem occurrences all lack text: only the note.
  await openSkill(page);
  await expect(noteIn(page)).toHaveCount(1);
  await expect(noteIn(page)).toBeVisible();
  await expect(previewIn(page)).toHaveCount(1);
  await expect(previewIn(page)).toHaveText(PROMPT);
  await expect(problemHeadings(page)).toHaveCount(0);
  await expect(page.locator('pre')).toHaveCount(0);
  await expect(page.locator('aside').getByText('1 problem', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Copy prompt' }).click();
  await expect(page.getByText('Copied.', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(PROMPT);

  // A Skill with no problem: no note.
  await page.goto('/skills/archify');
  await expect(page.getByRole('heading', { level: 1, name: 'archify' })).toBeVisible();
  await expect(page.getByText('No problems.', { exact: true })).toBeVisible();
  await expect(noteIn(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Copy prompt' })).toHaveCount(0);

  // The Rule File, by its path with ~: the note and no card.
  await page.goto('/rule-files?path=~%2Fexample%2FCLAUDE.md');
  await expect(page.getByRole('heading', { level: 1, name: '~/example/CLAUDE.md' })).toBeVisible();
  await expect(noteIn(page)).toHaveCount(1);
  await expect(problemHeadings(page)).toHaveCount(0);

  expect(dialogs, 'no browser dialog fired').toBe(0);
});

test.describe('at 390 px with a dark system colour scheme', () => {
  test.use({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' });

  test('E2E-18: the note fits 390 px and the prompt preview stays on one line', async ({
    page,
  }) => {
    await logIn(page);

    await openSkill(page);
    await expect(page.locator('html')).toHaveClass(DARK_CLASS);
    await expect(previewIn(page)).toHaveCount(1);
    expect(await pageFits(page), 'Skill page scroll width at 390 px').toBe(true);
    await expectOneCutLine(previewIn(page), 'Skill page');
  });
});
