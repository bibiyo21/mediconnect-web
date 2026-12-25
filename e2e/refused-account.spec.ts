import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { anAccount, type Data } from '../tests/contract';

/** A suspended account, and a deletion whose answer is slow (review-6w10 m-1, m-4). Synthetic data only. */
const account = anAccount({ id: '01a1ed01-0000-7000-8000-00000000u001', email: 'juan.testpatient@example.test' });
const headers = { 'Access-Control-Allow-Origin': 'http://localhost:3000', 'Access-Control-Allow-Credentials': 'true' };
const ok = <T = never,>(data: NoInfer<T>) => ({ status: 200, headers, json: { success: true, data, meta: {}, message: null } });
const fail = (status: number, message: string) => ({ status, headers, json: { success: false, message, errors: {}, code: 'ERROR' } });

async function checkPage(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

async function mockBase(page: Page) {
  await page.context().addCookies([{ name: 'XSRF-TOKEN', value: 'e2e', domain: 'localhost', path: '/' }]);
  await page.route(/\/sanctum\/csrf-cookie$/, (route) => route.fulfill({ status: 204, headers }));
  await page.route(/\/api\/v1\/notifications/, (route) => route.fulfill(ok<Data<'/notifications/unread-count'>>({ unread_count: 0 })));
}

test('a suspended account is told why and can sign this browser out', async ({ page }) => {
  await mockBase(page);
  let signedIn = true;
  const logouts: (string | undefined)[] = [];
  await page.route(/\/api\/v1\/auth\/me$/, (route) => route.fulfill(signedIn ? fail(403, 'This account is not active. Please contact support.') : fail(401, 'Unauthenticated.')));
  await page.route(/\/api\/v1\/auth\/logout$/, async (route) => {
    logouts.push((await route.request().allHeaders())['x-account-id']);
    signedIn = false;
    await route.fulfill(ok<Data<'/auth/logout', 'post'>>({}));
  });
  await page.goto('/sign-in');
  await expect(page.getByText('This account is not active. Please contact support.')).toBeVisible({ timeout: 60_000 });
  await checkPage(page);
  await page.getByRole('button', { name: 'Sign out of this browser' }).press('Enter');
  await expect(page.getByLabel('Password')).toBeVisible();
  await expect(page.getByText('You are signed out of this browser.')).toBeVisible();
  expect(logouts).toEqual([undefined]);
  await checkPage(page);
});

test('an open deletion request never ends in "please sign in again"', async ({ page }) => {
  await mockBase(page);
  let signedIn = true;
  await page.route(/\/api\/v1\/auth\/me$/, (route) => route.fulfill(signedIn ? ok<Data<'/auth/me'>>(account) : fail(401, 'Unauthenticated.')));
  // The server signs the person out, and its answer never arrives.
  await page.route(/\/api\/v1\/auth\/account\/deletion-request$/, () => { signedIn = false; });
  await page.route(/\/api\/v1\/auth\/account\/deletion-status$/, (route) => route.fulfill(ok<Data<'/auth/account/deletion-status', 'post'>>({ received: true, deletion_scheduled_for: '2027-01-22T00:00:00Z' })));
  await page.goto('/account/delete');
  await page.getByRole('checkbox').check({ timeout: 60_000 });
  await page.getByLabel('Password').fill('synthetic-pass-1');
  await page.getByRole('button', { name: 'Delete my account' }).click();
  await expect.poll(() => signedIn).toBe(false);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText(/scheduled for deletion on .*Jan 22, 2027/)).toBeVisible();
  await expect(page.getByText(/Please sign in again/)).toHaveCount(0);
  await checkPage(page);
});
