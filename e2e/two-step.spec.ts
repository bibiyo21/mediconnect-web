import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { anAccount, type Cookie, type Data, type Schema } from '../tests/contract';

type SignedIn = Cookie<Data<'/auth/login', 'post'>>;
type Invitation = Schema<'MyClinicInvitationResource'>;

/**
 * A signed-in session whose account is given a role that needs two-step sign-in (review-book4 A). The API then
 * answers 401 MFA_REQUIRED to every route but setup and sign-out; signing in again answers `setup_required`.
 * The browser calls the API itself, so it is mocked here the way the server answers. Synthetic data only.
 */
const headers = { 'Access-Control-Allow-Origin': 'http://localhost:3000', 'Access-Control-Allow-Credentials': 'true' };
const account = anAccount({ id: 'u-a', email: 'juan.testpatient@example.test' });
const invitation: Invitation = { id: 'inv-1', clinic: { id: 'c-1', name: 'Santos Clinic' }, location: null, member_role: 'CLINIC_MANAGER', status: 'PENDING', invited_at: '2026-12-20T02:00:00Z', expires_at: '2027-01-03T02:00:00Z' };
const REASON = 'This account now needs two-step sign-in. Sign in again: we will ask for your code, or show you where to set it up.';

async function mockApi(page: Page) {
  const state = { session: 'full' as 'full' | 'limited' | 'none', enrolled: false, sent: [] as string[] };
  await page.context().addCookies([{ name: 'XSRF-TOKEN', value: 'e2e', domain: 'localhost', path: '/' }]);
  await page.route(/\/sanctum\/csrf-cookie$/, (route) => route.fulfill({ status: 204, headers }));
  await page.route(/\/api\/v1\/(auth|notifications|me)\b/, async (route) => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
    state.sent.push(`${route.request().method()} ${path}`);
    const ok = <T = never,>(data: NoInfer<T>, meta: object = {}) => route.fulfill({ status: 200, headers, json: { success: true, data, meta, message: null } });
    const no = (code: string, message: string) => route.fulfill({ status: 401, headers, json: { success: false, message, errors: {}, code } });
    if (path === '/auth/login') {
      // An account that already has two-step sign-in is asked for its code; no session is opened yet.
      if (state.enrolled) return ok<SignedIn>({ mfa_required: true, mfa_challenge_id: 'ch-1', mfa_challenge_expires_at: '2027-01-03T02:00:00Z' });
      state.session = 'limited';
      return ok<SignedIn>({ user: account, device_id: 'd1', mfa: { setup_required: true, setup_url: 'https://console.example.test/two-step' } });
    }
    if (path === '/auth/logout') {
      state.session = 'none';
      return ok<Data<'/auth/logout', 'post'>>({});
    }
    if (state.session === 'none') return no('UNAUTHENTICATED', 'Unauthenticated.');
    if (state.session === 'limited') return no('MFA_REQUIRED', 'Set up multi-factor authentication to continue.');
    if (path === '/auth/me') return ok<Data<'/auth/me'>>(account);
    if (path === '/notifications/unread-count') return ok<Data<'/notifications/unread-count'>>({ unread_count: 0 });
    if (path === '/me/clinic-invitations') return ok<Data<'/me/clinic-invitations'>>([invitation], { page: 1, per_page: 25, total: 1, last_page: 1 });
    state.session = 'limited';
    return ok<Data<'/me/clinic-invitations/{invitationId}/accept', 'post'>>({ ...invitation, status: 'ACCEPTED' });
  });
  return state;
}

async function checkPage(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

async function sendPassword(page: Page) {
  await page.getByLabel('Email or mobile number').fill(account.email!);
  await page.getByLabel('Password').fill('synthetic-password');
  await page.getByLabel('Password').press('Enter');
}

async function signInAgain(page: Page) {
  await sendPassword(page);
  await expect(page.getByText(/This account needs two-step sign-in set up first\./)).toBeVisible();
  await expect(page.getByRole('link', { name: 'https://console.example.test/two-step' })).toBeVisible();
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${scheme} mode`, () => {
    test.use({ colorScheme: scheme });

    test('accept a manager invitation: sign-in says why, and signing in says where to set it up', async ({ page }) => {
      const state = await mockApi(page);
      await page.goto('/account/clinic-invitations');
      await page.getByRole('button', { name: /^Accept invitation/ }).click();
      await expect(page).toHaveURL(/\/sign-in\?next=%2Faccount%2Fclinic-invitations$/);
      await expect(page.getByText(REASON)).toBeVisible();
      await expect(page.getByText(/Your session ended/)).toHaveCount(0);
      await checkPage(page);

      // Nothing keeps asking.
      const before = state.sent.length;
      await page.waitForTimeout(500);
      expect(state.sent.slice(before)).toEqual([]);

      await signInAgain(page);
      await expect(page.getByText(REASON)).toHaveCount(0);
      expect(state.sent.filter((s) => s === 'POST /auth/logout')).toHaveLength(1);
      await checkPage(page);
    });

    test('a reload, or coming back to the tab, says why too', async ({ page }) => {
      const state = await mockApi(page);
      await page.goto('/account/clinic-invitations');
      await expect(page.getByRole('heading', { name: 'Santos Clinic' })).toBeVisible();
      state.session = 'limited';
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await expect(page).toHaveURL(/\/sign-in\?next=%2Faccount%2Fclinic-invitations$/);
      await expect(page.getByText(REASON)).toBeVisible();

      await page.goto('/account/clinic-invitations');
      await expect(page).toHaveURL(/\/sign-in\?next=%2Faccount%2Fclinic-invitations$/);
      await expect(page.getByText(REASON)).toBeVisible();
      await checkPage(page);
    });

    test('once the server answers an ordinary 401, the reason is gone for whoever is there', async ({ page }) => {
      const state = await mockApi(page);
      state.session = 'limited';
      await page.goto('/sign-in');
      await expect(page.getByText(REASON)).toBeVisible();
      // In another tab somebody else signed in and out; then this one is looked at again.
      state.session = 'none';
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await expect(page.getByText(REASON)).toHaveCount(0);
      await expect(page.getByText(/two-step/i)).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
      await checkPage(page);
    });

    test('an account that has two-step sign-in is asked for its code, as the reason says', async ({ page }) => {
      const state = await mockApi(page);
      state.session = 'limited';
      state.enrolled = true;
      await page.goto('/sign-in');
      await expect(page.getByText(REASON)).toBeVisible();
      await sendPassword(page);
      await expect(page.getByRole('heading', { name: 'Two-step sign-in' })).toBeVisible();
      await expect(page.getByLabel('Code')).toBeFocused();
      await checkPage(page);
    });
  });
}
