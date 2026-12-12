import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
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

  await expect(page).toHaveURL(/\/$/);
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
