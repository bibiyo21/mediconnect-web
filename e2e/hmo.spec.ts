import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

/** HMO cards, coverage, accepted HMOs and the search filter. The browser's API calls are mocked. Synthetic data only. */
const DOCTOR = '01a1ed01-0000-7000-8000-00000000d001'; // served by e2e/mock-api.mjs
const HMO = '01a1ed01-0000-7000-8000-0000000000b1';
const APPOINTMENT = '01a1ed01-0000-7000-8000-0000000000a1';
const LONG = 'Maximilianaconcepcionbartholomeavillavicenciomontenegro';
const headers = { 'Access-Control-Allow-Origin': 'http://localhost:3000', 'Access-Control-Allow-Credentials': 'true' };
const soon = new Date(Date.now() + 3 * 86400_000).toISOString();

async function mockAccount(page: Page) {
  await page.context().addCookies([{ name: 'XSRF-TOKEN', value: 'e2e-csrf-token', domain: 'localhost', path: '/' }]);
  await page.route(/\/sanctum\/csrf-cookie$/, (route) => route.fulfill({ status: 204, headers }));
  await page.route(/:3999\/api\/v1\/(auth|patients|appointments|hmos)/, (route) => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
    const data: Record<string, unknown> = {
      '/auth/me': { id: 'u1', email: 'juan.testpatient@example.test' },
      '/patients/me': { id: 'p1' },
      '/patients/me/dependents': [],
      '/patients/me/hmo-memberships': [{ id: 'card1', patient_profile_id: 'p1', hmo: { id: HMO, name: LONG, listed: true }, submission: null, plan: null, membership_number_masked: '••••4321', member_name: LONG, valid_from: null, valid_until: null, expired: false }],
      [`/appointments/${APPOINTMENT}`]: { id: APPOINTMENT, reference_code: 'MCTEST2345', status: 'CONFIRMED', consultation_type: 'IN_PERSON', starts_at: soon, ends_at: soon, timezone: 'Asia/Manila', patient: { id: 'p1', first_name: LONG, last_name: LONG }, doctor: { id: DOCTOR, display_name: LONG }, location: null, service: { id: 'sv1', name: LONG }, payer_type: 'HMO', fee: { amount: 70000, currency: 'PHP' }, hold_expires_at: null, needs_rescheduling: false, history: [], reschedule_proposal: null, allowed_actions: ['cancel'], doctor_service_mode_id: 'm1', coverage: { id: 'cov1', status: 'REJECTED', loa_required: false, checked_at: soon, self_pay_consented: false } },
    };
    return route.fulfill({ status: path in data ? 200 : 404, headers, json: { success: path in data, data: data[path] ?? null, meta: {}, message: null } });
  });
}

/** Opens the booking page and holds the one time listed. */
async function mockBooking(page: Page) {
  await page.route(/:3999\/api\/v1\/availability\/holds$/, (route) =>
    route.fulfill({ status: 201, headers, json: { success: true, data: { reservation_id: 'r1', slot_id: 's1', starts_at: soon, ends_at: soon, expires_at: soon }, meta: {}, message: null } }));
  await page.route(/:3999\/api\/v1\/doctors\/[^/]+\/availability/, (route) =>
    route.fulfill({ status: 200, headers, json: { success: true, data: [{ slot_id: 's1', starts_at: soon, ends_at: soon, local_date: soon.slice(0, 10), timezone: 'Asia/Manila', clinic_location_id: null, doctor_service_id: 'sv1', service_name: LONG, consultation_type: 'IN_PERSON', doctor_service_mode_id: 'm1' }], meta: {}, message: null } }));
  await page.goto(`/book/${DOCTOR}`);
  await page.getByRole('button', { name: /^\d{1,2}:\d{2}/ }).first().click();
  await page.getByRole('button', { name: 'Hold this time' }).click();
}

async function check(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(results.violations).toEqual([]);
}

test('an HMO the regulator does not list is shown with a warning and cannot be chosen for a booking', async ({ page }) => {
  await mockAccount(page);
  await page.route(/:3999\/api\/v1\/patients\/me\/hmo-memberships/, (route) =>
    route.fulfill({ status: 200, headers, json: { success: true, data: [{ id: 'card1', patient_profile_id: 'p1', hmo: { id: HMO, name: LONG, listed: true, regulator_not_listed: true }, submission: null, plan: null, membership_number_masked: '••••4321', member_name: LONG, valid_from: null, valid_until: null, expired: false }], meta: {}, message: null } }));
  await page.goto('/account/hmo-cards');
  await expect(page.getByText('The official regulator does not list this HMO', { exact: false })).toBeVisible();
  await check(page);
});

