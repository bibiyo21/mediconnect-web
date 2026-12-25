import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { anAccount, type Data, type Schema } from '../tests/contract';

type Invitation = Schema<'MyClinicInvitationResource'>;
type Unread = Data<'/notifications/unread-count'>;

/** Clinic team invitations (HAG-125). The browser calls the API itself, so it is mocked here. Synthetic data only. */
const headers = { 'Access-Control-Allow-Origin': 'http://localhost:3000', 'Access-Control-Allow-Credentials': 'true' };
const account = anAccount({ id: 'u-a', email: 'juan.testpatient@example.test' });
const invitation = (id: string, extra: Partial<Invitation> = {}): Invitation => ({
  id, clinic: { id: `c-${id}`, name: `Santos Clinic ${id}` }, location: { id: 'l1', name: 'Makati branch' }, member_role: 'CLINIC_STAFF', status: 'PENDING',
  invited_at: '2026-12-20T02:00:00Z', expires_at: '2027-01-03T02:00:00Z', ...extra,
});
const note: Schema<'NotificationResource'> = { id: '01a1ff01-0000-7000-8000-000000000001', type: 'clinics.member_invited', title: 'Clinic invitation', body: 'A clinic invited you to join its team on MediConnect. Open the app to accept or decline.', data: { invitation_id: '1' }, read_at: null, created_at: '2026-12-20T02:00:00Z' };

async function mockApi(page: Page, items = [invitation('1'), invitation('2', { member_role: 'CLINIC_MANAGER', location: null })]) {
  const state = { items: [...items], sent: [] as string[], broken: false, answer: null as null | 'lost' | 'closed', hold: null as null | Promise<void> };
  await page.context().addCookies([{ name: 'XSRF-TOKEN', value: 'e2e', domain: 'localhost', path: '/' }]);
  await page.route(/\/sanctum\/csrf-cookie$/, (route) => route.fulfill({ status: 204, headers }));
  await page.route(/\/api\/v1\/(auth|notifications|me)\b/, async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace('/api/v1', '');
    const ok = <T = never,>(data: NoInfer<T>, meta: object = {}) => route.fulfill({ status: 200, headers, json: { success: true, data, meta, message: null } });
    const no = (status: number, code: string) => route.fulfill({ status, headers, json: { success: false, message: 'No.', errors: {}, code } });
    if (path === '/auth/me') return ok<Data<'/auth/me'>>(account);
    if (path === '/notifications/unread-count') return ok<Unread>({ unread_count: 1 });
    if (path === '/notifications') return ok<Data<'/notifications'>>([note], { next_cursor: null, unread_count: 1 });
    if (path.endsWith('/read')) return ok<Data<'/notifications/{notificationId}/read', 'post'>>({ ...note, read_at: '2026-12-21T00:00:00Z' }, { unread_count: 0 });
    if (path === '/me/clinic-invitations') return state.broken ? no(500, 'SERVER_ERROR') : ok<Data<'/me/clinic-invitations'>>(state.items, { page: 1, per_page: 25, total: state.items.length, last_page: 1 });
    const [id, verb] = path.split('/').slice(-2);
    state.sent.push(`${verb} ${id}`);
    if (state.answer === 'lost') return route.abort();
    if (state.hold) await state.hold;
    const found = state.items.find((i) => i.id === id);
    state.items = state.items.filter((i) => i.id !== id);
    return state.answer === 'closed' ? no(409, 'INVALID_STATE_TRANSITION') : ok<Data<'/me/clinic-invitations/{invitationId}/accept', 'post'>>({ ...found!, status: verb === 'accept' ? 'ACCEPTED' : 'DECLINED' });
  });
  return state;
}

async function checkPage(page: Page) {
  await expect(page.getByRole('heading', { level: 1, name: 'Clinic invitations' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${scheme} mode`, () => {
    test.use({ colorScheme: scheme });

    test('from the notice: see the invitations, accept one, decline one, by keyboard', async ({ page }) => {
      const state = await mockApi(page);
      await page.goto('/account/notifications');
      await page.getByRole('link', { name: /^View invitations/ }).click();
      await expect(page).toHaveURL(/\/account\/clinic-invitations$/);
      await expect(page.getByRole('heading', { name: 'Santos Clinic 1' })).toBeVisible();
      await expect(page.getByText('Where: every location of this clinic')).toBeVisible();
      await expect(page.getByText(/Managers must use two-step sign-in/)).toBeVisible();
      await checkPage(page);

      let release = () => {};
      state.hold = new Promise((resolve) => { release = resolve; });
      const accept = page.getByRole('button', { name: /^(Accept invitation|Accepting…)\s?: Santos Clinic 1$/ });
      await accept.focus();
      await page.keyboard.press('Enter');
      await expect(accept).toHaveAttribute('aria-busy', 'true');
      await expect(page.getByText(/You accepted/)).toHaveCount(0);
      release();
      await expect(page.getByText(/You accepted\. You are now clinic staff at Santos Clinic 1\./)).toBeVisible();
      await expect(accept).toHaveCount(0);
      await expect(page.getByRole('heading', { level: 1 })).toBeFocused();

      await page.getByRole('button', { name: /^Decline\s?: Santos Clinic 2$/ }).click();
      await expect(page.getByRole('button', { name: /^Keep invitation\s?: Santos Clinic 2$/ })).toBeFocused();
      await checkPage(page);
      await page.getByRole('button', { name: /^Yes, decline\s?: Santos Clinic 2$/ }).click();
      await expect(page.getByText('You declined the invitation from Santos Clinic 2.')).toBeVisible();
      await expect(page.getByText(/You have no open invitations/)).toBeVisible();
      expect(state.sent).toEqual(['accept 1', 'decline 2']);
      await checkPage(page);
    });

    test('from the account menu: failed read, lost answer, closed invitation, offline', async ({ page, context }) => {
      const state = await mockApi(page, [invitation('1'), invitation('2')]);
      state.broken = true;
      await page.goto('/account');
      await page.getByRole('link', { name: 'Clinic invitations' }).click();
      await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
      await checkPage(page);
      state.broken = false;
      await page.getByRole('button', { name: 'Try again' }).click();
      const accept = page.getByRole('button', { name: /^(Accept invitation|Accepting…)\s?: Santos Clinic 1$/ });
      state.answer = 'lost';
      await accept.click();
      await expect(page.getByText(/We did not get an answer, so we do not know whether the invitation from Santos Clinic 1 was accepted/)).toBeVisible();
      await expect(page.getByText(/You accepted/)).toHaveCount(0);
      await checkPage(page);
      state.answer = 'closed';
      await accept.click();
      await expect(page.getByText('The invitation from Santos Clinic 1 is no longer open. If you accepted it earlier, you are already on the team.')).toBeVisible();
      await expect(accept).toHaveCount(0);
      await context.setOffline(true);
      await expect(page.getByText('You are offline. This may be out of date.')).toBeVisible();
      await expect(page.getByRole('button', { name: /^(Accept invitation|Accepting…)\s?: Santos Clinic 2$/ })).toBeDisabled();
      await checkPage(page);
    });
  });
}

test('a signed-out visit comes back to the invitations after signing in', async ({ page }) => {
  await mockApi(page);
  await page.route(/\/api\/v1\/auth\/me$/, (route) => route.fulfill({ status: 401, headers, json: { success: false, message: 'Unauthenticated.', errors: {}, code: 'UNAUTHENTICATED' } }));
  await page.goto('/account/clinic-invitations');
  await expect(page).toHaveURL(/\/sign-in\?next=%2Faccount%2Fclinic-invitations$/);
});
