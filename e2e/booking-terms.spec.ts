import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { anAccount, anAppointment, type Data, type Schema } from '../tests/contract';

/** Booking fees: terms, how to pay and the visit screens. The browser's API calls are mocked. Synthetic data only. */
const DOCTOR = '01a1ed01-0000-7000-8000-00000000d001'; // served by e2e/mock-api.mts for the server-rendered parts
const SLOT = '01a1ed01-0000-7000-8000-0000000005a1';
const VISIT = '01a1ed01-0000-7000-8000-0000000000a1';
const headers = { 'Access-Control-Allow-Origin': 'http://localhost:3000', 'Access-Control-Allow-Credentials': 'true' };
const day = new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10);
const startsAt = `${day}T01:00:00Z`;
const php = (amount: number) => ({ amount, currency: 'PHP' });
const slot: Schema<'AvailabilitySlotResource'> = { slot_id: SLOT, starts_at: startsAt, ends_at: `${day}T01:20:00Z`, local_date: day, timezone: 'Asia/Manila', clinic_location_id: 'l1', doctor_service_id: 'sv1', service_name: 'Consultation', consultation_type: 'IN_PERSON', doctor_service_mode_id: 'm1' };
const terms = (over: Partial<Schema<'HoldTermsResource'>> = {}): Schema<'HoldTermsResource'> => ({
  reservation_id: 'r1', payer_type: 'SELF_PAY', terms_hash: 'hash-1', consultation_fee: php(100000), reservation_fee: php(10000), reservation_fee_deductible: true,
  follow_up_reduction: php(10000), total_due: php(100000), approval_mode: 'AUTO', hold_expires_at: `${day}T00:00:00Z`,
  payment_options: [
    { choice: 'RESERVATION_FEE', online_due: php(10000), at_clinic_due: php(90000) },
    { choice: 'FULL_ONLINE', online_due: php(100000), at_clinic_due: php(0) },
  ],
  cancellation: { rule: 'DEADLINE', free_cancellation_hours: 24, free_cancel_until: startsAt, kept_after_deadline: php(10000) },
  no_show: { late_grace_minutes: 15, refund_percent: 0, kept: php(10000) }, ...over,
});

