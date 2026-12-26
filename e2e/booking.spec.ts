import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { anAccount, type Cookie, type Data, type Schema } from '../tests/contract';

type Detail = Data<'/appointments/{id}'>;
type Payment = Data<'/appointments/{id}/payment'>;
type Times = Data<'/doctors/{doctorId}/availability'>;
type Released = Data<'/availability/holds/{reservationId}', 'delete'>;

/** Booking and appointments (W2, backend 6.1). The browser's API calls are mocked. Synthetic data only, with long strings. */
const DOCTOR = '01a1ed01-0000-7000-8000-00000000d001'; // served by e2e/mock-api.mts for the server-rendered parts
const LOCATION = '01a1ec01-0000-7000-8000-00000000l001';
const SLOT = '01a1ed01-0000-7000-8000-0000000005a1';
const APPOINTMENT = '01a1ed01-0000-7000-8000-0000000000a1';
// One unbroken word: hyphens would give the layout a place to wrap and hide an overflow.
const LONG = 'Maximilianaconcepcionbartholomeavillavicenciomontenegro';
const headers = { 'Access-Control-Allow-Origin': 'http://localhost:3000', 'Access-Control-Allow-Credentials': 'true' };

const day = new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10);
const startsAt = `${day}T01:00:00Z`; // 9:00 AM in Manila
const proposedAt = `${day}T03:00:00Z`; // 11:00 AM in Manila
const slot: Schema<'AvailabilitySlotResource'> = { slot_id: SLOT, starts_at: startsAt, ends_at: `${day}T01:20:00Z`, local_date: day, timezone: 'Asia/Manila', clinic_location_id: LOCATION, doctor_service_id: 'sv1', service_name: 'Consultation', consultation_type: 'IN_PERSON', doctor_service_mode_id: 'm1' };
const base: Detail = {
  id: APPOINTMENT, reference_code: 'MCTEST2345', status: 'PENDING_PAYMENT', consultation_type: 'IN_PERSON', starts_at: startsAt, ends_at: slot.ends_at, timezone: 'Asia/Manila',
  patient: { id: 'p1', first_name: LONG, last_name: LONG }, doctor: { id: DOCTOR, display_name: `Dr. ${LONG}` },
  location: { id: LOCATION, name: LONG, clinic_id: 'c1', clinic_name: `${LONG} Medical and Diagnostic Center` }, service: { id: 'sv1', name: `${LONG} consultation` },
  payer_type: 'SELF_PAY', fee: { amount: 65000, currency: 'PHP' }, cancelled_by_party: null, cancellation_reason: null, refund_eligibility: null, needs_rescheduling: false, checked_in_at: null, doctor_service_mode_id: 'm1',
  hold_expires_at: null, has_open_reschedule_proposal: false, reservation_fee_waived_by_clinic: false, history: [], allowed_actions: [], reschedule_proposal: null, coverage: null, clinic_payment: null,
};

