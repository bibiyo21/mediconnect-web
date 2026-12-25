import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { aProfile, anAccount, type Cookie, type Data } from '../tests/contract';

type SignedIn = Cookie<Data<'/auth/login', 'post'>>;

/**
 * The most recent sign-in press wins (verify-signin23 N-1). The answers come from a small server with real cookies
 * and sessions, so what the browser keeps after a late or dropped answer is what it would keep from the API.
 * The page's calls are pointed at it (`localhost`, so its cookies count as the site's). Synthetic data only.
 */
const account = (who: string) => anAccount({ id: `id-${who}`, email: `${who.toLowerCase()}@example.test`, profile: { first_name: who, middle_name: null, last_name: 'Cruz' } });
const capital = (word: string) => word[0].toUpperCase() + word.slice(1);

async function startApi() {
  const sessions = new Map<string, { who: string; setup: boolean }>();
  /** Answers the test holds back, by the person's name or 'logout'. */
  const gates = new Map<string, Promise<void>>();
  const releases = new Map<string, () => void>();
  const api = {
    url: '',
    sessions,
    arrived: [] as string[],
    /** Sign-outs that answer 500 and end nothing; the check of who is signed in that answers 500. */
    logoutFails: 0,
    meFails: false,
    /** How many times it was asked who is signed in. */
    checks: 0,
    refused: new Set<string>(),
    /** Headers, and so the cookie, are sent at once; only the body is held back. */
    early: new Set<string>(),
    hold(name: string) {
      gates.set(name, new Promise<void>((resolve) => releases.set(name, resolve)));
    },
    release: (name: string) => releases.get(name)!(),
    close: () => {
      releases.forEach((release) => release());
      server.closeAllConnections();
      server.close();
    },
  };
  const usedCodes = new Set<string>();
  let opened = 0;

  const server = createServer(async (request, response) => {
    const path = new URL(request.url!, 'http://api').pathname.replace('/api/v1', '');
    const cors = { 'Access-Control-Allow-Origin': request.headers.origin ?? '', 'Access-Control-Allow-Credentials': 'true', 'Access-Control-Allow-Headers': 'Accept, Content-Type, X-XSRF-TOKEN, X-Account-Id', 'Access-Control-Allow-Methods': 'GET, POST' };
    if (request.method === 'OPTIONS') return void response.writeHead(204, cors).end();
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    const cookie = /(?:^|; )mc=([^;]*)/.exec(request.headers.cookie ?? '')?.[1] ?? '';
    const me = sessions.get(cookie);
    const json = (status: number, payload: object, headers: Record<string, string> = {}, to: ServerResponse = response) => void to.writeHead(status, { ...cors, 'Content-Type': 'application/json', ...headers }).end(JSON.stringify(payload));
    const ok = <T = never,>(data: NoInfer<T>, headers?: Record<string, string>) => json(200, { success: true, data, meta: { next_cursor: null, unread_count: 0 }, message: null }, headers);
    const fail = (status: number, code: string, message: string) => json(status, { success: false, code, message, errors: {} });

    /** Ends the session the request came with and opens one for `who`, as the API does. */
    const signIn = async (who: string, setup = false) => {
      api.arrived.push(who);
      const gate = gates.get(who);
      gates.delete(who);
      const enter = () => {
        sessions.delete(cookie);
        const id = `s${++opened}`;
        sessions.set(id, { who, setup });
        return { 'Set-Cookie': `mc=${id}; Path=/; HttpOnly` };
      };
      const data: SignedIn = { user: account(who), device_id: 'd1', mfa: { setup_required: setup, setup_url: null } };
      if (api.early.has(who)) {
        response.writeHead(200, { ...cors, 'Content-Type': 'application/json', ...enter() });
        response.write('{"success":true,"message":null,');
        await gate;
        return void response.end(`"data":${JSON.stringify(data)}}`);
      }
      await gate;
      if (api.refused.has(who)) return fail(422, 'VALIDATION_FAILED', 'Those details do not match our records.');
      ok<SignedIn>(data, enter());
    };

    if (path === '/sanctum/csrf-cookie') return void response.writeHead(204, { ...cors, 'Set-Cookie': 'XSRF-TOKEN=e2e; Path=/' }).end();
    if (path === '/auth/login') {
      // `late@...` signs in with a password; `late.mfa@...` is asked for a code; `late.setup@...` owes two-step setup.
      const [name, kind] = String(body.identifier).split('@')[0].split('.');
      if (kind === 'mfa') return ok<SignedIn>({ mfa_required: true, mfa_challenge_id: capital(name), mfa_challenge_expires_at: '2027-01-01T00:00:00Z' });
      return signIn(capital(name), kind === 'setup');
    }
    if (path === '/auth/mfa/verify') {
      // A code is taken once, as on the API.
      if (usedCodes.has(body.mfa_challenge_id)) return fail(422, 'INVALID_CODE', 'That code is not valid.');
      usedCodes.add(body.mfa_challenge_id);
      return signIn(body.mfa_challenge_id);
    }
    if (path === '/auth/otp') return ok<Data<'/auth/otp', 'post'>>({ challenge_id: 'o1', channel: 'EMAIL', destination_masked: 'l***@example.test', expires_at: '2027-01-01T00:00:00Z' });
    if (path === '/auth/otp/verify') return ok<Data<'/auth/otp/verify', 'post'>>({ verification_token: 'v1', expires_in_minutes: 10 });
    if (path === '/auth/register') return signIn(body.first_name);
    if (path === '/auth/logout') {
      if (api.logoutFails > 0) {
        api.logoutFails -= 1;
        api.arrived.push('failed logout');
        return fail(500, 'SERVER_ERROR', 'Server Error');
      }
      // The session ends when the request arrives; only the answer, with its empty cookie, can be held back.
      sessions.delete(cookie);
      api.arrived.push('logout');
      await gates.get('logout');
      return ok<Data<'/auth/logout', 'post'>>({}, { 'Set-Cookie': 'mc=guest; Path=/; HttpOnly' });
    }
    if (path === '/auth/me') {
      // Judged by the cookie it came with; the answer can be held back.
      const gate = gates.get('me');
      gates.delete('me');
      api.checks += 1;
      await gate;
      if (api.meFails) return fail(500, 'SERVER_ERROR', 'Server Error');
    }
    if (!me) return fail(401, 'UNAUTHENTICATED', 'Unauthenticated.');
    if (me.setup) return fail(401, 'MFA_REQUIRED', 'Set up multi-factor authentication to continue.');
    if (path === '/auth/me') return ok<Data<'/auth/me'>>(account(me.who));
    if (path === '/patients/me') return ok<Data<'/patients/me'>>(aProfile({ id: 'p', first_name: me.who, last_name: 'Cruz', date_of_birth: '1990-05-17' }));
    if (path === '/notifications/unread-count') return ok<Data<'/notifications/unread-count'>>({ unread_count: 0 });
    return ok<Data<'/notifications'>>([]);
  });
  await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
  api.url = `http://localhost:${(server.address() as AddressInfo).port}`;
  return api;
}

