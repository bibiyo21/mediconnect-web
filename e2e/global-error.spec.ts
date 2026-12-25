import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

// The mock API answers this doctor with a shape the page cannot draw, so the server render fails.
const BROKEN = '/doctors/01a1ed01-0000-7000-8000-00000000dbad';

test('a page that fails shows our own error page, without the error’s text', async ({ page }) => {
  await page.goto(BROKEN);
  const heading = page.getByRole('heading', { level: 1, name: 'Something went wrong' });
  await expect(heading).toBeVisible();
  await expect(page).toHaveTitle('Something went wrong · MediConnect');
  await expect(page.locator('main')).not.toContainText(/TypeError|undefined|ZZTYPED|notified/);
  // The development overlay takes focus while it opens, so where focus lands on load is asserted in
  // tests/error-reporting.test.tsx. Here: from the heading, the keyboard reaches the way out.
  await expect(async () => {
    await heading.focus();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Try again' })).toBeFocused({ timeout: 500 });
  }).toPass();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

  // The development server's own overlay is not part of the page.
  const results = await new AxeBuilder({ page }).exclude('nextjs-portal').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
});