async function mockApi(page: Page, options: { signedIn?: boolean; book?: [number, string, string][]; lostHold?: boolean; confirmed?: boolean; move?: [number, string, string, string?][]; payment?: boolean; proposal?: boolean; refundChanges?: boolean } = {}) {
  const state = { signedIn: options.signedIn ?? false, cancelled: false, keys: [] as (string | undefined)[], book: options.book ?? [], lostHold: options.lostHold ?? false, move: options.move ?? [], moveRefused: false, payment: null as null | 'PENDING' | 'PAID', answered: null as null | 'accept' | 'decline', lostAccept: true, refundChanged: false, cancels: [] as unknown[], cancelRequested: false };
  const holdExpires = () => new Date(Date.now() + 600_000).toISOString();
  await page.context().addCookies([{ name: 'XSRF-TOKEN', value: 'e2e-csrf-token', domain: 'localhost', path: '/' }]);
  await page.route(/\/sanctum\/csrf-cookie$/, (route) => route.fulfill({ status: 204, headers }));
  await page.route(/:3999\/api\/v1\//, async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: { ...headers, 'Access-Control-Allow-Headers': 'Accept, Content-Type, X-XSRF-TOKEN, Idempotency-Key', 'Access-Control-Allow-Methods': 'GET, POST, DELETE' } });
    }
    const path = new URL(request.url()).pathname.replace('/api/v1', '');
    const ok = <T = never,>(data: NoInfer<T>, status = 200, meta: object = {}) => route.fulfill({ status, headers, json: { success: true, data, meta, message: null } });
    const fail = (status: number, code: string, message: string, reason_code?: string) => route.fulfill({ status, headers, json: { success: false, code, message, errors: {}, reason_code } });
    const appointment: Detail = { ...base, hold_expires_at: holdExpires(), ...(state.cancelled ? { status: 'CANCELLED', cancelled_by_party: 'PATIENT', refund_eligibility: 'FULL', hold_expires_at: null } : {}) };
    if (request.method() !== 'GET') state.keys.push((await request.allHeaders())['idempotency-key']);
    switch (`${request.method()} ${path}`) {
      case 'GET /auth/me':
        return state.signedIn ? ok<Data<'/auth/me'>>(anAccount({ email: 'juan.testpatient@example.test' })) : fail(401, 'UNAUTHENTICATED', 'Unauthenticated.');
      case 'POST /auth/login':
        state.signedIn = true;
        return ok<Cookie<Data<'/auth/login', 'post'>>>({ user: anAccount(), device_id: 'd1', mfa: { setup_required: false, setup_url: null } });
      case `GET /doctors/${DOCTOR}/availability`:
        // A move offers only this service mode. The 10:00 time is another mode and must never be listed.
        // After the server refuses the first time, the 9:00 time is gone.
        if (!options.confirmed) return ok<Times>([slot]);
        const later: Schema<'AvailabilitySlotResource'> = { ...slot, slot_id: `${SLOT.slice(0, -1)}2`, starts_at: `${day}T01:30:00Z` };
        const otherMode: Schema<'AvailabilitySlotResource'> = { ...slot, slot_id: `${SLOT.slice(0, -1)}3`, starts_at: `${day}T02:00:00Z`, doctor_service_id: 'sv2', doctor_service_mode_id: 'm2', service_name: 'Other service' };
        return ok<Times>(state.moveRefused ? [later, otherMode] : [slot, later, otherMode]);
      case 'GET /patients/me/dependents':
        return ok<Data<'/patients/me/dependents'>>([{ id: 'dep1', first_name: LONG, middle_name: null, last_name: LONG, date_of_birth: null, sex: null, relationship: 'CHILD', authorized_at: null }]);
      case 'POST /availability/holds':
        if (state.lostHold) {
          state.lostHold = false;
          return route.abort();
        }
        return ok<Data<'/availability/holds', 'post'>>({ reservation_id: 'r1', slot_id: SLOT, starts_at: startsAt, ends_at: slot.ends_at, expires_at: holdExpires() }, 201);
      case 'POST /appointments': {
        const refusal = state.book.shift();
        return refusal ? fail(...refusal) : ok<Data<'/appointments', 'post'>>(appointment, 201);
      }
      case 'POST /payments/pay1/cancel':
        state.payment = null;
        return ok<Data<'/payments/{id}/cancel', 'post'>>({ ...paymentOf('PENDING'), status: 'CANCELLED', next_action: null, can_start_payment: true });
      case 'POST /payments':
        state.payment = 'PENDING';
        state.cancelRequested = false;
        return ok<Data<'/payments', 'post'>>(paymentOf('PENDING'), 201);
      case `GET /appointments/${APPOINTMENT}/payment`:
        return state.payment ? ok<Payment>({ ...paymentOf(state.payment), ...(state.cancelRequested ? { cancel_requested: true, next_action: null } : {}) }) : fail(404, 'NOT_FOUND', 'Not found.');
      case 'GET /appointments':
        return ok<Data<'/appointments'>>([{ ...appointment, has_open_reschedule_proposal: Boolean(options.proposal) && state.answered === null }], 200, { next_cursor: null });
      case `POST /appointments/${APPOINTMENT}/reschedule-proposals/pr1/accept`:
        // The first answer is lost, so the retry must carry the same key.
        if (state.lostAccept) {
          state.lostAccept = false;
          return route.abort();
        }
        state.answered = 'accept';
        return ok<Data<'/appointments/{id}/reschedule-proposals/{proposalId}/accept', 'post'>>({ ...appointment, status: 'CONFIRMED', starts_at: proposedAt });
      case `POST /appointments/${APPOINTMENT}/reschedule-proposals/pr1/decline`:
        state.answered = 'decline';
        return ok<Data<'/appointments/{id}/reschedule-proposals/{proposalId}/decline', 'post'>>(appointment);
      case `GET /appointments/${APPOINTMENT}`:
        if (options.proposal) {
          const open = state.answered === null;
          return ok<Detail>({ ...appointment, status: 'CONFIRMED', hold_expires_at: null, history: [], ...(state.answered === 'accept' ? { starts_at: proposedAt } : {}),
            reschedule_proposal: open ? { id: 'pr1', proposed_by: 'CLINIC', starts_at: proposedAt, ends_at: proposedAt, expires_at: new Date(Date.now() + 3600_000).toISOString(), free_cancel_until_if_accepted: `${day}T00:00:00Z` } : null,
            allowed_actions: open ? ['cancel', 'accept_reschedule', 'decline_reschedule'] : ['cancel'] });
        }
        return ok<Detail>({ ...appointment, ...(options.confirmed || state.payment === 'PAID' ? { status: 'CONFIRMED', hold_expires_at: null } : {}), history: [], reschedule_proposal: null,
          cancellation_preview: state.cancelled ? null : !options.refundChanges ? { refund_eligibility: null, refund_request_amount: null, free_cancel_until: null }
            : state.refundChanged ? { refund_eligibility: 'NONE', refund_request_amount: null, free_cancel_until: null } : { refund_eligibility: 'FULL', refund_request_amount: base.fee, free_cancel_until: startsAt },
          allowed_actions: state.cancelled ? [] : options.confirmed ? ['cancel', 'reschedule'] : state.payment === 'PAID' ? ['cancel'] : ['pay', 'cancel'] });
      case `POST /appointments/${APPOINTMENT}/reschedule`: {
        const refusal = state.move.shift();
        if (refusal) state.moveRefused = true;
        return refusal ? fail(...refusal) : ok<Data<'/appointments/{id}/reschedule', 'post'>>(appointment);
      }
      case 'DELETE /availability/holds/r1':
        return ok<Released>({ reservation_id: 'r1', status: 'RELEASED' });
      case `POST /appointments/${APPOINTMENT}/cancel`:
        state.cancels.push(request.postDataJSON());
        if (options.refundChanges && !state.refundChanged) {
          state.refundChanged = true;
          return fail(409, 'INVALID_STATE_TRANSITION', 'The refund outcome has changed.', 'refund_changed');
        }
        state.cancelled = true;
        return ok<Data<'/appointments/{id}/cancel', 'post'>>(appointment);
      default:
        return fail(404, 'NOT_FOUND', 'Not found.');
    }
  });
  return state;
}

