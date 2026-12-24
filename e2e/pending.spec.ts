import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

/**
 * Public pending state and time limits (technical-debt increment 8). The mock API
 * never answers the first request for a `-9…` id or a `hang…` word, and is slow
 * after that (e2e/mock-api.mjs). The site stops waiting after 5 seconds.
 */
const DOCTOR = '01a1ed01-0000-7000-8000-00000000d001';
const CLINIC = '01a1ec01-0000-7000-8000-00000000c001';
const UNREACHABLE = 'The directory is not reachable right now.';

/** A value no other test or project uses, so "the first request" is this test's. */
const unique = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`.slice(-11);
const flakyId = () => `01a1ed01-0000-7000-8000-9${unique()}`;
const missingId = () => `01a1ed01-0000-7000-8000-8${unique()}`;

async function expectAccessible(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

/** Holds the page data of a navigation until released, as a slow API would. */
async function hold(page: Page, path: string) {
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route(
    (url) => url.pathname === path,
    async (route) => {
      await released;
      await route.continue();
    },
  );
  return () => release();
}

const SLOW_LINKS = [
  { from: '/search', link: 'Dr. Ana Reyes', to: `/doctors/${DOCTOR}`, heading: 'Dr. Ana Reyes' },
  { from: '/clinics', link: 'Santos Family Clinic', to: `/clinics/${CLINIC}`, heading: 'Santos Family Clinic' },
  { from: '/', link: 'Find a doctor', to: '/search', heading: 'Find a doctor' },
];

for (const { from, link, to, heading } of SLOW_LINKS) {
  test(`a slow API: the pressed link on ${from} shows that the next page is loading`, async ({ page }) => {
    await page.goto(from);
    await page.waitForLoadState('networkidle');
    const release = await hold(page, to);
    const pressed = page.getByRole('main').getByRole('link', { name: link });
    await pressed.click();
    await expect(pressed.locator('[data-pending]')).toBeVisible();
    await expect(pressed).toContainText('Loading');
    // Only the pressed link: the rest of the page stays as it was.
    await expect(page.locator('[data-pending]')).toHaveCount(1);
    await expectAccessible(page);
    release();
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    await expect(page.locator('[data-pending]')).toHaveCount(0);
  });
}

test('a slow API: the header link and the keyboard show the same pending state', async ({ page }) => {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  const release = await hold(page, '/clinics');
  const link = page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Clinics' });
  await link.focus();
  await page.keyboard.press('Enter');
  await expect(link.locator('[data-pending]')).toBeVisible();
  await expectAccessible(page);
  release();
  await expect(page.getByRole('heading', { level: 1, name: 'Clinics' })).toBeVisible();
});

test('a slow API: the city filter button is busy until the clinics arrive', async ({ page }) => {
  await page.goto('/clinics');
  await page.waitForLoadState('networkidle');
  const release = await hold(page, '/clinics');
  await page.getByLabel('City').fill('Makati');
  await page.getByRole('button', { name: 'Show clinics' }).click();
  const busy = page.getByRole('button', { name: 'Loading clinics…' });
  await expect(busy).toBeDisabled();
  await expectAccessible(page);
  release();
  await expect(page).toHaveURL(/\/clinics\?city=Makati$/);
  await expect(page.getByRole('button', { name: 'Show clinics' })).toBeEnabled();
});

const HUNG_PAGES = [
  { name: 'a doctor profile', path: () => `/doctors/${flakyId()}`, heading: 'Dr. Ana Reyes' },
  { name: 'the booking page', path: () => `/book/${flakyId()}`, heading: 'Book with Dr. Ana Reyes' },
  { name: 'a clinic', path: () => `/clinics/${flakyId()}`, heading: 'Santos Family Clinic' },
  { name: 'the clinic list', path: () => `/clinics?city=hang${unique()}`, heading: 'Clinics' },
];

for (const { name, path, heading } of HUNG_PAGES) {
  test(`a hung API: ${name} says it is not reachable, and trying again works`, async ({ page }) => {
    const response = await page.goto(path());
    expect(response?.status()).toBe(200);
    const alert = page.getByRole('main').getByRole('alert');
    await expect(alert).toContainText(UNREACHABLE);
    await expect(page.getByText('could not be found', { exact: false })).toHaveCount(0);
    await expectAccessible(page);
    await alert.getByRole('button', { name: 'Try again' }).click();
    await expect(alert.getByRole('button', { name: 'Trying again…' })).toBeDisabled();
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    await expect(page.getByText(UNREACHABLE)).toHaveCount(0);
  });
}

test('a hung API: search says it is not working, and trying again works', async ({ page }) => {
  await page.goto(`/search?q=hang${unique()}`);
  const alert = page.getByRole('main').getByRole('alert');
  await expect(alert).toContainText('Search is not working right now');
  await expectAccessible(page);
  await alert.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Searching…' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Dr. Ana Reyes' })).toBeVisible();
});

test('a missing doctor or clinic is still a 404 when its other reads hang', async ({ page }) => {
  for (const path of [`/doctors/${missingId()}`, `/book/${missingId()}`, `/clinics/${missingId()}`]) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBe(404);
    await expect(page.getByText(UNREACHABLE)).toHaveCount(0);
  }
});

test('an unknown or invalid clinic id is a 404', async ({ page }) => {
  expect((await page.goto('/clinics/not-a-uuid'))?.status()).toBe(404);
  expect((await page.goto('/clinics/01a1ec01-0000-7000-8000-000000000999'))?.status()).toBe(404);
});
