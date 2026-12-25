import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const DOCTOR = '01a1ed01-0000-7000-8000-00000000d001';
const CLINIC = '01a1ec01-0000-7000-8000-00000000c001';
const pages = ['/', '/privacy', '/terms', '/search', `/doctors/${DOCTOR}`, '/clinics', `/clinics/${CLINIC}`];

for (const path of pages) {
  test.describe(path, () => {
    test('renders one h1, a skip link and no horizontal scroll', async ({ page }) => {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
      await expect(page.getByRole('link', { name: 'Skip to content' })).toBeAttached();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    });

    test('has no detectable WCAG 2.2 AA violations', async ({ page }) => {
      await page.goto(path);
      const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
      expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    });

    test('screenshot', async ({ page }, info) => {
      test.skip(!process.env.SHOTS, 'set SHOTS=1 (pnpm e2e:shots) to capture');
      await page.goto(path);
      await page.screenshot({ path: `test-results/shots/${info.project.name}${path === '/' ? '-home' : path.replace(/\/[0-9a-f-]{36}$/, '-detail').replace('/', '-')}.png`, fullPage: true });
    });
  });
}

test('keyboard focus is visible on the first tab stop', async ({ page }) => {
  await page.goto('/');
  await page.keyboard.press('Tab');
  const outline = await page.evaluate(() => getComputedStyle(document.activeElement as Element).outlineStyle);
  expect(outline).not.toBe('none');
});

test('search links a doctor to their profile, fees and clinic', async ({ page }) => {
  await page.goto('/search');
  await page.getByRole('link', { name: 'Dr. Ana Reyes' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Dr. Ana Reyes' })).toBeVisible();
  await expect(page.getByText('PRC licence checked by MediConnect')).toBeVisible();
  await expect(page.getByText('₱650.00')).toBeVisible();
  await expect(page.getByText('A visit that needs online payment is confirmed only after you pay online', { exact: false })).toBeVisible();
  await page.getByRole('link', { name: 'Santos Family Clinic' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Santos Family Clinic' })).toBeVisible();
  await expect(page.getByText('08:00–12:00, 13:00–17:00')).toBeVisible();
});

test('the old doctor list redirects to search, keeping its filters', async ({ page }) => {
  await page.goto('/doctors?city=Makati&page=2');
  await expect(page).toHaveURL(/\/search\?city=Makati$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Find a doctor' })).toBeVisible();
});

test('an unknown or invalid doctor id is a 404', async ({ page }) => {
  expect((await page.goto('/doctors/not-a-uuid'))?.status()).toBe(404);
  expect((await page.goto('/doctors/01a1ed01-0000-7000-8000-000000000999'))?.status()).toBe(404);
});

// Next open time on the profile (4.11). Dates are computed from the clock the mock also uses.
const NONE = '01a1ed01-0000-7000-8000-00000000d003';
const BROKEN = '01a1ed01-0000-7000-8000-00000000d004';
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const manilaDay = (offset: number) => new Date(Date.now() + 8 * 3600 * 1000 + offset * 86400 * 1000);
const label = (offset: number) => { const d = manilaDay(offset); return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`; };

test.describe('next open time on a profile', () => {
  test('shows the earliest time per consultation type, in Philippine time, as a guide', async ({ page }) => {
    await page.goto(`/doctors/${DOCTOR}`);
    const block = page.getByRole('region', { name: 'Next open time' });
    await expect(block.getByRole('listitem')).toHaveCount(2);
    await expect(block.getByRole('listitem').nth(0)).toHaveText(`In person: ${label(3)}, 9:00 AM at Santos Family Clinic, Makati branch`);
    await expect(block.getByRole('listitem').nth(1)).toHaveText('Online: Tomorrow, 3:00 PM');
    await expect(block.getByText('Philippine time', { exact: false })).toBeVisible();
    await expect(block.getByText('a guide', { exact: false })).toBeVisible();
    await expect(block.getByText('A time is yours only once you hold it', { exact: false })).toBeVisible();
    await expect(block.getByRole('button')).toHaveCount(0);
    await expect(block.getByRole('link')).toHaveCount(0);
  });

  test('says no appointment times are listed, without implying the clinic is closed', async ({ page }) => {
    await page.goto(`/doctors/${NONE}`);
    const block = page.getByRole('region', { name: 'Next open time' });
    await expect(block.getByText('No appointment times listed for the next 2 weeks. The clinic may have other times or walk-ins.')).toBeVisible();
    await expect(block.getByRole('listitem')).toHaveCount(0);
  });

  test('leaves the block out, with no error banner, when availability fails', async ({ page }) => {
    await page.goto(`/doctors/${BROKEN}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Dr. Dan Uy' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Where to see Dr. Dan Uy' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Next open time' })).toHaveCount(0);
    // (Next's own route announcer is also role=alert, so look for the page's error notice instead.)
    await expect(page.locator('.notice--error')).toHaveCount(0);
    await expect(page.getByText('not reachable', { exact: false })).toHaveCount(0);
  });

  for (const id of [DOCTOR, NONE, BROKEN]) {
    test(`profile ${id.slice(-4)} has no WCAG 2.2 AA violations and no horizontal scroll`, async ({ page }) => {
      await page.goto(`/doctors/${id}`);
      const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
      expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    });
  }
});

test('the home page offers only what can be used today', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Find doctors and clinics near you, and book a clinic visit');
  const features = page.getByRole('region', { name: 'What you can do today' });
  await expect(features.getByRole('heading', { level: 3 })).toHaveText(['Search by HMO and time', 'Book an appointment', 'Use your HMO', 'Care for your family']);
  // Neither the walk-in queue nor video visits can be used yet, so neither is mentioned.
  await expect(page.getByRole('main')).not.toContainText(/queue|walk-in|video|online consult|in person or online|coming|soon|planned|app launch/i);
  await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', 'Find doctors and clinics in the Philippines and book clinic visits.');
  await page.getByRole('link', { name: 'See what you can do' }).click();
  await expect(page).toHaveURL(/#features$/);
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});
