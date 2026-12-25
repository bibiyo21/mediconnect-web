import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { anAccount, type Cookie, type Data } from '../tests/contract';

type SignedIn = Cookie<Data<'/auth/login', 'post'>>;
type Code = Data<'/auth/forgot-password', 'post'>;

/** Patient sign-in and account (W1). The browser calls the API itself, so it is mocked here. Synthetic data only. */
const account = anAccount({ id: '01a1ed01-0000-7000-8000-00000000u001', email: 'juan.testpatient@example.test' });
/** A sign-in that needs no code. */
const signedInWith = (setup_required: boolean, setup_url: string | null = null): Extract<SignedIn, { user: unknown }> => ({ user: account, device_id: 'd1', mfa: { setup_required, setup_url } });
const CSRF = 'e2e-csrf-token';
const headers = { 'Access-Control-Allow-Origin': 'http://localhost:3000', 'Access-Control-Allow-Credentials': 'true' };

async function mockApi(page: Page, options: { signedIn?: boolean; down?: boolean; mfa?: boolean; setup?: string | null } = {}) {
  const state = { signedIn: options.signedIn ?? false, down: options.down ?? false, csrf: [] as (string | undefined)[], reset: [] as object[] };
  // The API's XSRF-TOKEN cookie is readable by the site by design; the session cookie (HttpOnly) is not simulated.
  await page.context().addCookies([{ name: 'XSRF-TOKEN', value: CSRF, domain: 'localhost', path: '/' }]);
  await page.route(/\/sanctum\/csrf-cookie$/, (route) => route.fulfill({ status: 204, headers }));
  await page.route(/\/api\/v1\/appointments/, (route) => route.fulfill({ status: 200, headers, json: { success: true, data: [] satisfies Data<'/appointments'>, meta: { next_cursor: null }, message: null } }));
  await page.route(/\/api\/v1\/auth\//, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/api/v1', '');
    const reply = (status: number, body: object) => route.fulfill({ status, headers, json: body });
    const ok = <T = never,>(data: NoInfer<T>, status = 200) => reply(status, { success: true, data, meta: {}, message: null });
    const fail = (status: number, message: string, errors = {}) => reply(status, { success: false, message, errors, code: 'ERROR' });
    if (request.method() === 'POST') state.csrf.push((await request.allHeaders())['x-xsrf-token']);
    if (state.down) return fail(503, 'Down.');
    const body = request.method() === 'POST' ? (request.postDataJSON() ?? {}) : {};
    switch (path) {
      case '/auth/me':
        return state.signedIn ? ok<Data<'/auth/me'>>(account) : fail(401, 'Unauthenticated.');
      case '/auth/forgot-password':
      case '/auth/otp':
        return ok<Code>({ challenge_id: 'c1', channel: 'EMAIL', destination_masked: 'j***@example.test', expires_at: '2026-12-08T00:05:00Z' }, 202);
      case '/auth/otp/verify':
        return body.code === '123456' ? ok<Data<'/auth/otp/verify', 'post'>>({ verification_token: 'v'.repeat(64), expires_in_minutes: 10 }) : fail(422, 'The code is incorrect or has expired.', { code: ['The code is incorrect or has expired.'] });
      case '/auth/register':
        state.signedIn = true;
        return ok<Cookie<Data<'/auth/register', 'post'>>>(signedInWith(false), 201);
      case '/auth/login':
        if (body.password !== 'synthetic-pass-1') return fail(401, 'The credentials are incorrect.');
        if (options.mfa) return ok<SignedIn>({ mfa_required: true, mfa_challenge_id: 'm1', mfa_challenge_expires_at: '2026-12-08T00:05:00Z' });
        if (options.setup !== undefined) return ok<SignedIn>(signedInWith(true, options.setup));
        state.signedIn = true;
        return ok<SignedIn>(signedInWith(false));
      case '/auth/reset-password':
        state.reset.push(body);
        state.signedIn = false;
        return ok<Data<'/auth/reset-password', 'post'>>({});
      case '/auth/logout':
        state.signedIn = false;
        return ok<Data<'/auth/logout', 'post'>>({});
      default:
        return fail(404, 'Not found.');
    }
  });
  return state;
}

