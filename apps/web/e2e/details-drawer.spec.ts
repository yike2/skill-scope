import { readFileSync } from 'node:fs';
import { LABEL_DESCRIPTIONS } from '@skill-scope/report';
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';

// The details drawer on /results (#137) and the label badge tooltips (#145).

interface TestAccount {
  email: string;
  password: string;
}

const EMAIL = 'full@example.com';
const NAME = 'example-plugin:grilling';

test.use({ timezoneId: 'UTC' });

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

/** The section of the results tree whose h2 starts with this machine name. */
function machine(page: Page, name: string): Locator {
  return page.locator('section').filter({
    has: page.getByRole('heading', { level: 2, name: new RegExp(`^${name}`) }),
  });
}

test.describe('on a wide screen', () => {
  test.use({ viewport: { width: 1280, height: 600 } });

  test('E2E-31: the drawer opens on a plain click, closes three ways, and keeps the tree as it was', async ({
    page,
    context,
  }) => {
    await logIn(page);
    const work = machine(page, 'work-laptop');
    const old = machine(page, 'old-laptop');
    const link = work.getByRole('link', { name: NAME, exact: true });
    await expect(link).toBeVisible();

    // Collapse old-laptop's day and scroll a little.
    await old.locator('details details > summary').first().click();
    await expect(old.locator('table')).toBeHidden();
    await link.scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollBy(0, 40));
    const scrollY = await page.evaluate(() => window.scrollY);
    expect(scrollY).toBeGreaterThan(0);

    const ways = ['Escape', 'Close', 'outside'] as const;
    for (const way of ways) {
      await link.click();
      const drawer = page.getByRole('dialog');
      await expect(drawer.getByRole('heading', { level: 2, name: NAME })).toBeVisible();
      await expect(page).toHaveURL(/\/results$/);
      // On the right, and its body stacked: the panel above the first problem.
      const box = await drawer.boundingBox();
      expect(box === null ? 0 : box.x + box.width).toBeCloseTo(1280, 0);
      const aside = await drawer.locator('aside').boundingBox();
      const problem = await drawer.getByRole('heading', { name: 'Problem 1' }).boundingBox();
      if (aside === null || problem === null) throw new Error('no panel or problem box');
      expect(aside.y + aside.height).toBeLessThanOrEqual(problem.y);

      if (way === 'Escape') await page.keyboard.press('Escape');
      else if (way === 'Close') await drawer.getByRole('button', { name: 'Close' }).click();
      else await page.mouse.click(20, 300);
      await expect(drawer).toHaveCount(0);
      await expect(link).toBeFocused();
      expect(await page.evaluate(() => window.scrollY)).toBe(scrollY);
      await expect(old.locator('table')).toBeHidden();
    }

    // A Ctrl/Cmd-click still opens the detail page in a new tab, and no drawer here.
    const opened = context.waitForEvent('page');
    await link.click({ modifiers: ['ControlOrMeta'] });
    const tab = await opened;
    await tab.waitForLoadState();
    expect(tab.url()).toMatch(/\/skills\/example-plugin%3Agrilling\?runtime=[^&]+&day=2026-12-10$/);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await tab.close();
  });
});

test.describe('at 390 px', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  for (const scheme of ['dark', 'light'] as const) {
    test(`E2E-32: the drawer takes the full width and nothing scrolls sideways (${scheme})`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await logIn(page);
      await machine(page, 'work-laptop').getByRole('link', { name: NAME, exact: true }).click();
      const drawer = page.getByRole('dialog');
      await expect(drawer.getByRole('heading', { level: 2, name: NAME })).toBeVisible();
      const box = await drawer.boundingBox();
      expect(box?.x).toBe(0);
      expect(box?.width).toBe(390);
      const wide = await drawer.evaluate((el) => {
        const pres = Array.from(el.querySelectorAll('pre'));
        return (
          el.scrollWidth > el.clientWidth || pres.some((pre) => pre.scrollWidth > pre.clientWidth)
        );
      });
      expect(wide).toBe(false);
    });
  }
});

// Label badge tooltips on /results (#145): above the stretched row link, and opened by a tap.
test.describe('label badge tooltips', () => {
  test.use({ viewport: { width: 1280, height: 600 } });

  test('E2E-33: hovering a row badge shows its description and a click on it opens no drawer', async ({
    page,
  }) => {
    await logIn(page);
    const row = machine(page, 'work-laptop')
      .getByRole('row')
      .filter({ has: page.getByRole('link', { name: NAME, exact: true }) })
      .first();
    const badge = row.getByRole('button', { name: /^unwarranted/ });
    await badge.hover();
    await expect(page.getByRole('tooltip')).toHaveText(LABEL_DESCRIPTIONS.invocation.unwarranted);
    await badge.click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page).toHaveURL(/\/results$/);
  });
});

test.describe('label badge tooltips on a touch screen', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('E2E-34: a tap on a row badge shows its description', async ({ page }) => {
    await logIn(page);
    const row = machine(page, 'work-laptop')
      .getByRole('row')
      .filter({ has: page.getByRole('link', { name: NAME, exact: true }) })
      .first();
    await row.getByRole('button', { name: /^unwarranted/ }).tap();
    await expect(page.getByRole('tooltip')).toHaveText(LABEL_DESCRIPTIONS.invocation.unwarranted);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
});