let api: Awaited<ReturnType<typeof startApi>>;

test.beforeEach(async ({ context }) => {
  api = await startApi();
  await context.addInitScript((target) => {
    const real = window.fetch;
    window.fetch = (input, init) => {
      const url = new URL(String(input), location.href);
      return real(/^\/(api\/v1|sanctum)\//.test(url.pathname) ? target + url.pathname + url.search : input, init);
    };
  }, api.url);
});

test.afterEach(() => api.close());

const password = 'synthetic-pass-1';
const mainNav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const signInButton = (page: Page) => page.getByRole('button', { name: 'Sign in', exact: true });
const signedInAs = async (context: BrowserContext) => api.sessions.get((await context.cookies()).find((c) => c.name === 'mc')?.value ?? '')?.who;
/** Time for an answer that was let go to reach the page. */
const settle = (page: Page) => page.waitForTimeout(1000);
const arrived = (name: string) => expect.poll(() => api.arrived).toContain(name);

async function typeSignIn(page: Page, id: string) {
  await page.getByLabel('Email or mobile number').fill(`${id}@example.test`);
  await page.getByLabel('Password').fill(password);
  await signInButton(page).click();
}

async function typeCode(page: Page) {
  await page.getByLabel('Code').fill('123456');
  await page.getByRole('button', { name: 'Verify' }).click();
}

/** Away from the form and back without loading the page again, so what it sent is still on its way. */
async function freshForm(page: Page) {
  await page.evaluate(() => ((window as unknown as { samePage: boolean }).samePage = true));
  await mainNav(page).getByRole('link', { name: 'My account' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByLabel('Password')).toHaveValue('');
  await expect(signInButton(page)).toBeEnabled();
  expect(await page.evaluate(() => (window as unknown as { samePage?: boolean }).samePage)).toBe(true);
}

const presses = {
  password: async (page: Page) => {
    await page.goto('/sign-in');
    await typeSignIn(page, 'late');
  },
  'two-step code': async (page: Page) => {
    await page.goto('/sign-in');
    await typeSignIn(page, 'late.mfa');
    await typeCode(page);
  },
  register: async (page: Page) => {
    await page.goto('/register');
    await page.getByLabel('Email or mobile number').fill('late@example.test');
    await page.getByRole('button', { name: 'Send code' }).click();
    await page.getByLabel('6-digit code').fill('123456');
    await page.getByRole('button', { name: 'Verify' }).click();
    await page.getByLabel('First name').fill('Late');
    await page.getByLabel('Last name').fill('Cruz');
    await page.getByLabel('Date of birth').fill('1990-05-17');
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByLabel('Confirm password').fill(password);
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Create account' }).click();
  },
};

/** "Late" presses and the answer is held back; the form is then left for a new one. */
async function pressLate(page: Page, press: (page: Page) => Promise<void>) {
  api.hold('Late');
  await press(page);
  await arrived('Late');
  await freshForm(page);
}

async function accessible(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

async function onlyFirst(page: Page) {
  await expect(page.locator('main')).toContainText('First Cruz');
  await expect(page.locator('body')).not.toContainText('Late');
  expect(await signedInAs(page.context())).toBe('First');
}

for (const [kind, press] of Object.entries(presses)) {
  test(`an older ${kind} answered before the newer press signs nobody in`, async ({ page }) => {
    await pressLate(page, press);
    api.hold('First');
    await typeSignIn(page, 'first');
    await arrived('First');
    api.release('Late');
    await settle(page);
    await expect(page.getByRole('button', { name: 'Signing in…' })).toBeVisible();
    expect(await signedInAs(page.context())).toBeUndefined();
    api.release('First');
    await onlyFirst(page);
  });

  test(`an older ${kind} answered after the newer person changes nothing`, async ({ page }) => {
    await pressLate(page, press);
    await typeSignIn(page, 'first');
    await onlyFirst(page);
    api.release('Late');
    await settle(page);
    await onlyFirst(page);
    await page.reload();
    await onlyFirst(page);
  });

  test(`an older ${kind} answered after the newer press was refused signs nobody in`, async ({ page }) => {
    await pressLate(page, press);
    api.refused.add('First');
    await typeSignIn(page, 'first');
    await expect(page.getByText('Those details do not match our records.')).toBeVisible();
    api.release('Late');
    await settle(page);
    await expect(page.getByText('Those details do not match our records.')).toBeVisible();
    await expect(signInButton(page)).toBeVisible();
    await expect(page.locator('body')).not.toContainText('Late Cruz');
    expect(await signedInAs(page.context())).toBeUndefined();
    await accessible(page);
  });
}

test('Enter twice on a two-step code sends it once, so the good code signs in', async ({ page }) => {
  api.hold('First');
  await page.goto('/sign-in');
  await typeSignIn(page, 'first.mfa');
  await page.getByLabel('Code').fill('123456');
  await page.getByLabel('Code').press('Enter');
  await arrived('First');
  await page.getByLabel('Code').press('Enter');
  await settle(page);
  api.release('First');
  await onlyFirst(page);
  expect(api.arrived).toEqual(['First']);
  await expect(page.getByText('That code is not valid.')).toHaveCount(0);
});

test('an older sign-in whose cookie is already here is replaced by the newer person', async ({ page }) => {
  api.early.add('Late');
  await pressLate(page, presses.password);
  await expect.poll(() => signedInAs(page.context())).toBe('Late');
  await typeSignIn(page, 'first');
  await onlyFirst(page);
  api.release('Late');
  await settle(page);
  await onlyFirst(page);
});

/** "Late" owes two-step setup: the site closes that session, and the answer to the sign-out is held back. */
async function setupSignOutOnItsWay(page: Page) {
  api.hold('logout');
  await page.goto('/sign-in');
  await typeSignIn(page, 'late.setup');
  await arrived('logout');
}

test('a setup sign-out answered after a newer sign-in leaves that person signed in', async ({ page }) => {
  await setupSignOutOnItsWay(page);
  await freshForm(page);
  await typeSignIn(page, 'first');
  await expect(page.locator('main')).toContainText('First Cruz');
  api.release('logout');
  await settle(page);
  await page.reload();
  await onlyFirst(page);
});

test('a setup sign-out answered while the newer sign-in is arriving leaves that person signed in', async ({ page }) => {
  await setupSignOutOnItsWay(page);
  await freshForm(page);
  api.early.add('First');
  api.hold('First');
  await typeSignIn(page, 'first');
  await expect.poll(() => signedInAs(page.context())).toBe('First');
  api.release('logout');
  await settle(page);
  api.release('First');
  await onlyFirst(page);
});

test('a setup sign-out answered after a sign-in in another tab leaves that person signed in', async ({ page, context }) => {
  await setupSignOutOnItsWay(page);
  const other = await context.newPage();
  await other.goto('/sign-in');
  await typeSignIn(other, 'first');
  await expect(other.locator('main')).toContainText('First Cruz');
  api.release('logout');
  await settle(page);
  await other.reload();
  await onlyFirst(other);
});

/** "Late" owes two-step setup, and the site's own sign-out of that session got no answer. */
async function setupSignOutFailed(page: Page) {
  api.logoutFails = 1;
  await page.goto('/sign-in');
  await typeSignIn(page, 'late.setup');
  await expect(page.getByText('We could not finish signing you out of this browser', { exact: false })).toBeVisible();
}
const tryAgain = (page: Page) => page.getByRole('button', { name: 'Try signing out again' });
async function signInInAnotherTab(context: BrowserContext) {
  const other = await context.newPage();
  await other.goto('/sign-in');
  await typeSignIn(other, 'first');
  await expect(other.locator('main')).toContainText('First Cruz');
  return other;
}
const loggedOut = () => api.arrived.filter((a) => a === 'logout').length;

test('trying the sign-out again ends the session that was left open', async ({ page }) => {
  await setupSignOutFailed(page);
  await accessible(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await tryAgain(page).focus();
  await page.keyboard.press('Enter');
  await expect(tryAgain(page)).toHaveCount(0);
  expect(loggedOut()).toBe(1);
  expect(await signedInAs(page.context())).toBeUndefined();
  await expect(page.getByText('two-step sign-in set up first', { exact: false })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  // The next press starts clean.
  api.refused.add('First');
  await typeSignIn(page, 'first');
  await expect(page.getByText('Those details do not match our records.')).toBeVisible();
  await expect(page.getByText('This account now needs two-step sign-in', { exact: false })).toHaveCount(0);
});

test('trying the sign-out again after a sign-in in another tab leaves that person signed in', async ({ page, context }) => {
  await setupSignOutFailed(page);
  const other = await signInInAnotherTab(context);
  await page.bringToFront();
  await tryAgain(page).click();
  // This tab shows who is signed in now.
  await expect(page.locator('main')).toContainText('First Cruz');
  expect(loggedOut()).toBe(0);
  await other.reload();
  await onlyFirst(other);
});

test('a sign-in in another tab while the sign-out is being tried again is not signed out', async ({ page, context }) => {
  await setupSignOutFailed(page);
  const before = api.checks;
  api.hold('me');
  await tryAgain(page).click();
  await expect.poll(() => api.checks).toBeGreaterThan(before);
  const other = await signInInAnotherTab(context);
  api.release('me');
  await settle(page);
  expect(loggedOut()).toBe(0);
  await other.reload();
  await onlyFirst(other);
});

test('when who is signed in cannot be checked, no sign-out is sent and it can be tried later', async ({ page }) => {
  await setupSignOutFailed(page);
  api.meFails = true;
  const before = api.checks;
  await tryAgain(page).click();
  await expect.poll(() => api.checks).toBeGreaterThan(before);
  await settle(page);
  expect(loggedOut()).toBe(0);
  await expect(tryAgain(page)).toBeEnabled();
  api.meFails = false;
  await tryAgain(page).click();
  await expect(tryAgain(page)).toHaveCount(0);
  expect(loggedOut()).toBe(1);
});