async function mockApi(page: Page, options: { changed?: boolean; lateTerms?: boolean; visit?: Partial<Data<'/appointments/{id}'>>; holdGate?: Promise<void>; terms?: Partial<Schema<'HoldTermsResource'>>; payment?: Data<'/appointments/{id}/payment'> } = {}) {
  const state = { bodies: [] as unknown[], holds: [] as unknown[], reads: 0 };
  await page.context().addCookies([{ name: 'XSRF-TOKEN', value: 'e2e-csrf-token', domain: 'localhost', path: '/' }]);
  await page.route(/\/sanctum\/csrf-cookie$/, (route) => route.fulfill({ status: 204, headers }));
  await page.route(/:3999\/api\/v1\//, async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: { ...headers, 'Access-Control-Allow-Headers': 'Accept, Content-Type, X-XSRF-TOKEN, Idempotency-Key, X-Account-Id', 'Access-Control-Allow-Methods': 'GET, POST, DELETE' } });
    }
    const path = new URL(request.url()).pathname.replace('/api/v1', '');
    const ok = <T = never,>(data: NoInfer<T>, status = 200) => route.fulfill({ status, headers, json: { success: true, data, meta: {}, message: null } });
    const fail = (status: number, code: string, reason_code?: string) => route.fulfill({ status, headers, json: { success: false, code, message: 'Refused.', errors: {}, reason_code } });
    switch (`${request.method()} ${path}`) {
      case 'GET /auth/me':
        return ok<Data<'/auth/me'>>(anAccount());
      case `GET /doctors/${DOCTOR}/availability`:
        return ok<Data<'/doctors/{doctorId}/availability'>>([slot]);
      case 'GET /appointments':
        return ok<Data<'/appointments'>>([]);
      case 'GET /patients/me/dependents':
        return ok<Data<'/patients/me/dependents'>>(options.holdGate ? [{ id: 'dep1', first_name: 'Mia', middle_name: null, last_name: 'Testpatient', date_of_birth: null, sex: null, relationship: 'CHILD', authorized_at: null }] : []);
      case 'POST /availability/holds':
        state.holds.push(request.postDataJSON());
        await options.holdGate;
        return ok<Data<'/availability/holds', 'post'>>({ reservation_id: 'r1', slot_id: SLOT, starts_at: startsAt, ends_at: slot.ends_at, expires_at: new Date(Date.now() + 600_000).toISOString() }, 201);
      case 'GET /availability/holds/r1/terms':
        // No terms at first: the clinic set its rules after the time was held.
        if (options.lateTerms && state.reads++ === 0) return fail(404, 'NOT_FOUND');
        return ok<Schema<'HoldTermsResource'>>(options.changed && state.reads++ > 0 ? terms({ terms_hash: 'hash-2', consultation_fee: php(120000), total_due: php(120000) }) : terms(options.terms));
      case 'POST /appointments':
        state.bodies.push(request.postDataJSON());
        if (options.changed && state.bodies.length === 1) return fail(409, 'INVALID_STATE_TRANSITION', 'terms_changed');
        if (options.lateTerms && state.bodies.length === 1) return fail(409, 'INVALID_STATE_TRANSITION', 'update_required');
        return ok<Data<'/appointments', 'post'>>(anAppointment({ status: 'PENDING_PAYMENT', hold_expires_at: new Date(Date.now() + 600_000).toISOString(), due_at_clinic: php(90000), paid_online: php(0), due_online: php(10000) }), 201);
      case `GET /appointments/${VISIT}`:
        return ok<Data<'/appointments/{id}'>>(anAppointment(options.visit));
      case 'GET /appointments/a1/payment': // the id inside the visit's own answer
        return options.payment ? ok<Data<'/appointments/{id}/payment'>>(options.payment) : fail(404, 'NOT_FOUND');
      default:
        return fail(404, 'NOT_FOUND');
    }
  });
  return state;
}

