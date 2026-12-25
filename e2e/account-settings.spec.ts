import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { aProfile, anAccount, anAppointment, type Data, type Schema } from '../tests/contract';

type Profile = Data<'/patients/me'>;
type Preferences = Data<'/notifications/preferences'>;
type Dependent = Schema<'DependentResource'>;
type Payment = Data<'/payments/latest'>;
type Unread = Data<'/notifications/unread-count'>;

/** Account screens (6W-7): details, devices, phone alerts, family, deletion. The API is mocked. Synthetic data only. */
const headers = { 'Access-Control-Allow-Origin': 'http://localhost:3000', 'Access-Control-Allow-Credentials': 'true' };
const account = anAccount({ id: '01a1ed01-0000-7000-8000-00000000u001', email: 'juan.testpatient@example.test' });
const profile = aProfile({ date_of_birth: '1990-05-17' });
const device = (id: string, extra: Partial<Schema<'DeviceResource'>> = {}): Schema<'DeviceResource'> => ({ id, platform: 'ANDROID', device_name: 'Galaxy test phone', app_version: '1.0.0', last_seen_at: '2026-12-20T01:00:00Z', created_at: '2026-12-01T01:00:00Z', current: false, ...extra });
const child = (first: string): Dependent => ({ id: 'k1', first_name: first, middle_name: null, last_name: 'Testpatient', date_of_birth: '2018-05-17', sex: null, relationship: 'CHILD', authorized_at: '2026-12-01T00:00:00Z' });

