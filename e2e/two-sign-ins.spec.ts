import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { aProfile, anAccount, type Cookie, type Data } from '../tests/contract';

type SignedIn = Cookie<Data<'/auth/login', 'post'>>;

/**
 * Two sign-ins on their way at once (the phone app's verify-phone20 V-1, asked of the website too). A sign-in that succeeds aborts
 * every request still open (lib/session.tsx `announce`), so the first answer never reaches the page or sets its
 * cookie. Synthetic data only.
 */
const account = (who: string) => anAccount({ id: `id-${who}`, email: `${who.toLowerCase()}@example.test`, profile: { first_name: who, middle_name: null, last_name: 'Cruz' } });
const headers = { 'Access-Control-Allow-Origin': 'http://localhost:3000', 'Access-Control-Allow-Credentials': 'true' };

/** `late`: which request of "Late" is held back until `release`. */
async function server(page: Page, late: 'password' | 'code') {
  // Which requests the page itself gave up: Playwright reports nothing for one a test route is holding.
  await page.addInitScript(() => {
    const real = window.fetch;
    const given: string[] = ((window as unknown as { givenUp: string[] }).givenUp = []);
    window.fetch = (input, init) => {
      init?.signal?.addEventListener('abort', () => given.push(new URL(String(input), location.href).pathname));
      return real(input, init);
    };
  });
  const state = { who: null as string | null, writes: [] as string[], release: () => {}, held: '' };
  const wait = new Promise<void>((resolve) => (state.release = resolve));
  await page.context().addCookies([{ name: 'XSRF-TOKEN', value: 'e2e', domain: 'localhost', path: '/' }]);
  await page.route(/\/sanctum\/csrf-cookie$/, (route) => route.fulfill({ status: 204, headers }));
  await page.route(/\/api\/v1\//, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/api/v1', '');
    const ok = <T = never,>(data: NoInfer<T>) => route.fulfill({ status: 200, headers, json: { success: true, data, meta: { next_cursor: null, unread_count: 0 }, message: null } });
    const signedIn = (who: string) => ((state.who = who), ok<SignedIn>({ user: account(who), device_id: 'd1', mfa: { setup_required: false, setup_url: null } }));
    if (path === '/auth/me') return state.who ? ok<Data<'/auth/me'>>(account(state.who)) : route.fulfill({ status: 401, headers, json: { success: false, message: 'Unauthenticated.', errors: {}, code: 'UNAUTHENTICATED' } });
    if (path === '/auth/login') {
      const who = String(request.postDataJSON().identifier).startsWith('late') ? 'Late' : 'First';
      if (who === 'First') return signedIn(who);
      if (late === 'code') return ok<SignedIn>({ mfa_required: true, mfa_challenge_id: 'c1', mfa_challenge_expires_at: '2026-12-25T00:05:00Z' });
    }
    if (path === '/auth/login' || path === '/auth/mfa/verify') {
      state.held = path;
      await wait;
      // The page has given this request up by now.
      return signedIn('Late').catch(() => undefined);
    }
    if (path === '/patients/me') {
      if (request.method() !== 'GET') state.writes.push(`${(await request.allHeaders())['x-account-id']} ${request.postData()}`);
      return ok<Data<'/patients/me'>>(aProfile({ id: 'p', first_name: state.who!, last_name: 'Cruz', date_of_birth: '1990-05-17' }));
    }
    return ok<Data<'/notifications'>>([]);
  });
  return state;
}

async function typeSignIn(page: Page, who: string) {
  await page.getByLabel('Email or mobile number').fill(`${who}@example.test`);
  await page.getByLabel('Password').fill('synthetic-pass-1');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

/** Away from the sign-in form and back, without loading the page again, then in as somebody else. */
async function secondPersonSignsIn(page: Page, state: Awaited<ReturnType<typeof server>>) {
  await expect.poll(() => state.held).not.toBe('');
  // "My account" stays inside the patient pages (one session provider) and sends a signed-out visitor to a new sign-in form.
  await page.evaluate(() => ((window as unknown as { samePage: boolean }).samePage = true));
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'My account' }).click();
  await expect(page.getByLabel('Password')).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { samePage?: boolean }).samePage)).toBe(true);
  await typeSignIn(page, 'first');
  await expect.poll(() => page.evaluate(() => (window as unknown as { givenUp: string[] }).givenUp)).toContain(`/api/v1${state.held}`);
  await page.getByRole('link', { name: 'Edit your details' }).click();
  await expect(page.getByLabel('First name')).toHaveValue('First');
}

async function lateAnswerChangesNothing(page: Page, state: Awaited<ReturnType<typeof server>>) {
  await page.getByLabel('First name').fill('Typed by First');
  const checks: string[] = [];
  page.on('request', (request) => request.url().endsWith('/auth/me') && checks.push(request.url()));
  state.release();
  await expect.poll(() => state.who).toBe('Late');
  // Nothing asks who is signed in because of the dropped answer.
  await page.waitForTimeout(1000);
  expect(checks).toEqual([]);
  await expect(page.getByLabel('First name')).toHaveValue('Typed by First');
  // The save names the account the page shows, so a server whose session is somebody else's refuses it.
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect.poll(() => state.writes.length).toBe(1);
  expect(state.writes[0]).toContain('id-First');
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

test('a password sign-in still on its way when another person signs in is dropped', async ({ page }) => {
  const state = await server(page, 'password');
  await page.goto('/sign-in');
  await typeSignIn(page, 'late');
  await secondPersonSignsIn(page, state);
  await lateAnswerChangesNothing(page, state);
});

test('a two-step code still on its way when another person signs in is dropped', async ({ page }) => {
  const state = await server(page, 'code');
  await page.goto('/sign-in');
  await typeSignIn(page, 'late');
  await page.getByLabel('Code').fill('123456');
  await page.getByRole('button', { name: 'Verify' }).click();
  await secondPersonSignsIn(page, state);
  await lateAnswerChangesNothing(page, state);
});
