import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { anAccount, type Data, type Schema } from '../tests/contract';

type Note = Schema<'NotificationResource'>;
type Unread = Data<'/notifications/unread-count'>;
type Read = Data<'/notifications/{notificationId}/read', 'post'>;

/** The patient's in-app notifications (6W-6). The browser calls the API itself, so it is mocked here. Synthetic data only. */
const headers = { 'Access-Control-Allow-Origin': 'http://localhost:3000', 'Access-Control-Allow-Credentials': 'true' };
const account = (id: string, first: string) => anAccount({ id, email: `${first.toLowerCase()}.testpatient@example.test`, profile: { first_name: first, middle_name: null, last_name: 'Testpatient' } });
const note = (n: number, extra: Partial<Note> = {}): Note => ({
  id: `01a1ff01-0000-7000-8000-00000000000${n}`, type: 'appointments.confirmed', title: `Appointment confirmed ${n}`, body: 'Open the app for details.',
  data: { appointment_id: '01a1ef01-0000-7000-8000-00000000a001' } as Note['data'], read_at: null, created_at: '2026-12-20T01:00:00Z', ...extra,
});

async function mockApi(page: Page, options: { items?: Note[]; fail?: boolean } = {}) {
  const state = { who: 'A' as 'A' | 'B' | null, fail: options.fail ?? false, items: options.items ?? [note(1), note(2, { read_at: '2026-12-20T02:00:00Z', data: {}, type: 'walkins.called', title: 'Your turn at the clinic' })], read: [] as string[], holdB: null as null | Promise<void> };
  await page.context().addCookies([{ name: 'XSRF-TOKEN', value: 'e2e', domain: 'localhost', path: '/' }]);
  await page.route(/\/sanctum\/csrf-cookie$/, (route) => route.fulfill({ status: 204, headers }));
  await page.route(/\/api\/v1\/(auth|notifications)/, async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace('/api/v1', '');
    const ok = <T = never,>(data: NoInfer<T>, meta: object = {}) => route.fulfill({ status: 200, headers, json: { success: true, data, meta, message: null } });
    const no = (status: number, message: string) => route.fulfill({ status, headers, json: { success: false, message, errors: {}, code: 'ERROR' } });
    if (path === '/auth/logout') { state.who = null; return ok<Data<'/auth/logout', 'post'>>({}); }
    if (!state.who) return no(401, 'Unauthenticated.');
    if (path === '/auth/me') return ok<Data<'/auth/me'>>(state.who === 'A' ? account('u-a', 'Juan') : account('u-b', 'Maria'));
    if (path === '/notifications/read-all') {
      state.read.push(route.request().postDataJSON().up_to_id);
      return ok<Data<'/notifications/read-all', 'post'>>({ unread_count: 0 });
    }
    if (path.endsWith('/read')) {
      const id = path.split('/')[2];
      state.read.push(id);
      return ok<Read>({ ...note(1), id, read_at: '2026-12-21T00:00:00Z' }, { unread_count: 0 });
    }
    if (state.fail) return no(500, 'Server error.');
    if (state.who === 'B' && state.holdB) await state.holdB;
    const mine = state.who === 'A' ? state.items : [];
    const unread = mine.length ? 1 : 0;
    if (path === '/notifications/unread-count') return ok<Unread>({ unread_count: unread });
    if (url.searchParams.get('cursor') === 'two') return ok<Data<'/notifications'>>([note(3, { title: 'Appointment moved' })], { next_cursor: null, unread_count: unread });
    return ok<Data<'/notifications'>>(mine, { next_cursor: mine.length ? 'two' : null, unread_count: unread });
  });
  return state;
}

async function checkPage(page: Page) {
  await expect(page.getByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

test('list, open link, mark one read by keyboard, and show more', async ({ page }) => {
  const api = await mockApi(page);
  await page.goto('/account/notifications');
  await expect(page.getByText('1 unread.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Notifications (1 unread)' })).toBeVisible();
  await expect(page.getByRole('link', { name: /^View appointment/ })).toHaveCount(1);
  await expect(page.getByRole('link', { name: /^View appointment/ })).toHaveAttribute('href', '/account/appointments/01a1ef01-0000-7000-8000-00000000a001');
  await expect(page.getByRole('button', { name: 'Mark all as read' })).toBeVisible();
  await checkPage(page);

  await page.getByRole('button', { name: /^Mark as read/ }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('No unread notifications.')).toBeVisible();
  await expect(page.locator(`[data-id="${note(1).id}"]`)).toBeFocused();
  expect(api.read).toEqual([note(1).id]);

  await page.getByRole('button', { name: 'Show more' }).click();
  await expect(page.getByRole('heading', { name: 'Appointment moved' })).toBeVisible();
});

test('empty and failed states, with a retry', async ({ page }) => {
  const api = await mockApi(page, { items: [], fail: true });
  await page.goto('/account/notifications');
  await expect(page.getByText('Something went wrong on our side. Please try again.')).toBeVisible();
  await expect(page.getByText('You have no notifications.')).toHaveCount(0);
  await checkPage(page);
  api.fail = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('You have no notifications.')).toBeVisible();
  await checkPage(page);
});

test('nothing of the previous person stays after an account switch or sign-out', async ({ page }) => {
  const api = await mockApi(page);
  await page.goto('/account/notifications');
  await expect(page.getByRole('heading', { name: 'Appointment confirmed 1' })).toBeVisible();

  // Another account takes over the session in this browser; coming back to the tab re-checks.
  // B's own list is held back, so only rebuilding for the new account can take A's notices away.
  let answerB = () => {};
  api.holdB = new Promise((resolve) => { answerB = resolve; });
  api.who = 'B';
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByText('Appointment confirmed 1')).toHaveCount(0);
  answerB();
  await expect(page.getByText('You have no notifications.')).toBeVisible();

  api.who = 'A';
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByRole('heading', { name: 'Appointment confirmed 1' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByText('Appointment confirmed 1')).toHaveCount(0);
  await page.goBack();
  await expect(page.getByText('Appointment confirmed 1')).toHaveCount(0);
});

test('a second window signing in as someone else clears the first', async ({ page, context }) => {
  const api = await mockApi(page);
  await page.goto('/account/notifications');
  await expect(page.getByRole('heading', { name: 'Appointment confirmed 1' })).toBeVisible();
  api.who = 'B';
  // What the other window sends when who is signed in there changes; the first window stays in front.
  const other = await context.newPage();
  await other.goto('/terms');
  await other.evaluate(() => new BroadcastChannel('mediconnect-session').postMessage('changed'));
  await expect(page.getByText('Appointment confirmed 1')).toHaveCount(0);
});

test('mark all read up to the newest notice on screen', async ({ page }) => {
  const api = await mockApi(page);
  await page.goto('/account/notifications');
  await page.getByRole('button', { name: 'Mark all as read' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('No unread notifications.')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Mark/ })).toHaveCount(0);
  expect(api.read).toEqual([note(1).id]);
  await checkPage(page);
});