/** At the project's width and at 320 px: nothing scrolls sideways, and the axe scan passes. */
async function checkPage(page: Page) {
  const size = page.viewportSize()!;
  for (const width of [size.width, 320]) {
    await page.setViewportSize({ width, height: size.height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  }
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  await page.setViewportSize(size);
}

const toReview = async (page: Page) => {
  await page.goto(`/book/${DOCTOR}?slot=${SLOT}`);
  await page.getByRole('button', { name: 'Hold this time' }).click();
  await expect(page.getByRole('heading', { name: 'Price and terms' })).toBeVisible();
};

test('terms, a required choice made by keyboard, and what is still to pay', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const api = await mockApi(page);
  await toReview(page);
  await expect(page.getByText('Follow-up visit: the reservation fee is ₱100.00 lower, because our records show an earlier completed visit.')).toBeVisible();
  await page.getByRole('button', { name: 'Reserve this time' }).press('Enter');
  await expect(page.getByText('Choose how to pay.')).toBeVisible();
  await expect(page.getByRole('radio', { name: /Pay the reservation fee:/ })).toBeFocused();
  await checkPage(page);
  await page.getByRole('radio', { name: /Pay the reservation fee:/ }).press('Space');
  await checkPage(page);
  await page.getByRole('button', { name: 'Reserve this time' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Waiting for payment (not confirmed)' })).toBeFocused();
  await expect(page.getByText('Still to pay online')).toBeVisible();
  await expect(page.getByText('₱900.00')).toBeVisible();
  expect(api.bodies).toEqual([{ reservation_id: 'r1', payer_type: 'SELF_PAY', accepted_terms: 'hash-1', payment_choice: 'RESERVATION_FEE' }]);
  await checkPage(page);
});

test('changed terms are shown and asked again before anything is booked', async ({ page }) => {
  const api = await mockApi(page, { changed: true });
  await toReview(page);
  await page.getByRole('radio', { name: /Pay everything online/ }).check();
  await page.getByRole('button', { name: 'Reserve this time' }).click();
  await expect(page.getByText('Consultation fee: was ₱1,000.00, now ₱1,200.00')).toBeVisible();
  expect(api.bodies).toHaveLength(1);
  await checkPage(page);
});

test('a declined visit says so, without a payment or a refund', async ({ page }) => {
  await mockApi(page, { visit: { status: 'CANCELLED', cancellation_reason: 'BOOKING_DECLINED', cancelled_by_party: 'CLINIC', due_at_clinic: php(0) } });
  await page.goto(`/account/appointments/${VISIT}`);
  await expect(page.getByText('The clinic declined this request.', { exact: false })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/refund/i)).toHaveCount(0);
  await checkPage(page);
});

test('the person and time stay locked while a slow hold is asked for, and the check screen shows what was held', async ({ page }) => {
  let release = () => {};
  const api = await mockApi(page, { holdGate: new Promise<void>((resolve) => { release = resolve; }) });
  await page.goto(`/book/${DOCTOR}?slot=${SLOT}`);
  const person = page.getByLabel('Who is the visit for?');
  await expect(person.locator('option')).toHaveCount(2);
  await page.getByRole('button', { name: 'Hold this time' }).press('Enter');
  await expect(page.getByRole('button', { name: 'Holding…' })).toBeVisible();
  await expect(person).toBeDisabled();
  await expect(page.getByLabel('Date')).toBeDisabled();
  await expect(page.locator('button.slot').first()).toBeDisabled();
  // A keyboard user cannot get to the choices.
  await person.focus();
  await expect(person).not.toBeFocused();
  await checkPage(page);
  release();
  await expect(page.getByRole('heading', { name: 'Check and book' })).toBeFocused();
  await expect(page.locator('dt:text-is("Patient") + dd')).toHaveText('Myself');
  expect(api.holds).toEqual([{ slot_id: SLOT }]);
});

const paid = { paid_online: php(10000), due_online: php(0), due_at_clinic: php(90000) };
const payment = (over: Partial<Data<'/appointments/{id}/payment'>> = {}): Data<'/appointments/{id}/payment'> => ({
  id: 'pay1', payable_type: 'APPOINTMENT', payable_id: VISIT, method: 'GCASH', amount: php(10000), status: 'PAID', appointment_status: 'PENDING_CONFIRMATION', under_review: false,
  can_start_payment: false, cancel_requested: false, expires_at: startsAt, paid_at: startsAt, next_action: null, refund: null, ...over,
});

test('a clinic that approves by hand, paid online: what is said before booking', async ({ page }) => {
  const byHand = { approval_mode: 'MANUAL' as const };
  await mockApi(page, { terms: { approval_mode: 'MANUAL', payment_options: [
    { choice: 'RESERVATION_FEE', online_due: php(10000), at_clinic_due: php(90000), ...byHand },
    { choice: 'FULL_ONLINE', online_due: php(100000), at_clinic_due: php(0), ...byHand },
  ] } });
  await toReview(page);
  await expect(page.getByText('First you pay online. Then the clinic must approve your request', { exact: false })).toBeVisible();
  await expect(page.getByText('If you cancel before the clinic answers, all the money you paid is returned.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reserve this time' })).toBeEnabled();
  await checkPage(page);
});

test('a paid request that waits, and cancelling it by keyboard', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await mockApi(page, { payment: payment(), visit: { status: 'PENDING_CONFIRMATION', confirm_by: startsAt, allowed_actions: ['cancel'], ...paid, cancellation_preview: { refund_eligibility: 'FULL', refund_request_amount: php(10000), free_cancel_until: startsAt, refund_by_itself: true } } });
  await page.goto(`/account/appointments/${VISIT}`);
  await expect(page.getByText('We received your payment. Your visit is not confirmed yet.', { exact: false })).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Cancel appointment' }).press('Enter');
  await expect(page.getByText('Cancelling returns all the money you paid: ₱100.00.')).toBeVisible();
  await expect(page.getByLabel('Reason')).toBeFocused();
  await checkPage(page);
});