async function checkPage(page: Page, heading: string) {
  await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

for (const [path, heading, ready] of [
  ['/sign-in', 'Sign in', 'Password'],
  ['/register', 'Create your account', 'Email or mobile number'],
  ['/reset-password', 'Reset your password', 'Email or mobile number'],
] as const) {
  test(`${path} is accessible, fits the screen and is not indexed`, async ({ page }) => {
    await mockApi(page);
    await page.goto(path);
    await expect(page.getByLabel(ready)).toBeVisible();
    await checkPage(page, heading);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  });
}

for (const [path, heading] of [
  ['/account', 'My account'],
  ['/account/appointments', 'My appointments'],
] as const) {
  test(`${path} is accessible and fits the screen when signed in`, async ({ page }) => {
    await mockApi(page, { signedIn: true });
    await page.goto(path);
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
    await checkPage(page, heading);
  });
}

test('register with a code, see the account, sign out and sign in again', async ({ page }) => {
  const api = await mockApi(page);
  await page.goto('/account');
  await expect(page).toHaveURL(/\/sign-in$/);
  await page.getByRole('link', { name: 'Create an account' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Create your account' })).toBeVisible();

  await page.getByLabel('Email or mobile number').fill('juan.testpatient@example.test');
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Step 2 of 3: Enter your code' })).toBeFocused();
  await expect(page.getByRole('button', { name: /Send a new code \(in \d+ s\)/ })).toBeDisabled();
  await checkPage(page, 'Create your account');
  await page.getByLabel('6-digit code').fill('000000');
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByText('The code is incorrect or has expired.')).toBeVisible();
  await page.getByLabel('6-digit code').fill('123456');
  await page.getByRole('button', { name: 'Verify' }).click();

  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByText('Enter your first name.')).toBeVisible();
  await expect(page.getByLabel('First name')).toBeFocused();
  await checkPage(page, 'Create your account');
  await page.getByLabel('First name').fill('Juan');
  await page.getByLabel('Last name').fill('Testpatient');
  await page.getByLabel('Date of birth').fill('1990-05-17');
  await page.getByLabel('Password', { exact: true }).fill('synthetic-pass-1');
  await page.getByLabel('Confirm password').fill('synthetic-pass-1');
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Create account' }).click();

  await expect(page).toHaveURL(/\/account$/);
  await expect(page.getByText('Juan Testpatient')).toBeVisible();
  await page.getByRole('navigation', { name: 'My account' }).getByRole('link', { name: 'My appointments' }).click();
  await expect(page.getByText('You have no upcoming appointments.')).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByText('You have signed out.')).toBeVisible();
  // The new page's title can arrive just after its content on a client-side move; wait for it before scanning.
  await expect(page).toHaveTitle(/Sign in/);
  await checkPage(page, 'Sign in');

  await page.getByLabel('Email or mobile number').fill('juan.testpatient@example.test');
  await page.getByLabel('Password').fill('wrong-password-1');
  await page.getByLabel('Password').press('Enter');
  await expect(page.getByText('The credentials are incorrect.')).toBeVisible();
  await page.getByLabel('Password').fill('synthetic-pass-1');
  await page.getByLabel('Password').press('Enter');
  await expect(page).toHaveURL(/\/account$/);

  // Every write carried the CSRF header, and nothing about the session sits in browser storage.
  expect(api.csrf.length).toBeGreaterThan(5);
  expect(api.csrf.every((token) => token === CSRF)).toBe(true);
  expect(await page.evaluate(() => Object.keys(localStorage).concat(Object.keys(sessionStorage)).filter((k) => !k.startsWith('__next')))).toEqual([]);
});

