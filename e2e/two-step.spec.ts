import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

/** A signed-in session that now needs two-step sign-in (401 MFA_REQUIRED). The browser calls the API itself, so it is mocked here. Synthetic data only. */
const headers = { 'Access-Control-Allow-Origin': 'http://localhost:3000', 'Access-Control-Allow-Credentials': 'true' };
const account = { id: 'u-a', email: 'juan.testpatient@example.test', mobile_masked: null, email_verified: true, mobile_verified: false, status: 'ACTIVE', locale: 'en', roles: ['PATIENT'], profile: { first_name: 'Juan', middle_name: null, last_name: 'Testpatient' } };
const invitation = { id: 'inv-1', clinic: { id: 'c-1', name: 'Santos Clinic' }, location: null, member_role: 'CLINIC_MANAGER', status: 'PENDING', invited_at: '2026-12-20T02:00:00Z', expires_at: '2027-01-03T02:00:00Z' };

async function mockApi(page: Page) {
  const state = { owes: false, signedIn: true, sent: [] as string[] };
  await page.context().addCookies([{ name: 'XSRF-TOKEN', value: 'e2e', domain: 'localhost', path: '/' }]);
  await page.route(/\/sanctum\/csrf-cookie$/, (route) => route.fulfill({ status: 204, headers }));
  await page.route(/\/api\/v1\/(auth|notifications|me)\b/, async (route) => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
    state.sent.push(`${route.request().method()} ${path}`);
    const ok = (data: unknown, meta: object = {}) => route.fulfill({ status: 200, headers, json: { success: true, data, meta, message: null } });
    const no = (code: string) => route.fulfill({ status: 401, headers, json: { success: false, message: 'Set up multi-factor authentication to continue.', errors: {}, code } });
    if (path === '/auth/logout') {
      state.signedIn = false;
      return ok(null);
    }
    if (!state.signedIn) return no('UNAUTHENTICATED');
    if (state.owes) return no('MFA_REQUIRED');
    if (path === '/auth/me') return ok(account);
    if (path === '/notifications/unread-count') return ok({ unread_count: 0 });
    if (path === '/me/clinic-invitations') return ok([invitation], { page: 1, per_page: 25, total: 1, last_page: 1 });
    state.owes = true;
    return ok({ ...invitation, status: 'ACCEPTED' });
  });
  return state;
}

async function checkNotice(page: Page) {
  const heading = page.getByRole('heading', { level: 1, name: 'Two-step sign-in' });
  await expect(heading).toBeFocused();
  await expect(page.getByText(/This account needs two-step sign-in, which cannot be set up on this website\./)).toBeVisible();
  await expect(page.getByText('When it is set up, sign out here and sign in again.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${scheme} mode`, () => {
    test.use({ colorScheme: scheme });

    test('accept a manager invitation, reload, then sign out by keyboard', async ({ page }) => {
      const state = await mockApi(page);
      await page.goto('/account/clinic-invitations');
      await page.getByRole('button', { name: /^Accept invitation/ }).click();
      await expect(page.getByText('You accepted. You are now a clinic manager at Santos Clinic.')).toBeVisible();
      await checkNotice(page);
      await expect(page).toHaveURL(/\/account\/clinic-invitations$/);

      await page.reload();
      await checkNotice(page);
      await expect(page).toHaveURL(/\/account\/clinic-invitations$/);
      await expect(page.getByText(/You accepted/)).toHaveCount(0);

      const before = state.sent.length;
      await page.evaluate(() => {
        window.dispatchEvent(new Event('focus'));
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await page.waitForTimeout(500);
      expect(state.sent.slice(before)).toEqual([]);

      await page.keyboard.press('Tab');
      await expect(page.getByRole('button', { name: 'Sign out' })).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(/\/sign-in$/);
      await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
      await expect(page.getByText('You are signed out of this browser.')).toBeVisible();
      expect(state.sent.filter((s) => s === 'POST /auth/logout')).toHaveLength(1);
    });
  });
}
