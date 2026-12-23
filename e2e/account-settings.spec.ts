import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

/** Account screens (6W-7): details, devices, phone alerts, family, deletion. The API is mocked. Synthetic data only. */
const headers = { 'Access-Control-Allow-Origin': 'http://localhost:3000', 'Access-Control-Allow-Credentials': 'true' };
const account = { id: '01a1ed01-0000-7000-8000-00000000u001', email: 'juan.testpatient@example.test', mobile_masked: null, email_verified: true, mobile_verified: false, status: 'ACTIVE', locale: 'en', roles: ['PATIENT'], profile: { first_name: 'Juan', middle_name: null, last_name: 'Testpatient' } };
const profile = { id: 'p1', first_name: 'Juan', middle_name: null, last_name: 'Testpatient', date_of_birth: '1990-05-17', sex: null, preferred_language: 'en', emergency_contact: null, address: null };
const device = (id: string, extra: object = {}) => ({ id, platform: 'ANDROID', device_name: 'Galaxy test phone', app_version: '1.0.0', last_seen_at: '2026-12-20T01:00:00Z', created_at: '2026-12-01T01:00:00Z', current: false, ...extra });
const child = (first: string) => ({ id: 'k1', first_name: first, middle_name: null, last_name: 'Testpatient', date_of_birth: '2018-05-17', sex: null, relationship: 'CHILD', authorized_at: '2026-12-01T00:00:00Z' });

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
    const ok = (data: unknown, status = 200) => route.fulfill({ status, headers, json: { success: true, data, meta: {}, message: null } });
    const no = (status: number, message: string, errors = {}) => route.fulfill({ status, headers, json: { success: false, message, errors, code: 'ERROR' } });
    const body = method === 'GET' || method === 'DELETE' ? null : request.postDataJSON();
    if (method !== 'GET') state.writes.push({ route: `${method} ${path}`, body });
    if (!state.signedIn) return no(401, 'Unauthenticated.');
    if (path === '/auth/me') return ok(account);
    if (path === '/notifications') return ok([]);
    if (state.down) return no(500, 'Server error.');
    switch (`${method} ${path}`) {
      case 'GET /patients/me': return ok(profile);
      case 'PATCH /patients/me': return ok({ ...profile, ...body });
      case 'GET /auth/devices': return ok(state.devices);
      case 'DELETE /auth/devices/d1': state.devices = state.devices.filter((d) => d.id !== 'd1'); return ok(null);
      case 'GET /notifications/preferences': return ok({ push: { walk_in_doctor_checked_out: true, walk_in_cancelled: true, walk_in_transferred: true } });
      case 'PUT /notifications/preferences': return ok(body);
      case 'GET /patients/me/dependents': return ok(state.family);
      case 'POST /patients/me/dependents': state.family = [child('Ana')]; return ok(child('Ana'), 201);
      case 'PATCH /patients/me/dependents/k1': state.family = [child(body.first_name)]; return ok(child(body.first_name));
      case 'DELETE /patients/me/dependents/k1': state.family = []; return ok(null);
      case 'POST /auth/account/deletion-request':
        if (body.current_password !== 'synthetic-pass-1') return no(422, 'Validation failed', { current_password: ['The password is incorrect.'] });
        state.signedIn = false;
        return ok({ deletion_scheduled_for: '2027-01-22T00:00:00Z' }, 202);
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
