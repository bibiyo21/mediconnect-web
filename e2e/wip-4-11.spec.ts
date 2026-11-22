import { mkdirSync } from 'node:fs';
import { expect, test } from '@playwright/test';

// WIP screenshots for increment 4.11 (open-time filters and the profile summary).
// Runs only with WIP_SHOTS=1; desktop and mobile. Uses the mock API, so no real data.
test('screenshots 4.11', async ({ page }, info) => {
  test.skip(!process.env.WIP_SHOTS, 'set WIP_SHOTS=1 to capture');
  test.skip(info.project.name === 'tablet', 'desktop + mobile only');
  const dir = `${info.config.rootDir}/../../docs/wip-screenshots/phase-4/4.11`;
  mkdirSync(dir, { recursive: true });

  await page.goto('/search?time=morning&sort=next_available');
  await expect(page.getByRole('status')).toBeVisible();
  await page.screenshot({ path: `${dir}/web-search-open-time-filters-${info.project.name}.png`, fullPage: true });

  await page.goto('/doctors/01a1ed01-0000-7000-8000-00000000d001');
  await expect(page.getByRole('heading', { name: 'Next open time' })).toBeVisible();
  await page.screenshot({ path: `${dir}/web-profile-next-open-${info.project.name}.png`, fullPage: true });
});