test('a paid request that ended, and a waived fee', async ({ page }) => {
  await mockApi(page, { payment: payment({ appointment_status: 'EXPIRED', refund: { status: 'APPROVED', amount: php(10000), reason_code: 'BOOKING_NOT_APPROVED' } }), visit: { status: 'EXPIRED', expiry_reason: 'PAYMENT_TOO_LATE_FOR_CLINIC', ...paid, due_at_clinic: php(0) } });
  await page.goto(`/account/appointments/${VISIT}`);
  await expect(page.getByText('Your payment came too late for the clinic to answer before the visit, so this request ended. You do not have a visit. The money you paid is being returned.', { exact: false })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('dt:text-is("Status") + dd')).toHaveText('Paid too late');
  await expect(page.getByText('A refund of ₱100.00 is recorded but not completed yet.', { exact: false })).toBeVisible();
  await expect(page.getByText('The reserved time has ended.', { exact: false })).toHaveCount(0);
  await checkPage(page);
  await mockApi(page, { visit: { status: 'CONFIRMED', reservation_fee_waived_by_clinic: true, due_at_clinic: php(100000) } });
  await page.reload();
  await expect(page.getByText('The clinic waived the reservation fee. You pay at the clinic.')).toBeVisible({ timeout: 15_000 });
  await checkPage(page);
});

const unpaidByHand: Partial<Data<'/appointments/{id}'>> = { status: 'PENDING_PAYMENT', approval_mode: 'MANUAL', hold_expires_at: new Date(Date.now() + 3600_000).toISOString(), paid_online: php(0), due_online: php(10000), due_at_clinic: php(90000) };

test('an unpaid visit whose clinic approves by hand, with and without payment on offer', async ({ page }) => {
  await mockApi(page, { visit: { ...unpaidByHand, allowed_actions: ['pay'] } });
  await page.goto(`/account/appointments/${VISIT}`);
  await expect(page.getByText('To send your request to the clinic, pay ₱100.00.', { exact: false })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('After you pay, the clinic must still approve your request.', { exact: false })).toBeVisible();
  await checkPage(page);
  await mockApi(page, { visit: { ...unpaidByHand, pay_blocked_reason: 'approval_time_passed' } });
  await page.reload();
  await expect(page.getByText('It is too late for the clinic to answer before this visit, so it can no longer be paid for. Book another time.')).toHaveCount(1, { timeout: 15_000 });
  await expect(page.getByLabel('Payment method')).toHaveCount(0);
  await checkPage(page);
});

test('the clinic approves while the cancel question is open: nothing is cancelled and the new outcome is asked', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const preview = { refund_eligibility: 'FULL' as const, refund_request_amount: php(10000), free_cancel_until: startsAt };
  const waiting: Partial<Data<'/appointments/{id}'>> = { status: 'PENDING_CONFIRMATION', confirm_by: startsAt, allowed_actions: ['cancel'], ...paid, cancellation_preview: { ...preview, refund_by_itself: true } };
  await mockApi(page, { payment: payment(), visit: waiting });
  const sent: unknown[] = [];
  const keys: (string | undefined)[] = [];
  let approved = false;
  await page.route(new RegExp(`/api/v1/appointments/${VISIT}(/cancel)?$`), async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fallback();
    if (request.method() === 'POST') {
      sent.push(request.postDataJSON());
      keys.push(request.headers()['idempotency-key']);
      if (!approved) {
        approved = true;
        return route.fulfill({ status: 409, headers, json: { success: false, code: 'INVALID_STATE_TRANSITION', reason_code: 'refund_changed', message: 'Changed.', errors: {} } });
      }
    }
    const visit = approved ? anAppointment({ ...waiting, status: 'CONFIRMED', confirm_by: undefined, cancellation_preview: preview }) : anAppointment(waiting);
    return route.fulfill({ headers, json: { success: true, data: visit, meta: {}, message: null } });
  });
  await page.goto(`/account/appointments/${VISIT}`);
  await page.getByRole('button', { name: 'Cancel appointment' }).press('Enter');
  await expect(page.getByText('Cancelling returns all the money you paid: ₱100.00.')).toBeVisible({ timeout: 15_000 });
  await page.getByLabel('Reason').selectOption('OTHER');
  await page.getByRole('button', { name: 'Yes, cancel it' }).press('Enter');
  await expect(page.getByText('so nothing was cancelled.', { exact: false })).toBeVisible();
  await expect(page.getByText('Cancelling will open a refund request for ₱100.00.', { exact: false })).toBeVisible();
  await expect(page.getByText('Cancelling returns all the money')).toHaveCount(0);
  await checkPage(page);
  await page.getByRole('button', { name: 'Yes, cancel it' }).press('Enter');
  await expect(page.getByText('The appointment was cancelled.')).toBeVisible();
  expect(sent).toEqual([
    { reason: 'OTHER', expected_refund_eligibility: 'FULL', expected_refund_by_itself: true },
    { reason: 'OTHER', expected_refund_eligibility: 'FULL', expected_refund_by_itself: false },
  ]);
  expect(keys[1]).not.toBe(keys[0]);
});