test('reset a forgotten password and go back to sign in', async ({ page }) => {
  const api = await mockApi(page);
  await page.goto('/sign-in');
  await page.getByRole('link', { name: 'Forgot your password?' }).click();
  await expect(page).toHaveURL(/\/reset-password$/);
  await page.getByLabel('Email or mobile number').fill('juan.testpatient@example.test');
  await page.getByLabel('Email or mobile number').press('Enter');
  await expect(page.getByRole('heading', { level: 2, name: 'Step 2 of 3: Enter your code' })).toBeFocused();
  await expect(page.getByText('If an account uses j***@example.test', { exact: false })).toBeVisible();
  await checkPage(page, 'Reset your password');
  await page.getByLabel('6-digit code').fill('000000');
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByText('The code is incorrect or has expired.')).toBeVisible();
  await page.getByLabel('6-digit code').fill('123456');
  await page.getByRole('button', { name: 'Verify' }).click();

  await page.getByRole('button', { name: 'Change password' }).click();
  await expect(page.getByLabel('New password', { exact: true })).toBeFocused();
  await checkPage(page, 'Reset your password');
  await page.getByLabel('New password', { exact: true }).fill('synthetic-pass-2');
  await page.getByLabel('Confirm new password').fill('synthetic-pass-2');
  await page.getByRole('button', { name: 'Change password' }).click();

  await expect(page.getByText('Your password was changed.', { exact: false })).toBeVisible();
  await checkPage(page, 'Reset your password');
  expect(api.reset).toEqual([{ email: 'juan.testpatient@example.test', verification_token: 'v'.repeat(64), password: 'synthetic-pass-2', password_confirmation: 'synthetic-pass-2' }]);
  expect(api.csrf.every((token) => token === CSRF)).toBe(true);
  // Neither the contact nor the token reaches the address bar or browser storage.
  expect(page.url()).toMatch(/\/reset-password$/);
  expect(await page.evaluate(() => Object.keys(localStorage).concat(Object.keys(sessionStorage)).filter((k) => !k.startsWith('__next')))).toEqual([]);
  await page.getByRole('main').getByRole('link', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
});

test('says the service cannot be reached and recovers on retry', async ({ page }) => {
  const api = await mockApi(page, { signedIn: true, down: true });
  await page.goto('/account');
  await expect(page.getByText('We could not load your account.', { exact: false })).toBeVisible();
  await checkPage(page, 'My account');
  api.down = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('Juan Testpatient')).toBeVisible();
});

test('the two-step sign-in form is accessible and fits the screen', async ({ page }) => {
  await mockApi(page, { mfa: true });
  await page.goto('/sign-in');
  await page.getByLabel('Email or mobile number').fill('juan.testpatient@example.test');
  await page.getByLabel('Password').fill('synthetic-pass-1');
  await page.getByLabel('Password').press('Enter');
  await expect(page.getByLabel('Code')).toBeFocused();
  await checkPage(page, 'Two-step sign-in');
});

for (const [name, url] of [['named and linked', `https://console.example.test/mfa/setup/${'very-long-part-'.repeat(6)}`], ['unknown', null]] as const) {
  test(`a sign-in that owes two-step setup says where: address ${name}`, async ({ page }) => {
    await mockApi(page, { setup: url });
    await page.goto('/sign-in');
    await page.getByLabel('Email or mobile number').fill('juan@example.test');
    await page.getByLabel('Password').fill('synthetic-pass-1');
    await page.getByLabel('Password').press('Enter');
    const alert = page.getByRole('alert').filter({ hasText: 'two-step sign-in set up first' });
    await expect(alert).toBeVisible();
    if (url) await expect(alert.getByRole('link', { name: url })).toHaveAttribute('href', url);
    else {
      await expect(alert).toContainText('the clinic console; ask your administrator');
      await expect(alert.getByRole('link')).toHaveCount(0);
    }
    await checkPage(page, 'Sign in');
  });
}