function paymentOf(status: 'PENDING' | 'PAID'): Payment {
  const paid = status === 'PAID';
  return {
    id: 'pay1', payable_type: 'APPOINTMENT', payable_id: APPOINTMENT, method: 'GCASH', amount: base.fee, status,
    appointment_status: paid ? 'CONFIRMED' : 'PENDING_PAYMENT', expires_at: new Date(Date.now() + 900_000).toISOString(), paid_at: paid ? new Date().toISOString() : null,
    next_action: paid ? null : { type: 'REDIRECT', url: 'https://fake-gateway.invalid/checkout/fake_pay_1' }, refund: null, can_start_payment: false, cancel_requested: false, under_review: false,
  };
}

async function checkPage(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

test('from the profile: pick a time, sign in, come back, hold, book and see it is not confirmed', async ({ page }) => {
  // No colour transitions: a link appearing under the pointer was scanned mid-fade and failed contrast now and then.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const api = await mockApi(page);
  await page.goto(`/doctors/${DOCTOR}`);
  await page.getByRole('link', { name: 'See in-person times' }).click();
  await page.getByRole('button', { name: '9:00 AM' }).click();
  await checkPage(page);
  await page.getByRole('link', { name: 'Sign in to continue' }).click();
  await page.getByLabel('Email or mobile number').fill('juan.testpatient@example.test');
  await page.getByLabel('Password').fill('synthetic-pass-1');
  await page.getByLabel('Password').press('Enter');

  await expect(page).toHaveURL(new RegExp(`/book/${DOCTOR}\\?slot=${SLOT}$`));
  await expect(page.getByRole('button', { name: '9:00 AM' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  await page.getByLabel('Who is the visit for?').selectOption('dep1');
  await checkPage(page);
  await page.getByRole('button', { name: 'Hold this time' }).click();
  await expect(page.getByRole('heading', { name: 'Check and book' })).toBeFocused();
  await expect(page.getByText('This time is held until', { exact: false })).toBeVisible();
  await expect(page.getByText('and you do not have a visit. Online payment is still being set up', { exact: false })).toBeVisible();
  await checkPage(page);
  await page.getByRole('button', { name: 'Reserve this time' }).click();

  await expect(page.getByRole('heading', { name: 'Waiting for payment (not confirmed)' })).toBeFocused();
  await expect(page.getByText('You do not have a visit', { exact: false })).toBeVisible();
  await expect(page.getByText('₱650.00')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Go to payment' })).toHaveAttribute('href', `/account/appointments/${APPOINTMENT}`);
  await checkPage(page);
  expect(api.keys.filter(Boolean)).toHaveLength(2);
});

test('a taken time sends the patient back to the open times', async ({ page }) => {
  await mockApi(page, { signedIn: true, book: [[409, 'SLOT_UNAVAILABLE', 'This time was just changed by the clinic. Please choose another.']] });
  await page.goto(`/book/${DOCTOR}?slot=${SLOT}`);
  await page.getByRole('button', { name: 'Hold this time' }).click();
  await page.getByRole('button', { name: 'Reserve this time' }).click();
  await expect(page.getByText('This time was just changed by the clinic.', { exact: false })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Choose a time' })).toBeVisible();
  await checkPage(page);
});

test('unanswered requests: the hold is locked for a retry, and leaving an unknown booking releases the hold', async ({ page }) => {
  await mockApi(page, { signedIn: true, lostHold: true, book: [[500, 'SERVER_ERROR', 'x']] });
  const booked: string[] = [];
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/api/v1/appointments')) booked.push(r.url()); });
  await page.goto(`/book/${DOCTOR}?slot=${SLOT}`);
  await page.getByRole('button', { name: 'Hold this time' }).click();
  await expect(page.getByText('We do not know whether the time was held', { exact: false })).toBeVisible();
  await expect(page.getByLabel('Who is the visit for?')).toBeDisabled();
  await checkPage(page);
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.getByRole('button', { name: 'Reserve this time' }).click();
  await expect(page.getByText('We do not know whether your booking was made', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Choose another time' }).click();
  await expect(page.getByText('did not book a visit', { exact: false })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Choose a time' })).toBeVisible();
  expect(booked).toHaveLength(1);
  await checkPage(page);
});

test('list, open and cancel an appointment', async ({ page }) => {
  await mockApi(page, { signedIn: true });
  await page.goto('/account/appointments');
  await expect(page.getByText('Waiting for payment (not confirmed)')).toBeVisible();
  await checkPage(page);
  await page.getByRole('link', { name: /9:00 AM/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Appointment MCTEST2345' })).toBeVisible({ timeout: 15_000 });
  await checkPage(page);
  await page.getByRole('button', { name: 'Cancel appointment' }).click();
  await page.getByLabel('Reason').selectOption('SCHEDULE_CONFLICT');
  await checkPage(page);
  await page.getByRole('button', { name: 'Yes, cancel it' }).click();
  await expect(page.getByText('The appointment was cancelled.')).toBeVisible();
  await expect(page.getByText(/refund/i)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Cancel appointment' })).toHaveCount(0);
  await checkPage(page);
});

test('shows the refund outcome before cancelling and asks again when it changes', async ({ page }) => {
  const api = await mockApi(page, { signedIn: true, confirmed: true, refundChanges: true });
  await page.goto(`/account/appointments/${APPOINTMENT}`);
  await page.getByRole('button', { name: 'Cancel appointment' }).click();
  await expect(page.getByText('Cancelling will open a refund request for ₱650.00. Staff must approve it before any money is returned.')).toBeVisible();
  await page.getByLabel('Reason').selectOption('OTHER');
  await checkPage(page);
  await page.getByRole('button', { name: 'Yes, cancel it' }).click();
  await expect(page.getByText('nothing was cancelled', { exact: false })).toBeVisible();
  await expect(page.getByText('Cancelling will not open a refund request', { exact: false })).toBeVisible();
  await checkPage(page);
  await page.getByRole('button', { name: 'Yes, cancel it' }).click();
  await expect(page.getByText('The appointment was cancelled.')).toBeVisible();
  expect(api.cancels).toEqual([{ reason: 'OTHER', expected_refund_eligibility: 'FULL', expected_refund_by_itself: false }, { reason: 'OTHER', expected_refund_eligibility: 'NONE', expected_refund_by_itself: false }]);
  expect(api.keys[0]).not.toBe(api.keys[1]);
});

test('a signed-out visitor returns to the appointment after signing in', async ({ page }) => {
  await mockApi(page);
  await page.goto(`/account/appointments/${APPOINTMENT}`);
  await expect(page).toHaveURL(/\/sign-in\?next=/);
  await page.getByLabel('Email or mobile number').fill('juan.testpatient@example.test');
  await page.getByLabel('Password').fill('synthetic-pass-1');
  await page.getByLabel('Password').press('Enter');
  await expect(page).toHaveURL(new RegExp(`/account/appointments/${APPOINTMENT}$`));
});

test('move an appointment: a refusal is explained, then a new time is confirmed', async ({ page }) => {
  const api = await mockApi(page, { signedIn: true, confirmed: true, move: [[409, 'INVALID_STATE_TRANSITION', 'x', 'reschedule_other_service']] });
  await page.goto(`/account/appointments/${APPOINTMENT}`);
  const toConfirm = async (time = '9:00 AM') => {
    await page.getByRole('button', { name: time }).click();
    await page.getByRole('button', { name: 'Hold this time' }).click();
    await expect(page.getByRole('heading', { name: 'Check the new time' })).toBeFocused();
  };
  await page.getByRole('button', { name: 'Move appointment' }).click({ timeout: 15_000 });
  await expect(page.getByRole('heading', { name: 'Move this appointment' })).toBeFocused();
  await toConfirm();
  await checkPage(page);
  await page.getByRole('button', { name: 'Confirm new time' }).click();
  await expect(page.getByText('That time is for a different service.', { exact: false })).toBeVisible();
  // The refused time is gone and a time of another service mode is never listed.
  await expect(page.getByRole('button', { name: '9:30 AM' })).toBeVisible();
  await expect(page.getByRole('button', { name: '9:00 AM' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '10:00 AM' })).toHaveCount(0);
  await checkPage(page);
  await toConfirm('9:30 AM');
  await page.getByRole('button', { name: 'Confirm new time' }).press('Enter');
  await expect(page.getByText('Your appointment was moved to', { exact: false })).toBeVisible();
  await checkPage(page);
  expect(new Set(api.keys.filter(Boolean)).size).toBe(4);
});

test('pay for a waiting booking: confirmed only after the server says so', async ({ page }) => {
  const api = await mockApi(page, { signedIn: true });
  await page.goto(`/account/appointments/${APPOINTMENT}`);
  await expect(page.getByRole('heading', { name: 'Payment' })).toBeVisible({ timeout: 15_000 });
  await checkPage(page);
  await page.getByLabel('Payment method').selectOption('GCASH');
  await page.getByRole('button', { name: 'Continue to payment' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Payment' })).toBeFocused();
  const link = page.getByRole('link', { name: 'Open the payment page (new tab)' });
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(page.getByText('is not confirmed yet', { exact: false })).toBeVisible();
  await checkPage(page);
  expect(api.keys.filter(Boolean)).toHaveLength(1);
  api.payment = 'PAID';
  await page.getByRole('button', { name: 'Check payment status' }).click();
  await expect(page.getByText('Your appointment is confirmed.', { exact: false })).toBeVisible();
  await expect(link).toHaveCount(0);
  await checkPage(page);
});

test('a proposed new time: read, confirm by keyboard, retry a lost answer and see it moved', async ({ page }) => {
  const api = await mockApi(page, { signedIn: true, proposal: true });
  await page.goto(`/account/appointments/${APPOINTMENT}`);
  await expect(page.getByRole('heading', { name: 'The clinic proposed a new time' })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('free cancellation applies until', { exact: false })).toBeVisible();
  await checkPage(page);
  await page.getByRole('button', { name: 'Accept new time' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Accept this new time?' })).toBeFocused();
  await checkPage(page);
  await page.getByRole('button', { name: 'Yes, accept new time' }).press('Enter');
  await expect(page.getByText('We do not know whether your appointment was moved', { exact: false })).toBeVisible();
  await checkPage(page);
  await page.getByRole('button', { name: 'Yes, accept new time' }).press('Enter');
  await expect(page.getByText('Your appointment was moved to', { exact: false })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'The clinic proposed a new time' })).toHaveCount(0);
  await checkPage(page);
  const keys = api.keys.filter(Boolean);
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
});

test('decline a proposed new time', async ({ page }) => {
  await mockApi(page, { signedIn: true, proposal: true });
  await page.goto(`/account/appointments/${APPOINTMENT}`);
  await page.getByRole('button', { name: 'Decline' }).click({ timeout: 15_000 });
  await expect(page.getByRole('heading', { name: 'Decline this new time?' })).toBeFocused();
  await checkPage(page);
  await page.getByRole('button', { name: 'Yes, decline it' }).click();
  await expect(page.getByText('You declined the new time. Your appointment has not changed.')).toBeVisible();
  await checkPage(page);
});

test('the list marks an appointment with a proposed new time', async ({ page }) => {
  await mockApi(page, { signedIn: true, proposal: true });
  await page.goto('/account/appointments');
  await expect(page.getByRole('note').filter({ hasText: 'proposed a new time' })).toBeVisible({ timeout: 15_000 });
  await checkPage(page);
});

test('after a release the result is on screen, focus is on the times, and the visit held is listed', async ({ page }) => {
  await mockApi(page, { signedIn: true, book: [[500, 'SERVER_ERROR', 'x']] });
  await page.route(/:3999\/api\/v1\/availability\/holds\/r1$/, (route) =>
    route.request().method() === 'OPTIONS' ? route.fallback() : route.fulfill({ status: 200, headers, json: { success: true, data: { reservation_id: 'r1', status: 'RELEASED' } satisfies Released, meta: {}, message: null } }));
  await page.goto(`/book/${DOCTOR}?slot=${SLOT}`);
  await page.getByRole('button', { name: 'Hold this time' }).click();
  await page.getByRole('button', { name: 'Reserve this time' }).click();
  // Beside the button that was pressed, so a phone shows it without scrolling.
  await expect(page.getByText('We do not know whether your booking was made', { exact: false })).toBeInViewport();
  await page.getByRole('button', { name: 'Choose another time' }).click();
  await expect(page.getByText('did not book a visit', { exact: false })).toBeInViewport();
  await expect(page.getByRole('heading', { name: 'Choose a time' })).toBeFocused();
  await expect(page.getByText('You already have a booking with this doctor', { exact: false })).toBeVisible();
  await checkPage(page);
});

test('cancel an open payment by keyboard, after confirming', async ({ page }) => {
  await mockApi(page, { signedIn: true, payment: true });
  await page.goto(`/account/appointments/${APPOINTMENT}`);
  await page.getByLabel('Payment method').selectOption('GCASH');
  await page.getByRole('button', { name: 'Continue to payment' }).click();
  // Off until the visit is read again after the start, and press() does not wait for that.
  await expect(page.getByRole('button', { name: 'Cancel this payment' })).toBeEnabled();
  await page.getByRole('button', { name: 'Cancel this payment' }).press('Enter');
  await expect(page.getByRole('button', { name: 'Yes, cancel the payment' })).toBeFocused();
  await checkPage(page);
  await page.keyboard.press('Enter');
  await expect(page.getByText('The payment was cancelled.')).toBeVisible();
  await expect(page.getByLabel('Payment method')).toBeVisible();
  await checkPage(page);
});

test('after cancelled money was returned, a new payment is offered when the server allows it', async ({ page }) => {
  await mockApi(page, { signedIn: true });
  const refund: NonNullable<Payment['refund']> = { status: 'SUCCEEDED', reason_code: 'PAYMENT_CANCELLED_BY_PAYER', amount: base.fee };
  await page.route(/:3999\/api\/v1\/appointments\/[^/]+\/payment$/, (route) =>
    route.fulfill({ status: 200, headers, json: { success: true, data: { ...paymentOf('PAID'), status: 'REFUNDED', appointment_status: 'PENDING_PAYMENT', refund, can_start_payment: true } satisfies Payment, meta: {}, message: null } }));
  await page.goto(`/account/appointments/${APPOINTMENT}`);
  await expect(page.getByText(/It was returned in full.*Your visit is not confirmed\./)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByLabel('Payment method')).toBeVisible();
  await checkPage(page);
});

test('a cancel with no answer holds back the payment link until the patient goes on with it', async ({ page }) => {
  const api = await mockApi(page, { signedIn: true });
  await page.route(/:3999\/api\/v1\/payments\/pay1\/cancel$/, (route) => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    // The server records the request; its answer is lost.
    api.cancelRequested = true;
    return route.abort();
  });
  await page.goto(`/account/appointments/${APPOINTMENT}`);
  await page.getByLabel('Payment method').selectOption('GCASH', { timeout: 15_000 });
  await page.getByRole('button', { name: 'Continue to payment' }).click();
  await page.getByRole('button', { name: 'Cancel this payment' }).click();
  await page.getByRole('button', { name: 'Yes, cancel the payment' }).press('Enter');
  await expect(page.getByText(/money paid for it may be returned/)).toBeVisible();
  const link = page.getByRole('link', { name: 'Open the payment page (new tab)' });
  await expect(link).toHaveCount(0);
  await checkPage(page);
  // A reload keeps nothing in the browser: the words come from the server.
  await page.reload();
  await expect(page.getByText(/You asked to cancel this payment/)).toBeVisible({ timeout: 15_000 });
  await expect(link).toHaveCount(0);
  await checkPage(page);
  await page.getByRole('button', { name: 'Continue with this payment' }).press('Enter');
  await expect(link).toBeVisible();
  await checkPage(page);
});