test('a completed visit with a waived fee says only that it was waived', async ({ page }) => {
  await mockApi(page, { visit: { status: 'COMPLETED', reservation_fee_waived_by_clinic: true, due_at_clinic: php(100000) } });
  await page.goto(`/account/appointments/${VISIT}`);
  await expect(page.getByText('The clinic waived the reservation fee.', { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('You pay at the clinic', { exact: false })).toHaveCount(0);
  await checkPage(page);
});

test('update_required: the new terms are shown and nothing is booked until the person chooses', async ({ page }) => {
  const api = await mockApi(page, { lateTerms: true });
  await page.goto(`/book/${DOCTOR}?slot=${SLOT}`);
  await page.getByRole('button', { name: 'Hold this time' }).click();
  await page.getByRole('button', { name: 'Reserve this time' }).click();
  await expect(page.getByText('The price or rules changed, so nothing was booked. Check the changes, then try again.')).toBeVisible();
  await expect(page.getByRole('radio', { name: /Pay everything online/ })).toBeVisible();
  expect(api.bodies).toHaveLength(1);
  await checkPage(page);
});

test('payments recorded at the clinic on a completed visit', async ({ page }) => {
  const desk = (id: string, amount_collected: number, method: 'CASH' | 'BANK_TRANSFER') => ({ id, amount_collected, currency: 'PHP', method, recorded_at: startsAt });
  await mockApi(page, { visit: { status: 'COMPLETED', paid_at_clinic: php(30000), due_at_clinic: php(70000), desk_payments: [desk('d1', 20000, 'CASH'), desk('d2', 10000, 'BANK_TRANSFER')] } });
  await page.goto(`/account/appointments/${VISIT}`);
  await expect(page.getByText('Still to pay at the clinic')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('list', { name: 'Payments the clinic recorded' }).getByRole('listitem')).toHaveCount(2);
  await expect(page.getByText('This is not an official receipt.', { exact: false })).toBeVisible();
  await checkPage(page);
});

test('a fee that is never returned: said before booking and again when cancelling part of it', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await mockApi(page, { terms: { cancellation: { rule: 'NON_REFUNDABLE', free_cancellation_hours: 24, free_cancel_until: null, kept_after_deadline: php(10000) } } });
  await toReview(page);
  await expect(page.getByText('The reservation fee is not refundable. If you paid online and cancel, ₱100.00 is not returned.', { exact: false })).toBeVisible();
  await expect(page.getByText('If you do not come, the clinic can record a missed visit from 15 minutes after the start. Then ₱100.00 of the money you paid online is not returned.')).toBeVisible();
  await checkPage(page);
  await mockApi(page, { visit: { status: 'CONFIRMED', allowed_actions: ['cancel'], ...paid, cancellation_preview: { refund_eligibility: 'PARTIAL', refund_request_amount: php(5000), free_cancel_until: null } } });
  await page.goto(`/account/appointments/${VISIT}`);
  await page.getByRole('button', { name: 'Cancel appointment' }).press('Enter');
  await expect(page.getByText('The reservation fee is not returned. Cancelling will open a refund request for ₱50.00. Staff must approve it before any money is returned.')).toBeVisible({ timeout: 15_000 });
  await checkPage(page);
});
