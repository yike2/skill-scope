import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

const HERO = 'See how your Skills, Subagents and Rule Files perform in real Sessions.';

function password(email: string): string {
  const accounts = JSON.parse(
    readFileSync(new URL('../src/mock/test-accounts.json', import.meta.url), 'utf8'),
  ) as { email: string; password: string }[];
  const found = accounts.find((a) => a.email === email);
  if (found === undefined) throw new Error(`test account ${email} missing`);
  return found.password;
}

async function logIn(page: Page): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill('full@example.com');
  await page.getByLabel('Password').fill(password('full@example.com'));
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/results$/);
}

test('E2E-26: logged in, the sidebar home link opens the landing page, which leads back to the app', async ({
  page,
}) => {
  await logIn(page);
  await page
    .locator('[data-slot="sidebar"]')
    .getByRole('link', { name: 'Skill Scope home' })
    .click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { level: 1, name: HERO })).toBeVisible();
  await page.locator('header').getByRole('link', { name: 'Open Evaluation Results' }).click();
  await expect(page).toHaveURL(/\/results$/);
});

test.describe('at 390 px', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('E2E-27: on the mobile layout the home link in the opened sidebar opens the landing page', async ({
    page,
  }) => {
    await logIn(page);
    await page.getByRole('button', { name: 'Toggle Sidebar' }).click();
    const sheet = page.getByRole('dialog');
    await sheet.getByRole('link', { name: 'Skill Scope home' }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('heading', { level: 1, name: HERO })).toBeVisible();
  });
});
