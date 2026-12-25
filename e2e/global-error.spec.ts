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

test('“Try again” asks the server again, on a page loaded afresh', async ({ page }, info) => {
  // Fails once, then answers. An id of its own for each project and attempt: the mock remembers who has asked.
  const attempt = `${info.project.name.length}${info.repeatEachIndex}${info.retry}${Date.now() % 1_000_000}`.padStart(11, '0').slice(-11);
  await page.goto(`/doctors/01a1ed01-0000-7000-8000-7${attempt}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Something went wrong' })).toBeVisible();
  // Gone after a reload: nothing the failed page held in memory may stay.
  await page.evaluate(() => Object.assign(window, { sameDocument: true }));

  // The development server's error overlay lies over the page and would take a pointer click.
  await page.getByRole('button', { name: 'Try again' }).dispatchEvent('click');

  await expect(page.getByRole('heading', { level: 1, name: 'Dr. Ana Reyes' })).toBeVisible();
  expect(await page.evaluate(() => 'sameDocument' in window)).toBe(false);
});
