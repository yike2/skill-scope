import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

const PAGES: [string, string][] = [
  ['/docs', 'Getting started'],
  ['/docs/install', 'Install the CLI'],
  ['/docs/connect', 'Connect a machine'],
  ['/docs/grade', 'Grade'],
  ['/docs/web-ui', 'Web UI'],
  ['/docs/cli-reference', 'CLI reference'],
  ['/docs/labels', 'Labels'],
  ['/docs/privacy', 'Privacy and security'],
];

async function expectNoSidewaysScroll(page: Page, where: string): Promise<void> {
  const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  expect(fits, `${where}: page scroll width`).toBe(true);
}

test('E2E-28: the docs are public, reachable from the landing page, and the table of contents leads to every page', async ({
  page,
}) => {
  await page.goto('/');
  await page.locator('header').getByRole('link', { name: 'Docs', exact: true }).click();
  await expect(page).toHaveURL(/\/docs$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Getting started' })).toBeVisible();

  const toc = page.getByRole('navigation', { name: 'Docs' });
  await expect(toc.getByRole('link')).toHaveText(PAGES.map(([, title]) => title));
  for (const [path, title] of PAGES) {
    await toc.getByRole('link', { name: title, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
    await expect(toc.getByRole('link', { name: title, exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
  }

  const missing = await page.goto('/docs/no-such-page');
  expect(missing?.status()).toBe(404);
});

test.describe('at 390 px with a dark system colour scheme', () => {
  test.use({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' });

  test('E2E-29: every docs page fits 390 px without sideways scroll', async ({ page }) => {
    for (const [path, title] of PAGES) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
      await expectNoSidewaysScroll(page, path);
    }
  });
});