test('booking: a card whose HMO the regulator does not list is named and cannot be chosen', async ({ page }) => {
  await mockAccount(page);
  await page.route(/:3999\/api\/v1\/patients\/me\/hmo-memberships/, (route) =>
    route.fulfill({ status: 200, headers, json: { success: true, data: [{ id: 'card1', patient_profile_id: 'p1', hmo: { id: HMO, name: LONG, listed: true, regulator_not_listed: true }, submission: null, plan: null, membership_number_masked: '••••4321', member_name: LONG, valid_from: null, valid_until: null, expired: false }], meta: {}, message: null } }));
  await mockBooking(page);
  await page.getByRole('radio', { name: 'Use an HMO card' }).check();
  await expect(page.getByText('cannot be used: the official regulator does not list', { exact: false })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'HMO card' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Book this time' })).toBeDisabled();
  await check(page);
});

test('HMO cards: list, add form and labels', async ({ page }) => {
  await mockAccount(page);
  await page.goto('/account/hmo-cards');
  await expect(page.getByText('Card ••••4321')).toBeVisible();
  await page.getByRole('button', { name: 'Add a card' }).click();
  await expect(page.getByLabel('Card number')).toBeVisible();
  await page.getByRole('button', { name: 'My HMO is not listed' }).click();
  await expect(page.getByLabel('HMO name, as written on your card')).toBeFocused();
  await page.getByLabel(/Relationship/).selectOption('CHILD');
  await expect(page.getByLabel(/Principal member/)).toBeHidden(); // no HMO chosen yet
  await check(page);
});

test('booking: the HMO payment step', async ({ page }) => {
  await mockAccount(page);
  await mockBooking(page);
  await page.getByRole('radio', { name: 'Use an HMO card' }).check();
  await expect(page.getByRole('combobox', { name: 'HMO card' })).toBeVisible();
  await check(page);
});

test('appointment with a rejected coverage check keeps the visit and offers self-pay', async ({ page }) => {
  await mockAccount(page);
  await page.goto(`/account/appointments/${APPOINTMENT}`);
  await expect(page.getByRole('heading', { name: 'HMO coverage: Not covered' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Pay the fee myself' })).toBeVisible();
  await check(page);
});

test('a completed HMO visit shows what the clinic recorded that the patient paid', async ({ page }) => {
  await mockAccount(page);
  await page.route(new RegExp(`:3999/api/v1/appointments/${APPOINTMENT}$`), (route) => route.fulfill({ status: 200, headers, json: { success: true, meta: {}, message: null, data: {
    id: APPOINTMENT, reference_code: 'MCTEST2345', status: 'COMPLETED', consultation_type: 'IN_PERSON', starts_at: '2026-12-22T01:00:00Z', ends_at: '2026-12-22T01:20:00Z', timezone: 'Asia/Manila',
    patient: { id: 'p1', first_name: LONG, last_name: LONG }, doctor: { id: DOCTOR, display_name: LONG }, location: null, service: { id: 'sv1', name: LONG }, payer_type: 'HMO', fee: { amount: 70000, currency: 'PHP' },
    hold_expires_at: null, needs_rescheduling: false, history: [], reschedule_proposal: null, allowed_actions: [], doctor_service_mode_id: 'm1',
    coverage: { id: 'cov1', status: 'REJECTED', loa_required: false, checked_at: null, self_pay_consented: true, blocking_reason: null },
    clinic_payment: { amount_collected: 52000, currency: 'PHP', recorded_at: '2026-12-22T03:00:00Z' },
  } } }));
  await page.goto(`/account/appointments/${APPOINTMENT}`);
  await expect(page.getByText('The clinic recorded that you paid ₱520.00 on Tue, Dec 22, 2026.', { exact: false })).toBeVisible();
  await expect(page.getByText('This is not an official receipt.', { exact: false })).toBeVisible();
  await check(page);
});

test('doctor profile lists accepted HMOs and search can filter by one', async ({ page }) => {
  await page.goto(`/doctors/${DOCTOR}`);
  await expect(page.getByRole('heading', { name: 'HMOs this doctor accepts' })).toBeVisible();
  await check(page);
  await page.goto('/search');
  await page.getByRole('combobox', { name: 'HMO', exact: true }).selectOption(HMO);
  await expect(page).toHaveURL(new RegExp(`hmo=${HMO}`));
  await expect(page.getByRole('button', { name: 'Remove HMO filter' })).toBeVisible();
  await check(page);
});
