import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';

interface TestAccount {
  email: string;
  password: string;
}

const ORIGIN = 'http://localhost:3000';
const EMAIL = 'no-consent@example.com';
const S2 = '00000000-0000-4000-8000-000000000002';
const S3 = '00000000-0000-4000-8000-000000000003';
const NOTE =
  'The text of these results was not uploaded. The detailed report is on the machine that graded them: give this prompt to your coding agent there.';
const PROMPT =
  'The detailed report of this Skill Scope grading is on this machine, in ~/.skill-scope/skill-scope.db. Run `skill-scope report` to print it and show it to me.';
const SKIPPED =
  'Skipped: the Session was too long to grade (612,480 characters, over the limit of 400,000).';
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

async function openHistory(page: Page): Promise<void> {
  await page.goto('/history');
  await expect(page.getByRole('heading', { level: 1, name: 'Upload history' })).toBeVisible();
}

function rowButton(page: Page, sessionId: string): Locator {
  return page.locator('table tbody tr').getByRole('button', { name: sessionId, exact: true });
}

async function openPanel(page: Page, sessionId: string): Promise<Locator> {
  await rowButton(page, sessionId).click();
  const panel = page.getByRole('dialog', { name: new RegExp(sessionId) });
  await expect(panel).toBeVisible();
  return panel;
}

async function closePanel(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

/** a comes before b in document order. */
async function isBefore(a: Locator, b: Locator): Promise<boolean> {
  const other = await b.elementHandle();
  if (other === null) throw new Error('no element to compare with');
  return a.evaluate(
    (el, next) => (el.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
    other,
  );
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

async function fitsWidth(locator: Locator): Promise<boolean> {
  return locator.evaluate((el) => el.scrollWidth <= el.clientWidth);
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

  // The Upload history: S2's panel starts with the note; S3 (skipped) has none.
  await openHistory(page);
  const panel = await openPanel(page, S2);
  const note = noteIn(panel);
  await expect(note).toHaveCount(1);
  await expect(note).toBeVisible();
  const graderModel = panel.getByText('Grader model', { exact: true });
  await expect(graderModel).toHaveCount(1);
  expect(await isBefore(note, graderModel), 'the note before Grader model').toBe(true);
  await expect(panel.getByRole('heading', { level: 4 })).toHaveCount(6);
  await expect(
    panel.getByRole('heading', { level: 4, name: '~/example/CLAUDE.md', exact: true }),
  ).toHaveCount(1);
  await expect(panel.locator('[data-slot="badge"]').getByText('unwarranted')).toHaveCount(1);
  await expect(panel.locator('[data-slot="badge"]').getByText('violated')).toHaveCount(1);
  await expect(panel.locator('pre')).toHaveCount(0);
  await closePanel(page);

  const skipped = await openPanel(page, S3);
  await expect(skipped.getByText(SKIPPED, { exact: true })).toBeVisible();
  await expect(noteIn(skipped)).toHaveCount(0);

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

    await openHistory(page);
    const panel = await openPanel(page, S2);
    await expect(previewIn(panel)).toHaveCount(1);
    expect(await fitsWidth(panel), 'S2 panel scroll width at 390 px').toBe(true);
    expect(await pageFits(page), 'History page scroll width at 390 px').toBe(true);
    const wideQuotes = await panel
      .locator('pre')
      .evaluateAll((pres) => pres.filter((pre) => pre.scrollWidth > pre.clientWidth).length);
    expect(wideQuotes, 'S2 panel quotes wider than their box').toBe(0);
    await expectOneCutLine(previewIn(panel), 'S2 panel');
  });
});