async function mockApi(page: Page, options: { signedIn?: boolean; down?: boolean; empty?: boolean } = {}) {
  const state = {
    signedIn: options.signedIn ?? true, down: options.down ?? false, writes: [] as { route: string; body: unknown }[],
    devices: options.empty ? [] : [device('d1'), device('d2', { platform: 'WEB', device_name: null, current: true })],
    family: options.empty ? [] : [child('Ana')],
  };
  await page.context().addCookies([{ name: 'XSRF-TOKEN', value: 'e2e', domain: 'localhost', path: '/' }]);
  await page.route(/\/sanctum\/csrf-cookie$/, (route) => route.fulfill({ status: 204, headers }));
  await page.route(/\/api\/v1\//, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/api/v1', '');
    const method = request.method();
    const ok = <T = never,>(data: NoInfer<T>, status = 200) => route.fulfill({ status, headers, json: { success: true, data, meta: {}, message: null } });
    const no = (status: number, message: string, errors = {}) => route.fulfill({ status, headers, json: { success: false, message, errors, code: 'ERROR' } });
    const body = method === 'GET' || method === 'DELETE' ? null : request.postDataJSON();
    if (method !== 'GET') state.writes.push({ route: `${method} ${path}`, body });
    if (!state.signedIn) return no(401, 'Unauthenticated.');
    if (path === '/auth/me') return ok<Data<'/auth/me'>>(account);
    if (path === '/notifications') return ok<Data<'/notifications'>>([]);
    if (path === '/notifications/unread-count') return ok<Unread>({ unread_count: 0 });
    if (state.down) return no(500, 'Server error.');
    switch (`${method} ${path}`) {
      case 'POST /auth/change-password':
        if (body.current_password !== 'synthetic-pass-1') return no(422, 'Validation failed', { current_password: ['The password is incorrect.'] });
        return ok<Data<'/auth/change-password', 'post'>>({});
      case 'GET /patients/me': return ok<Profile>(profile);
      case 'PATCH /patients/me': return ok<Profile>({ ...profile, ...body });
      case 'GET /auth/devices': return ok<Data<'/auth/devices'>>(state.devices);
      case 'DELETE /auth/devices/d1': state.devices = state.devices.filter((d) => d.id !== 'd1'); return ok<Data<'/auth/devices/{deviceId}', 'delete'>>({});
      case 'GET /notifications/preferences': return ok<Preferences>({ push: { walk_in_doctor_checked_out: true, walk_in_cancelled: true, walk_in_transferred: true } });
      case 'PUT /notifications/preferences': return ok<Preferences>(body);
      case 'GET /patients/me/dependents': return ok<Dependent[]>(state.family);
      case 'POST /patients/me/dependents': state.family = [child('Ana')]; return ok<Dependent>(child('Ana'), 201);
      case 'PATCH /patients/me/dependents/k1': state.family = [child(body.first_name)]; return ok<Dependent>(child(body.first_name));
      case 'DELETE /patients/me/dependents/k1': state.family = []; return ok<Data<'/patients/me/dependents/{dependentId}', 'delete'>>({});
      case 'POST /auth/account/deletion-request':
        if (body.current_password !== 'synthetic-pass-1') return no(422, 'Validation failed', { current_password: ['The password is incorrect.'] });
        state.signedIn = false;
        return ok<Data<'/auth/account/deletion-request', 'post'>>({ deletion_scheduled_for: '2027-01-22T00:00:00Z' }, 202);
      default: return no(404, 'Not found.');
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

const PAGES = [
  ['/account/profile', 'Edit your details'],
  ['/account/devices', 'Signed-in devices'],
  ['/account/phone-alerts', 'Phone alerts'],
  ['/account/family', 'Family members'],
  ['/account/delete', 'Delete your account'],
  ['/account/password', 'Change your password'],
  ['/account/contact', 'Your email address'],
] as const;

for (const [path] of PAGES) {
  test(`${path} sends a signed-out visitor to sign in`, async ({ page }) => {
    await mockApi(page, { signedIn: false });
    await page.goto(path);
    // The first visit to a page waits for the dev server to compile it.
    await expect(page).toHaveURL(new RegExp('/sign-in\\?next='), { timeout: 15_000 });
  });
}

for (const [path, heading] of PAGES.slice(0, 4)) {
  test(`${path} says when it cannot load`, async ({ page }) => {
    await mockApi(page, { down: true });
    await page.goto(path);
    await expect(page.getByText('Something went wrong on our side. Please try again.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
    await checkPage(page, heading);
  });
}

test('edit details by keyboard', async ({ page }) => {
  const api = await mockApi(page);
  await page.goto('/account');
  await page.getByRole('link', { name: 'Edit your details' }).click();
  await expect(page.getByLabel('First name')).toHaveValue('Juan');
  await checkPage(page, 'Edit your details');
  await page.getByLabel('City or municipality').fill('Makati');
  await page.getByRole('button', { name: 'Save changes' }).press('Enter');
  await expect(page.getByLabel('House number and street')).toBeFocused();
  await checkPage(page, 'Edit your details');
  await page.getByLabel('House number and street').fill('1 Test Street');
  await page.getByRole('button', { name: 'Save changes' }).press('Enter');
  await expect(page.getByText('Your details were saved.')).toBeVisible();
  expect(api.writes).toHaveLength(1);
});

test('change the password by keyboard', async ({ page }) => {
  await mockApi(page);
  await page.goto('/account');
  await page.getByRole('link', { name: 'Change password' }).click();
  await checkPage(page, 'Change your password');
  await page.getByLabel('Current password').fill('wrong-pass-1');
  await page.getByLabel('New password', { exact: true }).fill('synthetic-pass-2');
  await page.getByLabel('Confirm new password').fill('synthetic-pass-2');
  await page.getByRole('button', { name: 'Change password' }).press('Enter');
  await expect(page.getByLabel('Current password')).toBeFocused();
  await checkPage(page, 'Change your password');
  await page.getByLabel('Current password').fill('synthetic-pass-1');
  await page.getByRole('button', { name: 'Change password' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Your password was changed' })).toBeFocused();
  await checkPage(page, 'Your password was changed');
});

test('a lost answer to the deletion request is looked up', async ({ page }) => {
  await mockApi(page);
  await page.route('**/api/v1/auth/account/deletion-request', (route) => (route.request().method() === 'POST' ? route.abort() : route.fallback()));
  await page.route('**/api/v1/auth/account/deletion-status', (route) => route.fulfill(json<Data<'/auth/account/deletion-status', 'post'>>({ received: true, deletion_scheduled_for: '2027-01-22T00:00:00Z' })));
  await page.goto('/account/delete');
  await page.getByLabel(/I understand/).check();
  await page.getByLabel('Password').fill('synthetic-pass-1');
  await page.getByRole('button', { name: 'Delete my account' }).click();
  await expect(page.getByText(/scheduled for deletion on .*Jan 22, 2027/)).toBeVisible();
});

test('see devices and sign one out', async ({ page }) => {
  await mockApi(page);
  await page.goto('/account/devices');
  await expect(page.getByRole('heading', { name: 'Galaxy test phone' })).toBeVisible();
  await checkPage(page, 'Signed-in devices');
  await page.getByRole('button', { name: /^Sign out this device/ }).press('Enter');
  await expect(page.getByRole('button', { name: 'Yes, sign it out' })).toBeFocused();
  await checkPage(page, 'Signed-in devices');
  await page.keyboard.press('Enter');
  await expect(page.getByText('That device was signed out.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Galaxy test phone' })).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
});

test('change a phone alert', async ({ page }) => {
  const api = await mockApi(page);
  await page.goto('/account/phone-alerts');
  await page.getByLabel('Your walk-in place was cancelled').press('Space');
  await checkPage(page, 'Phone alerts');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Your settings were saved.')).toBeVisible();
  expect(api.writes[0].body).toEqual({ push: { walk_in_doctor_checked_out: true, walk_in_cancelled: false, walk_in_transferred: true } });
});

test('add, edit and remove a family member', async ({ page }) => {
  await mockApi(page, { empty: true });
  await page.goto('/account/family');
  await expect(page.getByText('You have not added any family members yet.')).toBeVisible();
  await page.getByRole('button', { name: 'Add a family member' }).click();
  await page.getByRole('button', { name: 'Add family member', exact: true }).click();
  await expect(page.getByLabel('First name')).toBeFocused();
  await checkPage(page, 'Family members');
  await page.getByLabel('First name').fill('Ana');
  await page.getByLabel('Last name').fill('Testpatient');
  await page.getByLabel('Date of birth').fill('2018-05-17');
  await page.getByLabel('Relationship to you').selectOption('CHILD');
  await page.getByLabel(/I am this person/).check();
  await page.getByRole('button', { name: 'Add family member', exact: true }).click();
  await expect(page.getByText('Ana Testpatient was added.')).toBeVisible();
  await page.getByRole('button', { name: /^Edit/ }).click();
  await page.getByLabel('First name').fill('Anna');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('heading', { name: 'Anna Testpatient' })).toBeVisible();
  await page.getByRole('button', { name: /^Remove/ }).click();
  await checkPage(page, 'Family members');
  await page.getByRole('button', { name: 'Yes, remove' }).click();
  await expect(page.getByText('You have not added any family members yet.')).toBeVisible();
});

test('ask to delete the account: password again, then signed out with the date', async ({ page }) => {
  await mockApi(page);
  await page.goto('/account');
  await page.getByRole('link', { name: 'Delete my account' }).click();
  await page.getByLabel(/I understand/).check();
  await page.getByLabel('Password').fill('wrong-pass-1');
  await page.getByRole('button', { name: 'Delete my account' }).click();
  await expect(page.getByText('The password is incorrect.')).toBeVisible();
  await checkPage(page, 'Delete your account');
  await page.getByLabel('Password').fill('synthetic-pass-1');
  await page.getByRole('button', { name: 'Delete my account' }).press('Enter');
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByText(/scheduled for deletion on .*Jan 22, 2027/)).toBeVisible();
});

const visit = anAppointment();
const payment: Payment = {
  id: 'pay1', payable_type: 'APPOINTMENT', payable_id: 'a1', method: 'GCASH', amount: { amount: 65000, currency: 'PHP' }, status: 'PENDING', appointment_status: 'PENDING_PAYMENT',
  under_review: false, can_start_payment: false, cancel_requested: false, expires_at: '2027-01-05T00:30:00Z', paid_at: null, refund: null, next_action: null,
};
const json = <T = never,>(data: NoInfer<T>, status = 200) => ({ status, headers, json: { success: true, data, meta: {}, message: null } });

test('change the email address: password, code, done', async ({ page }) => {
  const api = await mockApi(page);
  await page.route(/\/api\/v1\/auth\/(contact|contact\/otp|otp\/verify)$/, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/contact/otp')) return route.fulfill(json<Data<'/auth/contact/otp', 'post'>>({ challenge_id: 'ch1', channel: 'EMAIL', destination_masked: 'n***@example.test', expires_at: '2027-01-01T00:10:00Z' }, 202));
    return route.fulfill(path.endsWith('/verify') ? json<Data<'/auth/otp/verify', 'post'>>({ verification_token: 't'.repeat(64), expires_in_minutes: 10 }) : json<Data<'/auth/contact', 'put'>>(account));
  });
  await page.goto('/account');
  await page.getByRole('link', { name: 'Change email address' }).click();
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page.getByLabel('New email address')).toBeFocused();
  await checkPage(page, 'Your email address');
  await page.getByLabel('New email address').fill('new@example.test');
  await page.getByLabel('Password').fill('synthetic-pass-1');
  await page.getByRole('button', { name: 'Send code' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Step 2 of 2: Enter your code' })).toBeFocused();
  await checkPage(page, 'Your email address');
  await page.getByLabel('6-digit code').fill('123456');
  await page.getByRole('button', { name: 'Save new email address' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Your email address was changed' })).toBeFocused();
  await checkPage(page, 'Your email address');
  expect(api.writes).toHaveLength(0);
});

test('the mobile number form is its own page view', async ({ page }) => {
  await mockApi(page);
  await page.goto('/account/contact?kind=mobile');
  await expect(page.getByLabel('New mobile number')).toBeVisible();
  await checkPage(page, 'Your mobile number');
});

test('payment return: signed out, nothing from the address is believed, and sign-in comes back here', async ({ page }) => {
  await mockApi(page, { signedIn: false });
  await page.goto('/payments/return?status=paid');
  await expect(page.getByText(/does not show whether the payment went through/)).toBeVisible({ timeout: 15_000 });
  await checkPage(page, 'Your payment');
  await expect(page.getByRole('link', { name: 'Sign in', exact: true }).last()).toHaveAttribute('href', '/sign-in?next=%2Fpayments%2Freturn');
});

const latest = /\/api\/v1\/payments\/latest$/;
const theVisit = /\/api\/v1\/appointments\/[^/]+$/;

test('payment return: shows the server’s latest payment, then says none was found', async ({ page }) => {
  await mockApi(page);
  let found = true;
  await page.route(latest, (route) => route.fulfill(found ? json<Payment>({ ...payment, payable_id: visit.id }) : { status: 404, headers, json: { success: false, message: 'No payment has been started.', code: 'NOT_FOUND' } }));
  await page.route(theVisit, (route) => route.fulfill(json<Data<'/appointments/{id}'>>(visit)));
  await page.goto('/payments/return?status=paid');
  await expect(page.getByText('Your GCash payment of ₱650.00 is not confirmed yet. If you have paid, do not pay again.')).toBeVisible({ timeout: 15_000 });
  await checkPage(page, 'Your payment');
  found = false;
  await page.getByRole('button', { name: 'Check again' }).press('Enter');
  await expect(page.getByText(/We found no payment\. If you paid from another account/)).toBeVisible();
  await expect(page.getByText(/Only your latest payment is shown here/)).toBeVisible();
  await checkPage(page, 'Your payment');
});

test('payment return: money for a cancelled payment is being returned and the visit is not confirmed', async ({ page }) => {
  await mockApi(page);
  const refund: NonNullable<Payment['refund']> = { status: 'PROCESSING', reason_code: 'PAYMENT_CANCELLED_BY_PAYER', amount: payment.amount };
  await page.route(latest, (route) => route.fulfill(json<Payment>({ ...payment, status: 'PAID', payable_id: visit.id, refund })));
  await page.route(theVisit, (route) => route.fulfill(json<Data<'/appointments/{id}'>>(visit)));
  await page.goto('/payments/return');
  await expect(page.getByText(/This payment had been cancelled\. It is being returned in full\. Your visit is not confirmed\./)).toBeVisible({ timeout: 15_000 });
  await checkPage(page, 'Your payment');
});

test('payment return says when it cannot load', async ({ page }) => {
  await mockApi(page, { down: true });
  await page.goto('/payments/return');
  await expect(page.getByText(/Do not pay again until you can see your payment/)).toBeVisible({ timeout: 15_000 });
  await checkPage(page, 'Your payment');
});

const toldChanged = (page: Page) => page.evaluate(() => { new BroadcastChannel('mediconnect-session').postMessage('changed'); });
const openProfile = async (page: Page) => {
  const api = await mockApi(page);
  await page.goto('/account/profile');
  await expect(page.getByLabel('First name')).toHaveValue('Juan', { timeout: 15_000 });
  return api;
};

test('another window changing who is signed in covers the form; the same person gets it back', async ({ page }) => {
  await openProfile(page);
  await page.getByLabel('First name').fill('Half typed');
  const me = /\/api\/v1\/auth\/me$/;
  await page.route(me, (route) => route.fulfill({ status: 503, headers, json: { success: false, message: 'down' } }));
  await toldChanged(page);
  await expect(page.getByText(/We could not check who is signed in/)).toBeVisible();
  await expect(page.getByLabel('First name')).toBeHidden();
  await checkPage(page, 'Checking your sign-in');
  await page.unroute(me);
  await page.getByRole('button', { name: 'Try again' }).press('Enter');
  await expect(page.getByLabel('First name')).toHaveValue('Half typed');
});

test('a save names the account, and 409 ACCOUNT_CHANGED shows the next person their own page', async ({ page }) => {
  await openProfile(page);
  const sent: (string | undefined)[] = [];
  await page.route(/\/api\/v1\/patients\/me$/, (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    sent.push(route.request().headers()['x-account-id']);
    return route.fulfill({ status: 409, headers, json: { success: false, message: 'Refused.', code: 'ACCOUNT_CHANGED' } });
  });
  await page.route(/\/api\/v1\/auth\/me$/, (route) => route.fulfill(json<Data<'/auth/me'>>({ ...account, id: '01a1ed01-0000-7000-8000-00000000u002' })));
  await page.getByLabel('House number and street').fill('1 Test Street');
  await page.getByLabel('City or municipality').fill('Makati');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByLabel('City or municipality')).toHaveValue('');
  await expect(page.getByText('Your details were saved.')).toHaveCount(0);
  expect(sent).toEqual([account.id]);
});
