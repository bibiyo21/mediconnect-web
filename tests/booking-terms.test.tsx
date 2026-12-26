// Booking fees: the patient's booking terms, how to pay and what every visit screen says about money.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppointmentList } from '@/components/patient/AppointmentList';
import { AppointmentView } from '@/components/patient/AppointmentView';
import { BookingFlow } from '@/components/patient/BookingFlow';
import { PaymentReturn } from '@/components/patient/PaymentReturn';
import { SessionProvider } from '@/lib/session';
import { anAccount, anAppointment, aProfile, type Card, type Data, type Schema } from './contract';

const DOCTOR = '01a1ed01-0000-7000-8000-00000000d001';
const SLOT = '01a1ed01-0000-7000-8000-0000000005a1';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(`slot=${SLOT}`),
}));

type Terms = Schema<'HoldTermsResource'>;
type Detail = Data<'/appointments/{id}'>;
type Booked = Data<'/appointments', 'post'>;

const inTwoDays = new Date(Date.now() + 2 * 86400_000).toISOString();
const holdEnds = new Date(Date.now() + 600_000).toISOString();
const slot: Schema<'AvailabilitySlotResource'> = { slot_id: SLOT, starts_at: inTwoDays, ends_at: inTwoDays, local_date: inTwoDays.slice(0, 10), timezone: 'Asia/Manila', clinic_location_id: 'l1', doctor_service_id: 'sv1', service_name: 'Consultation', consultation_type: 'IN_PERSON', doctor_service_mode_id: 'm1' };
const php = (amount: number) => ({ amount, currency: 'PHP' });
const atClinic = { choice: 'CLINIC' as const, online_due: php(0), at_clinic_due: php(100000), approval_mode: 'AUTO' as const };
const feeOnline = { choice: 'RESERVATION_FEE' as const, online_due: php(20000), at_clinic_due: php(80000) };
const allOnline = { choice: 'FULL_ONLINE' as const, online_due: php(100000), at_clinic_due: php(0) };
const terms = (over: Partial<Terms> = {}): Terms => ({
  reservation_id: 'r1', payer_type: 'SELF_PAY', terms_hash: 'hash-1', consultation_fee: php(100000), reservation_fee: php(20000), reservation_fee_deductible: true,
  follow_up_reduction: php(0), total_due: php(100000), payment_options: [feeOnline, allOnline], approval_mode: 'AUTO',
  cancellation: { rule: 'DEADLINE', free_cancellation_hours: 24, free_cancel_until: '2027-01-04T01:00:00Z', kept_after_deadline: php(20000) },
  no_show: { late_grace_minutes: 15, refund_percent: 0, kept: php(20000) }, hold_expires_at: holdEnds, ...over,
});

type Reply = [number, object, Record<string, string>?] | 'network' | 'hang' | Promise<[number, object]>;
const ok = <T = never,>(data: NoInfer<T>, status = 200): Reply => [status, { success: true, data, meta: {}, message: null }];
const refuse = (status: number, code: string, message: string, reason_code?: string, errors: Record<string, string[]> = {}): Reply => [status, { success: false, code, message, errors, reason_code }];

const TERMS = 'GET /availability/holds/r1/terms';
const NOTHING = 'You did not pay anything online, so there is nothing to refund.';
const WILL_NOT = 'You do not pay anything online, so there is nothing to refund if you cancel.';
const NOTHING_ONLINE = 'You can cancel until your visit starts. You pay nothing online, so there is nothing to refund.';
const AT_CLINIC = 'You pay at the clinic. You do not pay anything online.';
const PAYS = 'Your visit is confirmed only after you pay online. If you do not pay in time, the time is released and you do not have a visit. Online payment is still being set up and may not work yet.';
let routes: Record<string, Reply[]>;
let calls: { route: string; key: string | undefined; body: unknown; query: string }[];

beforeEach(() => {
  calls = [];
  routes = {
    'GET /auth/me': [ok<Data<'/auth/me'>>(anAccount())],
    'GET /patients/me': [ok<Data<'/patients/me'>>(aProfile())],
    [`GET /doctors/${DOCTOR}/availability`]: [ok<Data<'/doctors/{doctorId}/availability'>>([slot])],
    'GET /appointments': [ok<Data<'/appointments'>>([])],
    'GET /patients/me/dependents': [ok<Data<'/patients/me/dependents'>>([])],
    'POST /availability/holds': [ok<Data<'/availability/holds', 'post'>>({ reservation_id: 'r1', slot_id: SLOT, starts_at: inTwoDays, ends_at: inTwoDays, expires_at: holdEnds }, 201)],
    [TERMS]: [ok<Terms>(terms())],
  };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const { pathname, search } = new URL(url);
    const path = pathname.replace('/api/v1', '');
    if (path === '/sanctum/csrf-cookie') return new Response(null, { status: 204 });
    const route = `${init.method ?? 'GET'} ${path}`;
    calls.push({ route, query: search, key: (init.headers as Record<string, string>)?.['Idempotency-Key'], body: init.body ? JSON.parse(String(init.body)) : undefined });
    const queue = routes[route] ?? [refuse(404, 'NOT_FOUND', 'Not found.')];
    const reply = await (queue.length > 1 ? queue.shift()! : queue[0]);
    if (reply === 'network') throw new TypeError('offline');
    if (reply === 'hang') return new Promise<Response>(() => {});
    return Response.json(reply[1], { status: reply[0], headers: reply[2] });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const sent = (route: string) => calls.filter((c) => c.route === route);
const press = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }));
const pick = async (name: RegExp) => fireEvent.click(await screen.findByRole('radio', { name }));
const flow = (fee = '₱1,000.00') => render(<SessionProvider><BookingFlow doctorId={DOCTOR} doctorName="Dr. Test" services={[{ id: 'sv1', name: 'Consultation', minutes: 20, fee }]} locations={[{ id: 'l1', label: 'Test Clinic' }]} /></SessionProvider>);
/** Signed in, a time held: the review step. */
const review = async (fee?: string) => {
  flow(fee);
  await press('Hold this time');
  await screen.findByRole('heading', { name: 'Check and book' });
};
const booked = (over: Partial<Booked> = {}) => ok<Booked>({ ...anAppointment({ status: 'CONFIRMED' }), ...over }, 201);
const page = () => document.body.textContent ?? '';

describe('while the server has no booking terms (404)', () => {
  beforeEach(() => {
    delete routes[TERMS];
  });

  it('looks and sends as before: no terms, no accepted_terms, no payment_choice', async () => {
    routes['POST /appointments'] = [booked({ status: 'PENDING_PAYMENT', hold_expires_at: holdEnds })];
    await review();
    expect(screen.getByText('Listed fee')).toBeTruthy();
    expect(page()).toContain(PAYS);
    expect(screen.queryByText(/reservation fee/i)).toBeNull();
    await press('Reserve this time');
    await screen.findByRole('heading', { name: 'Waiting for payment (not confirmed)' });
    expect(sent('POST /appointments')[0].body).toEqual({ reservation_id: 'r1', payer_type: 'SELF_PAY' });
  });

  it('does not ask again when the patient changes to an HMO card', async () => {
    routes['GET /patients/me/hmo-memberships'] = [ok<Card[]>([])];
    await review();
    fireEvent.click(screen.getByRole('radio', { name: 'Use an HMO card' }));
    await screen.findByText('There is no HMO card you can use for this visit.');
    expect(sent(TERMS)).toHaveLength(1);
  });
});

describe('a failed terms read', () => {
  it.each<[string, Reply]>([
    ['a server error', refuse(500, 'SERVER_ERROR', 'boom')],
    ['no connection', 'network'],
    ['a 404 that is not from the API', [404, { message: 'proxy' }]],
    ['a 404 with success false and no code', [404, { success: false, message: 'proxy' }]],
    ['a 404 with another code', refuse(404, 'ROUTE_NOT_FOUND', 'No route.')],
  ])('is an error with a retry after %s, never the old flow', async (_, reply) => {
    routes[TERMS] = [reply, ok<Terms>(terms())];
    await review();
    expect((await screen.findByRole('alert')).textContent).toBe('We could not check the price and terms of this booking, so it cannot be booked yet.');
    const button = screen.getByRole('button', { name: 'Reserve this time' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(sent('POST /appointments')).toHaveLength(0);
    await press('Check the terms again');
    await screen.findByRole('radio', { name: /Pay everything online/ });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('sends the patient back to the times when the time can no longer be booked', async () => {
    routes[TERMS] = [refuse(409, 'SLOT_UNAVAILABLE', 'This time is too close for the clinic to approve it. Please choose a later time.')];
    flow();
    await press('Hold this time');
    expect((await screen.findByRole('alert')).textContent).toContain('too close for the clinic');
    expect(screen.getByRole('heading', { name: 'Choose a time' })).toBeTruthy();
  });
});

describe('before booking', () => {
  it('shows the fees, what is paid now and at the clinic, and the cancellation rule', async () => {
    await review();
    expect(page()).toContain('Consultation fee₱1,000.00');
    expect(page()).toContain('Reservation fee₱200.00. The reservation fee is part of the consultation fee.');
    expect(page()).toContain('Total for this visit₱1,000.00');
    expect(screen.getByRole('radio', { name: /Pay the reservation fee: ₱200\.00 online now, ₱800\.00 at the clinic/ })).toBeTruthy();
    expect(screen.getByRole('radio', { name: /Pay everything online: ₱1,000\.00 now, nothing at the clinic/ })).toBeTruthy();
    expect(screen.queryByRole('radio', { name: /Pay at the clinic/ })).toBeNull();
    expect(page()).toMatch(/You can cancel for free until .*Jan 4, 2027.*If you paid online, cancelling before then sends a refund request for all the money you paid\. If you cancel later, ₱200\.00 of it is not returned, and the refund request is for the rest, if you paid more\. Staff must approve a refund request\. If the clinic or doctor cancels, nothing is kept\./);
    expect(page()).toContain('If you do not come, the clinic can record a missed visit from 15 minutes after the start. Then ₱200.00 of the money you paid online is not returned.');
    expect(page()).not.toContain('Listed fee');
  });

  it('asks which way to pay, books nothing until one is chosen, and sends the choice with the terms', async () => {
    routes['POST /appointments'] = [booked({ status: 'PENDING_PAYMENT', hold_expires_at: holdEnds, due_at_clinic: php(80000), paid_online: php(0), due_online: php(20000) })];
    await review();
    await screen.findByRole('radio', { name: /Pay everything online/ });
    await press('Reserve this time');
    expect((await screen.findByRole('alert')).textContent).toContain('Choose how to pay.');
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: /Pay the reservation fee:/ }));
    expect(sent('POST /appointments')).toHaveLength(0);
    await pick(/Pay the reservation fee:/);
    expect(page()).toContain(PAYS);
    await press('Reserve this time');
    await screen.findByRole('heading', { name: 'Waiting for payment (not confirmed)' });
    expect(sent('POST /appointments')[0].body).toEqual({ reservation_id: 'r1', payer_type: 'SELF_PAY', accepted_terms: 'hash-1', payment_choice: 'RESERVATION_FEE' });
    expect(page()).toContain('Still to pay online₱200.00');
    expect(page()).toContain('To pay at the clinic₱800.00');
    expect(page()).not.toContain('Paid online');
  });

  it('shows one way to pay as a fact: paying at the clinic, with no refund talk', async () => {
    routes[TERMS] = [ok<Terms>(terms({ reservation_fee: php(0), payment_options: [atClinic] }))];
    routes['POST /appointments'] = [booked({ due_at_clinic: php(100000) })];
    await review();
    await screen.findByText('You pay at the clinic. You do not pay anything online.');
    expect(screen.queryByRole('radio', { name: /Pay/ })).toBeNull();
    expect(page()).toContain('How you payPay at the clinic');
    expect(page()).toContain('Reservation feeNone');
    expect(page()).toContain(NOTHING_ONLINE);
    expect(page().replace(NOTHING_ONLINE, '')).not.toMatch(/refund/i);
    expect(page()).not.toContain('confirmed only after you pay');
    await press('Book this time');
    await screen.findByRole('heading', { name: 'Appointment confirmed' });
    expect(screen.getByText(AT_CLINIC)).toBeTruthy();
    expect(sent('POST /appointments')[0].body).toEqual({ reservation_id: 'r1', payer_type: 'SELF_PAY', accepted_terms: 'hash-1', payment_choice: 'CLINIC' });
    expect(page()).toContain('To pay at the clinic₱1,000.00');
  });

  it.each([
    [{ reservation_fee: php(0), follow_up_reduction: php(20000), payment_options: [atClinic] }, 'Follow-up visit: you do not pay the ₱200.00 reservation fee, because our records show an earlier completed visit.'],
    [{ reservation_fee: php(10000), follow_up_reduction: php(10000) }, 'Follow-up visit: the reservation fee is ₱100.00 lower, because our records show an earlier completed visit.'],
  ])('labels a follow-up only as the server says (%#)', async (over, label) => {
    routes[TERMS] = [ok<Terms>(terms(over))];
    await review();
    await screen.findByText(label);
  });

  it('says that the clinic must approve, and that the request has a deadline once sent', async () => {
    routes[TERMS] = [ok<Terms>(terms({ consultation_fee: php(0), reservation_fee: php(0), total_due: php(0), payment_options: [], approval_mode: 'MANUAL' }))];
    routes['POST /appointments'] = [booked({ status: 'PENDING_CONFIRMATION', fee: php(0), confirm_by: '2027-01-04T01:00:00Z' })];
    await review('Free');
    await screen.findByText('The clinic must approve your request before your visit is confirmed. If it does not answer in time, the request ends and the time is released.');
    expect(page()).not.toContain('Consultation fee');
    await press('Send booking request');
    await screen.findByRole('heading', { name: 'Waiting for the clinic (not confirmed)' });
    expect(sent('POST /appointments')[0].body).toEqual({ reservation_id: 'r1', payer_type: 'SELF_PAY', accepted_terms: 'hash-1' });
    expect(page()).toMatch(/The clinic has until .*Jan 4, 2027.* to answer/);
  });

  it('keeps an HMO visit as before and sends its accepted terms without a payment choice', async () => {
    const card: Card = { id: 'card1', patient_profile_id: 'p1', hmo: { id: 'h1', name: 'Test HMO', listed: true, regulator_not_listed: false }, submission: null, plan: null, membership_number_masked: '••••4321', member_name: 'Juan Testpatient', relationship_to_principal: null, principal_member_id: null, valid_from: null, valid_until: null, expired: false, verification_status: 'UNVERIFIED', coverage_requires_manual_confirmation: true };
    routes['GET /patients/me/hmo-memberships'] = [ok<Card[]>([card])];
    routes[TERMS] = [ok<Terms>(terms()), ok<Terms>(terms({ payer_type: 'HMO', terms_hash: 'hash-hmo', reservation_fee: php(0), payment_options: [] }))];
    routes['POST /appointments'] = [booked({ payer_type: 'HMO' })];
    await review();
    fireEvent.click(screen.getByRole('radio', { name: 'Use an HMO card' }));
    fireEvent.change(await screen.findByLabelText('HMO card'), { target: { value: 'card1' } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Book this time' })).toHaveProperty('disabled', false));
    expect(sent(TERMS)[1].query).toBe('?payer_type=HMO');
    expect(page()).toContain('Listed fee');
    expect(page()).not.toMatch(/Total for this visit|reservation fee/i);
    await press('Book this time');
    await screen.findByRole('heading', { name: 'Appointment confirmed' });
    expect(sent('POST /appointments')[0].body).toEqual({ reservation_id: 'r1', payer_type: 'HMO', hmo_membership_id: 'card1', accepted_terms: 'hash-hmo' });
  });
});

describe('sending the booking', () => {
  it('sends one booking for a double press', async () => {
    routes['POST /appointments'] = ['hang'];
    await review();
    await pick(/Pay everything online/);
    const button = screen.getByRole('button', { name: 'Reserve this time' });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(sent('POST /appointments')).toHaveLength(1));
    expect(screen.getByRole('radio', { name: /Pay everything online/ }).closest('fieldset')).toHaveProperty('disabled', true);
  });

  it('retries an unanswered booking with the same key, and locks the choice', async () => {
    routes['POST /appointments'] = ['network', booked({ status: 'PENDING_PAYMENT', hold_expires_at: holdEnds })];
    await review();
    await pick(/Pay everything online/);
    await press('Reserve this time');
    await screen.findByText(/We do not know whether your booking was made/);
    expect(screen.getByRole('radio', { name: /Pay everything online/ }).closest('fieldset')).toHaveProperty('disabled', true);
    await press('Reserve this time');
    await screen.findByRole('heading', { name: 'Waiting for payment (not confirmed)' });
    const [first, second] = sent('POST /appointments');
    expect(second.key).toBe(first.key);
    expect(second.body).toEqual(first.body);
  });

  it('after terms_changed reads them again, shows what changed, books nothing by itself and uses a new key', async () => {
    routes[TERMS] = [ok<Terms>(terms()), ok<Terms>(terms({ terms_hash: 'hash-2', reservation_fee: php(30000), payment_options: [{ ...feeOnline, online_due: php(30000), at_clinic_due: php(70000) }, allOnline] }))];
    routes['POST /appointments'] = [refuse(409, 'INVALID_STATE_TRANSITION', 'The terms changed.', 'terms_changed'), booked({ status: 'PENDING_PAYMENT', hold_expires_at: holdEnds })];
    await review();
    await pick(/Pay the reservation fee:/);
    await press('Reserve this time');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('The price or rules changed, so nothing was booked. Check the changes, then try again.');
    expect(alert.textContent).toContain('Pay the reservation fee, online: was ₱200.00, now ₱300.00');
    expect(alert.textContent).toContain('Pay the reservation fee, at the clinic: was ₱800.00, now ₱700.00');
    expect(alert.textContent).toContain('Reservation fee: was ₱200.00, now ₱300.00');
    expect(sent('POST /appointments')).toHaveLength(1);
    expect(screen.getByRole('radio', { name: /Pay the reservation fee:/ })).toHaveProperty('checked', false);
    await pick(/Pay the reservation fee:/);
    await press('Reserve this time');
    await screen.findByRole('heading', { name: 'Waiting for payment (not confirmed)' });
    const [first, second] = sent('POST /appointments');
    expect(second.key).not.toBe(first.key);
    expect(second.body).toMatchObject({ accepted_terms: 'hash-2' });
  });

  // N-2 (check-fees26): the new terms cannot be read at once after the refusal.
  it('keeps what the patient saw, and lists the changes when a later read succeeds', async () => {
    routes[TERMS] = [ok<Terms>(terms()), refuse(500, 'SERVER_ERROR', 'boom'), ok<Terms>(terms({ terms_hash: 'hash-2', reservation_fee: php(30000) }))];
    routes['POST /appointments'] = [refuse(409, 'INVALID_STATE_TRANSITION', 'The terms changed.', 'terms_changed')];
    await review();
    await pick(/Pay everything online/);
    await press('Reserve this time');
    await screen.findByRole('button', { name: 'Check the terms again' });
    expect(page()).toContain('The price or rules changed, so nothing was booked.');
    expect(page()).not.toContain('Check the changes');
    await press('Check the terms again');
    await screen.findByText('Reservation fee: was ₱200.00, now ₱300.00');
    expect(page()).toContain('The price or rules changed, so nothing was booked. Check the changes, then try again.');
    expect(sent('POST /appointments')).toHaveLength(1);
  });

  it('uses a new key after the choice changes', async () => {
    routes['POST /appointments'] = [refuse(429, 'TOO_MANY_REQUESTS', 'slow down'), booked()];
    await review();
    await pick(/Pay everything online/);
    await press('Reserve this time');
    await screen.findByRole('alert');
    await pick(/Pay the reservation fee:/);
    await press('Reserve this time');
    await screen.findByRole('heading', { name: 'Appointment confirmed' });
    const [first, second] = sent('POST /appointments');
    expect(second.key).not.toBe(first.key);
  });

  it.each(['This patient already has 3 upcoming appointments to pay at the clinic. Cancel one, or pay for this one online.', 'Your account already has 5 upcoming appointments to pay at the clinic. Cancel one, or pay for this one online.'])('says the limit plainly: %s', async (why) => {
    routes[TERMS] = [ok<Terms>(terms({ reservation_fee: php(0), payment_options: [atClinic, allOnline] }))];
    routes['POST /appointments'] = [refuse(422, 'VALIDATION_FAILED', 'Invalid.', undefined, { payment_choice: [why] })];
    await review();
    await pick(/Pay at the clinic/);
    await press('Book this time');
    expect((await screen.findByRole('alert')).textContent).toBe(why);
  });
});

const view = (over: Partial<Detail>) => {
  routes['GET /appointments/a1'] = [ok<Detail>(anAppointment(over))];
  render(<SessionProvider><AppointmentView id="a1" /></SessionProvider>);
  return screen.findByRole('heading', { name: 'Appointment MCTEST2345' });
};
const noPayment = refuse(404, 'NOT_FOUND', 'No payment.');

describe('a visit', () => {
  it('shows what was paid online and what is left, only from the server', async () => {
    routes['GET /appointments/a1/payment'] = [noPayment];
    await view({ status: 'CONFIRMED', paid_online: php(20000), due_online: php(0), due_at_clinic: php(80000) });
    expect(page()).toContain('Paid online₱200.00');
    expect(page()).toContain('To pay at the clinic₱800.00');
    expect(page()).not.toContain('Still to pay online');
  });

  it('words the refund of a missed visit without saying that the patient cancelled', async () => {
    routes['GET /appointments/a1/payment'] = [ok<Data<'/appointments/{id}/payment'>>({ id: 'pay1', payable_type: 'APPOINTMENT', payable_id: 'a1', method: 'GCASH', amount: php(100000), status: 'PAID', appointment_status: 'NO_SHOW', under_review: false, can_start_payment: false, cancel_requested: false, expires_at: holdEnds, paid_at: holdEnds, next_action: null, refund: { status: 'REQUESTED', amount: php(80000), reason_code: 'PATIENT_NO_SHOW' } })];
    await view({ status: 'NO_SHOW', paid_online: php(100000), due_online: php(0), due_at_clinic: php(0) });
    await screen.findByText('We received your GCash payment of ₱1,000.00. A refund of ₱800.00 is requested and waits for staff approval. No money has been returned yet.');
    expect(page()).toContain('StatusMarked as no-show');
    expect(page()).toContain('Paid online, not returned so far₱1,000.00');
    expect(page()).not.toMatch(/cancel|clinic about a refund|not confirmed|Book another time/i);
  });

  it('shows nothing for amounts the server does not give', async () => {
    routes['GET /appointments/a1/payment'] = [noPayment];
    await view({ status: 'CONFIRMED', paid_online: null, due_online: null, due_at_clinic: php(80000) });
    expect(page()).not.toMatch(/Paid online|Still to pay online|₱0\.00/);
  });

  it('asks for the reservation fee, not the whole fee', async () => {
    routes['GET /appointments/a1/payment'] = [noPayment];
    await view({ status: 'PENDING_PAYMENT', hold_expires_at: holdEnds, allowed_actions: ['pay'], paid_online: php(0), due_online: php(20000), due_at_clinic: php(80000) });
    await screen.findByText(/To confirm this appointment, pay ₱200\.00\./);
  });

  it('waits for the clinic with its deadline', async () => {
    await view({ status: 'PENDING_CONFIRMATION', confirm_by: '2027-01-04T01:00:00Z', fee: php(0) });
    expect(page()).toMatch(/not confirmed yet\. The clinic has until .*Jan 4, 2027.* to answer\. If it does not, the request ends\./);
  });

  it.each<[string, Partial<Detail>, string, RegExp]>([
    ['declined', { status: 'CANCELLED', cancellation_reason: 'BOOKING_DECLINED', cancelled_by_party: 'CLINIC' }, 'Declined by the clinic', /The clinic declined this request\. You do not have a visit\. Book another time/],
    ['expired unanswered', { status: 'EXPIRED', history: [{ from_status: 'PENDING_CONFIRMATION', to_status: 'EXPIRED', actor_type: 'SYSTEM', reason: 'APPROVAL_EXPIRED', occurred_at: '2027-01-04T01:00:00Z' }] }, 'Not answered in time', /The clinic did not answer in time, so this request ended\. You do not have a visit\./],
  ])('says it was %s', async (_, over, label, text) => {
    routes['GET /appointments/a1/payment'] = [noPayment];
    await view({ ...over, due_at_clinic: php(0) });
    expect(screen.getByText(label)).toBeTruthy();
    expect(page()).toMatch(text);
    expect(screen.queryByRole('heading', { name: 'Payment' })).toBeNull();
  });

  it('never speaks of a refund when nothing was paid online', async () => {
    routes['GET /appointments/a1/payment'] = [noPayment];
    await view({ status: 'CONFIRMED', allowed_actions: ['cancel'], due_at_clinic: php(100000), cancellation_preview: { refund_eligibility: null, refund_request_amount: null, free_cancel_until: null } });
    await press('Cancel appointment');
    await screen.findByText(NOTHING);
    expect(screen.getByRole('button', { name: 'Yes, cancel it' }).closest('form')!.textContent!.replace(NOTHING, '')).not.toMatch(/refund/i);
  });

  // N-3 (check-fees26): the fee was waived while the patient paid, then the money arrived.
  const money: Data<'/appointments/{id}/payment'> = { id: 'pay1', payable_type: 'APPOINTMENT', payable_id: 'a1', method: 'GCASH', amount: php(20000), status: 'PAID', appointment_status: 'CONFIRMED', under_review: false, can_start_payment: false, cancel_requested: false, expires_at: holdEnds, paid_at: holdEnds, next_action: null, refund: { status: 'REQUESTED', amount: php(20000), reason_code: 'CAPTURE_ON_CANCELLED_BOOKING' } };
  const NEUTRAL = 'Cancelling will not open a refund request. If you have paid, contact the clinic.';
  const question = async (over: Partial<Detail>, reply: Reply) => {
    routes['GET /appointments/a1/payment'] = [reply];
    await view({ status: 'CONFIRMED', allowed_actions: ['cancel'], cancellation_preview: { refund_eligibility: null, refund_request_amount: null, free_cancel_until: null }, ...over });
    await press('Cancel appointment');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Yes, cancel it' })).toHaveProperty('disabled', false));
    return screen.getByRole('button', { name: 'Yes, cancel it' }).closest('form')!.textContent!;
  };

  // check-fees27 N-1: money already on its way back is not sent to the clinic for.
  const NO_REQUEST = 'Cancelling will not open a refund request.';

  it.each<[string, Partial<Detail>]>([
    ['paid at the clinic after a waiver', { due_at_clinic: php(100000) }],
    ['with an online amount still shown', { paid_online: php(20000), due_online: php(0), due_at_clinic: php(80000) }],
  ])('does not say "contact the clinic" where the payment has a refund: %s', async (_, over) => {
    const text = await question(over, ok<Data<'/appointments/{id}/payment'>>(money));
    expect(text).toContain(NO_REQUEST);
    expect(text).not.toContain('If you have paid');
  });

  it.each<[string, Partial<Detail>, Reply]>([
    ['a payment was received for a visit now paid at the clinic', { due_at_clinic: php(100000) }, ok<Data<'/appointments/{id}/payment'>>({ ...money, refund: null })],
    ['the payment cannot be read', { due_at_clinic: php(100000) }, 'network'],
    ['a payment was received and its refund was closed without money', { paid_online: php(0), due_online: php(20000), due_at_clinic: php(80000) }, ok<Data<'/appointments/{id}/payment'>>({ ...money, refund: { status: 'CLOSED', amount: php(20000), reason_code: 'CAPTURE_ON_CANCELLED_BOOKING' } })],
  ])('never says that nothing was paid online where %s', async (_, over, reply) => {
    const text = await question(over, reply);
    expect(text).toContain(NEUTRAL);
    expect(text).not.toMatch(/did not pay anything|have not received/);
  });

  it('still says that nothing was paid where the payment was started and never arrived', async () => {
    expect(await question({ due_at_clinic: php(100000) }, ok<Data<'/appointments/{id}/payment'>>({ ...money, status: 'EXPIRED', paid_at: null, refund: null }))).toContain(NOTHING);
  });

  it('offers no move where the server offers none, and explains a refused move', async () => {
    routes['GET /appointments/a1/payment'] = [noPayment];
    await view({ status: 'CONFIRMED', allowed_actions: ['cancel'] });
    expect(screen.queryByRole('button', { name: 'Move appointment' })).toBeNull();
  });

  it.each([
    ['reschedule_needs_approval', /The clinic approved this time/],
    ['reschedule_terms_changed', /payment or approval rules for that time are different, so your visit was not moved\. Choose another time, ask the clinic, or cancel and book again\./],
  ])('explains %s', async (reason, text) => {
    routes['GET /appointments/a1/payment'] = [noPayment];
    routes[`GET /doctors/d1/availability`] = [ok<Data<'/doctors/{doctorId}/availability'>>([{ ...slot, clinic_location_id: null }])];
    routes['POST /appointments/a1/reschedule'] = [refuse(409, 'INVALID_STATE_TRANSITION', 'no', reason)];
    routes['DELETE /availability/holds/r1'] = [ok<Data<'/availability/holds/{reservationId}', 'delete'>>({ reservation_id: 'r1', status: 'RELEASED' })];
    await view({ status: 'CONFIRMED', allowed_actions: ['reschedule'] });
    await press('Move appointment');
    fireEvent.click(await screen.findByRole('button', { name: /^\d{1,2}:\d{2}/ }));
    await press('Hold this time');
    await press('Confirm new time');
    await screen.findByText(text);
  });

  it('is listed with its money lines, deadline and declined state', async () => {
    routes['GET /appointments'] = [ok<Data<'/appointments'>>([
      anAppointment({ id: 'a1', status: 'PENDING_CONFIRMATION', confirm_by: '2027-01-04T01:00:00Z', due_at_clinic: php(100000) }),
      anAppointment({ id: 'a2', status: 'CANCELLED', cancellation_reason: 'BOOKING_DECLINED' }),
    ])];
    render(<SessionProvider><AppointmentList /></SessionProvider>);
    await screen.findByText('Declined by the clinic');
    expect(page()).toContain('To pay at the clinic: ₱1,000.00');
    expect(page()).toMatch(/The clinic has until .*Jan 4, 2027/);
  });

  it('says on the return page what is still to be paid at the clinic', async () => {
    const payment: Data<'/payments/latest'> = { id: 'pay1', payable_type: 'APPOINTMENT', payable_id: 'a1', method: 'GCASH', amount: php(20000), due_at_clinic: php(80000), status: 'PAID', appointment_status: 'CONFIRMED', under_review: false, can_start_payment: false, cancel_requested: false, expires_at: holdEnds, paid_at: holdEnds, next_action: null, refund: null };
    routes['GET /payments/latest'] = [ok<Data<'/payments/latest'>>(payment)];
    routes['GET /appointments/a1'] = [ok<Detail>(anAppointment({ status: 'CONFIRMED' }))];
    render(<SessionProvider><PaymentReturn /></SessionProvider>);
    await screen.findByText('₱800.00 is to be paid at the clinic.');
  });
});

// W-1 (qa-fees26): the held time, service, place and person travel with the hold.
describe('while a time is being held', () => {
  const later = new Date(Date.parse(inTwoDays) + 3600_000).toISOString();
  const other: Schema<'AvailabilitySlotResource'> = { ...slot, slot_id: 'slot-b', starts_at: later, ends_at: later, doctor_service_id: 'sv2', service_name: 'Follow up', clinic_location_id: 'l2' };
  const child = { id: 'dep1', first_name: 'Mia', middle_name: null, last_name: 'Testpatient', date_of_birth: null, sex: null, relationship: 'CHILD' as const, authorized_at: null };
  const gate = (reply: Reply) => {
    let open = () => {};
    const waiting = new Promise<[number, object]>((resolve) => { open = () => resolve(reply as [number, object]); });
    return { waiting, open };
  };
  const two = () => render(<SessionProvider><BookingFlow doctorId={DOCTOR} doctorName="Dr. Test"
    services={[{ id: 'sv1', name: 'Consultation', minutes: 20, fee: '₱1,000.00' }, { id: 'sv2', name: 'Follow up', minutes: 10, fee: '₱500.00' }]}
    locations={[{ id: 'l1', label: 'Test Clinic' }, { id: 'l2', label: 'Other Clinic' }]} /></SessionProvider>);

  beforeEach(() => {
    routes[`GET /doctors/${DOCTOR}/availability`] = [ok<Data<'/doctors/{doctorId}/availability'>>([slot, other])];
    routes['GET /patients/me/dependents'] = [ok<Data<'/patients/me/dependents'>>([child])];
  });

  it.each([
    ['switched on', 'the hold', 'POST /availability/holds'],
    ['switched on', 'the terms', TERMS],
    ['switched off', 'the hold', 'POST /availability/holds'],
    ['switched off', 'the terms', TERMS],
  ])('%s, %s slow: another time or person cannot get onto the check screen, also by keyboard', async (state, _, route) => {
    const off = state === 'switched off';
    if (off) routes[TERMS] = [refuse(404, 'NOT_FOUND', 'Not found.')];
    const slow = gate(routes[route][0]);
    routes[route] = [slow.waiting];
    routes['POST /appointments'] = [booked()];
    two();
    const person = (await screen.findByLabelText('Who is the visit for?')) as HTMLSelectElement;
    await screen.findByRole('option', { name: 'Mia Testpatient' });
    await press('Hold this time');
    await waitFor(() => expect(sent(route)).toHaveLength(1));

    const times = screen.getAllByRole('button', { name: /^\d{1,2}:\d{2}/ }) as HTMLButtonElement[];
    const date = screen.getByLabelText('Date') as HTMLSelectElement;
    for (const control of [person, date, ...times]) {
      expect(control.disabled).toBe(true);
      control.focus();
      expect(document.activeElement).not.toBe(control);
    }
    // Forced anyway, as a late event would be: what was held still decides.
    fireEvent.click(times[1]);
    fireEvent.change(person, { target: { value: 'dep1' } });
    slow.open();

    await screen.findByRole('heading', { name: 'Check and book' });
    expect(page()).toContain('PatientMyself');
    expect(page()).toContain('ServiceConsultation, 20 min');
    expect(page()).toContain('WhereTest Clinic');
    expect(page()).not.toMatch(/PatientMia|Follow up|Other Clinic/);
    expect(sent('POST /availability/holds')[0].body).toEqual({ slot_id: SLOT });
    if (!off) await pick(/Pay (all|everything) online/);
    await press('Reserve this time');
    await screen.findByRole('heading', { name: 'Appointment confirmed' });
    expect(sent('POST /appointments')[0].body).toMatchObject({ reservation_id: 'r1' });
  });
});

// W-2 (qa-fees26): moving can end free cancellation of a visit paid online, and the check screen says so.
describe('the check of a new time', () => {
  const WARNING = 'Free cancellation is counted from the new time, so after moving to a closer time you may no longer cancel for free.';
  it.each<[string, Partial<Detail>, boolean]>([
    ['a reservation fee paid online', { paid_online: php(20000), due_online: php(0), due_at_clinic: php(80000) }, true],
    ['the whole fee paid online, booked without terms', {}, true],
    ['a visit paid at the clinic', { due_at_clinic: php(100000) }, false],
    ['an HMO visit', { payer_type: 'HMO' }, false],
    ['a free visit', { fee: php(0) }, false],
    ['a fee that is never returned', { cancellation_preview: { refund_eligibility: 'NONE', refund_request_amount: null, free_cancel_until: null } }, false],
    ['a booking where nothing is ever kept', { starts_at: '2027-01-05T01:00:00Z', cancellation_preview: { refund_eligibility: 'FULL', refund_request_amount: php(100000), free_cancel_until: '2027-01-05T01:00:00Z' } }, false],
    ['a deadline before the visit', { starts_at: '2027-01-05T01:00:00Z', cancellation_preview: { refund_eligibility: 'FULL', refund_request_amount: php(100000), free_cancel_until: '2027-01-04T01:00:00Z' } }, true],
  ])('%s', async (_, over, warns) => {
    routes['GET /appointments/a1/payment'] = [noPayment];
    routes[`GET /doctors/d1/availability`] = [ok<Data<'/doctors/{doctorId}/availability'>>([{ ...slot, clinic_location_id: null }])];
    await view({ status: 'CONFIRMED', allowed_actions: ['reschedule'], ...over });
    await press('Move appointment');
    fireEvent.click(await screen.findByRole('button', { name: /^\d{1,2}:\d{2}/ }));
    await press('Hold this time');
    await screen.findByRole('heading', { name: 'Check the new time' });
    expect(page().includes(WARNING)).toBe(warns);
  });
});

// W-3 (qa-fees26): an HMO visit whose terms changed shows the new fee and lists what changed.
describe('changed terms of an HMO visit', () => {
  const card: Card = { id: 'card1', patient_profile_id: 'p1', hmo: { id: 'h1', name: 'Test HMO', listed: true, regulator_not_listed: false }, submission: null, plan: null, membership_number_masked: '••••4321', member_name: 'Juan Testpatient', relationship_to_principal: null, principal_member_id: null, valid_from: null, valid_until: null, expired: false, verification_status: 'UNVERIFIED', coverage_requires_manual_confirmation: true };
  const hmo = (over: Partial<Terms> = {}) => terms({ payer_type: 'HMO', terms_hash: 'hmo-1', reservation_fee: php(0), payment_options: [], ...over });

  const refused = async (after: Terms) => {
    routes['GET /patients/me/hmo-memberships'] = [ok<Card[]>([card])];
    routes[TERMS] = [ok<Terms>(terms()), ok<Terms>(hmo()), ok<Terms>(after)];
    routes['POST /appointments'] = [refuse(409, 'INVALID_STATE_TRANSITION', 'The terms changed.', 'terms_changed')];
    await review();
    fireEvent.click(screen.getByRole('radio', { name: 'Use an HMO card' }));
    fireEvent.change(await screen.findByLabelText('HMO card'), { target: { value: 'card1' } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Book this time' })).toHaveProperty('disabled', false));
    await press('Book this time');
    return screen.findByRole('alert');
  };

  it('shows the price of the new terms as the listed fee', async () => {
    const alert = await refused(hmo({ terms_hash: 'hmo-2', consultation_fee: php(120000), total_due: php(120000) }));
    expect(alert.textContent).toContain('Consultation fee: was ₱1,000.00, now ₱1,200.00');
    expect(alert.textContent).not.toContain('Total for this visit');
    expect(page()).toContain('Listed fee₱1,200.00');
  });

  it('lists a rule that changed without a price', async () => {
    const alert = await refused(hmo({ terms_hash: 'hmo-2', approval_mode: 'MANUAL' }));
    expect(alert.textContent).toContain('This visit now needs the clinic’s approval.');
  });
});

// W-4 (qa-fees26): the new end of free cancellation is written in the clinic's time zone.
it('writes a changed free-cancellation time in the time zone of the clinic', async () => {
  routes[`GET /doctors/${DOCTOR}/availability`] = [ok<Data<'/doctors/{doctorId}/availability'>>([{ ...slot, timezone: 'Asia/Tokyo' }])];
  routes[TERMS] = [ok<Terms>(terms()), ok<Terms>(terms({ terms_hash: 'hash-2', cancellation: { rule: 'DEADLINE', free_cancellation_hours: 48, free_cancel_until: '2027-01-03T01:00:00Z', kept_after_deadline: php(20000) } }))];
  routes['POST /appointments'] = [refuse(409, 'INVALID_STATE_TRANSITION', 'The terms changed.', 'terms_changed')];
  await review();
  await pick(/Pay everything online/);
  await press('Reserve this time');
  expect((await screen.findByRole('alert')).textContent).toMatch(/Free cancellation now ends .*Jan 3, 2027, 10:00 AM \(Asia\/Tokyo\)/);
});

// B-1 (qa-fees26): a reservation fee of nothing is "none", not "Free".
it.each<[number, number, string]>([
  [0, 20000, 'Reservation fee: was none, now ₱200.00'],
  [20000, 0, 'Reservation fee: was ₱200.00, now none'],
])('says that the reservation fee changed from %i to %i', async (was, now, line) => {
  const own = (amount: number, hash: string) => terms({ terms_hash: hash, reservation_fee: php(amount), payment_options: [amount ? feeOnline : atClinic, allOnline] });
  routes[TERMS] = [ok<Terms>(own(was, 'hash-1')), ok<Terms>(own(now, 'hash-2'))];
  routes['POST /appointments'] = [refuse(409, 'INVALID_STATE_TRANSITION', 'The terms changed.', 'terms_changed')];
  await review();
  await pick(/Pay everything online/);
  await press('Reserve this time');
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain(line);
});

// check-fees26 wording: every money line has one form, and an amount of nothing is "none".
it.each<[string, Partial<Terms>, Partial<Terms>, string[]]>([
  ['the follow-up reduction and the total', {}, { follow_up_reduction: php(20000), total_due: php(80000) }, ['Follow-up reduction: was none, now ₱200.00', 'Total for this visit: was ₱1,000.00, now ₱800.00']],
  ['paying everything online', {}, { payment_options: [feeOnline, { ...allOnline, online_due: php(120000) }] }, ['Pay everything online: was ₱1,000.00, now ₱1,200.00']],
  ['paying at the clinic', { payment_options: [atClinic, allOnline] }, { consultation_fee: php(0), payment_options: [{ ...atClinic, at_clinic_due: php(0) }, allOnline] }, ['Consultation fee: was ₱1,000.00, now none', 'Pay at the clinic: was ₱1,000.00, now none']],
])('lists a change of %s', async (_, was, now, lines) => {
  routes[TERMS] = [ok<Terms>(terms(was)), ok<Terms>(terms({ ...was, ...now, terms_hash: 'hash-2' }))];
  routes['POST /appointments'] = [refuse(409, 'INVALID_STATE_TRANSITION', 'The terms changed.', 'terms_changed')];
  await review();
  await pick(/Pay everything online/);
  await press('Reserve this time');
  const items = [...(await screen.findByRole('alert')).querySelectorAll('li')].map((li) => li.textContent);
  for (const line of lines) expect(items).toContain(line);
});

it('says the free-cancellation sentence as it is where one way is at the clinic', async () => {
  routes[TERMS] = [ok<Terms>(terms({ payment_options: [atClinic, allOnline] }))];
  await review();
  await screen.findByRole('radio', { name: /Pay at the clinic/ });
  expect(screen.getByText(/^You can cancel for free until /)).toBeTruthy();
  expect(page()).not.toContain('If you pay online');
});

it('shows a waived follow-up fee as waived, with why', async () => {
  routes[TERMS] = [ok<Terms>(terms({ reservation_fee: php(0), follow_up_reduction: php(20000), payment_options: [atClinic] }))];
  await review();
  await screen.findByText('Follow-up visit: you do not pay the ₱200.00 reservation fee, because our records show an earlier completed visit.');
  expect(page()).toContain('Reservation feeWaived');
});

// B-2 (qa-fees26): where every way to pay is online, the button reserves before a way is chosen.
it.each<[string, Terms['payment_options'], string]>([
  ['every way is online', [feeOnline, allOnline], 'Reserve this time'],
  ['one way is at the clinic', [atClinic, allOnline], 'Book this time'],
])('names the button before a way is chosen where %s', async (_, payment_options, name) => {
  routes[TERMS] = [ok<Terms>(terms({ payment_options }))];
  await review();
  await screen.findByRole('radio', { name: /Pay everything online/ });
  expect(screen.getByRole('button', { name })).toBeTruthy();
});

// The wording table of qa-fees26: texts that no earlier test reads.
describe('one wording with the phone app', () => {
  it('names the payer who pays themselves, and says the payment sentence without terms too', async () => {
    delete routes[TERMS];
    await review();
    expect(screen.getByRole('radio', { name: 'I will pay myself' })).toBeTruthy();
    expect(screen.getByText(PAYS)).toBeTruthy();
    expect(page()).not.toContain('Self-pay');
  });

  it('says that nothing more happens to a request whose time to answer has passed', async () => {
    await view({ status: 'PENDING_CONFIRMATION', confirm_by: '2026-01-04T01:00:00Z', fee: php(0) });
    expect(page()).toMatch(/The clinic had until .*Jan 4, 2026.* to answer\. This request is ending\. You do not have a visit\./);
    expect(page()).not.toContain('not confirmed yet');
  });

  it('labels the amount of a completed visit and the payer on the visit page', async () => {
    routes['GET /appointments/a1/payment'] = [noPayment];
    await view({ status: 'COMPLETED', due_at_clinic: php(80000) });
    expect(page()).toContain('Still to pay at the clinic₱800.00');
    expect(page()).toContain('PaymentI will pay myself');
  });

  it('says that a payment has not been received', async () => {
    routes['GET /appointments/a1/payment'] = [noPayment];
    await view({ status: 'CONFIRMED', allowed_actions: ['cancel'], paid_online: php(0), due_online: php(20000), due_at_clinic: php(80000), cancellation_preview: { refund_eligibility: null, refund_request_amount: null, free_cancel_until: null } });
    await press('Cancel appointment');
    await screen.findByText('We have not received an online payment for this visit. If you have paid, contact the clinic.');
  });

  it('says that a free-cancellation time has ended before booking', async () => {
    routes[TERMS] = [ok<Terms>(terms({ payment_options: [allOnline], cancellation: { rule: 'DEADLINE', free_cancellation_hours: 24, free_cancel_until: '2026-01-04T01:00:00Z', kept_after_deadline: php(20000) } }))];
    await review();
    await screen.findByText(/^Free cancellation for this time ended on .*Jan 4, 2026.*\. If you paid online and cancel, ₱200\.00 is not returned\. If you paid more, cancelling sends a refund request for the rest, which staff must approve\. If the clinic or doctor cancels, nothing is kept\.$/);
  });
});

// Booking fees increment 18, second part (booking-fees-wording-2.md).
const manual = <T extends object>(option: T) => ({ ...option, approval_mode: 'MANUAL' as const });
const BY_HAND = 'First you pay online. Then the clinic must approve your request before your visit is confirmed. If the clinic declines or does not answer in time, all the money you paid is returned. If you do not pay in time, the time is released and you do not have a visit. Online payment is still being set up and may not work yet.';
const CANCEL_BY_HAND = 'If you cancel before the clinic answers, all the money you paid is returned. After the clinic approves: you can cancel for free until ';
const THEN_APPROVES = 'After you pay, the clinic must still approve your request.';
const WAIVED = 'The clinic waived the reservation fee. You pay at the clinic.';
type Pay = Data<'/appointments/{id}/payment'>;
const paidPayment = (over: Partial<Pay> = {}): Pay => ({ id: 'pay1', payable_type: 'APPOINTMENT', payable_id: 'a1', method: 'GCASH', amount: php(20000), status: 'PAID', appointment_status: 'CANCELLED', under_review: false, can_start_payment: false, cancel_requested: false, expires_at: holdEnds, paid_at: holdEnds, next_action: null, refund: null, ...over });
const refund = (status: NonNullable<Pay['refund']>['status']) => ({ status, amount: php(20000), reason_code: 'BOOKING_NOT_APPROVED' });
const paidOnline = { paid_online: php(20000), due_online: php(0), due_at_clinic: php(80000) };
const list = async (...visits: Partial<Detail>[]) => {
  routes['GET /appointments'] = [ok<Data<'/appointments'>>(visits.map((v, i) => anAppointment({ id: `a${i + 1}`, ...v })))];
  render(<SessionProvider><AppointmentList /></SessionProvider>);
  await screen.findAllByRole('listitem');
};

describe('a clinic that approves by hand, paid online', () => {
  it('says before booking that the payment comes first and what each cancel returns', async () => {
    routes[TERMS] = [ok<Terms>(terms({ approval_mode: 'MANUAL', payment_options: [manual(feeOnline), manual(allOnline)] }))];
    await review();
    await screen.findByText(BY_HAND);
    expect(page()).toContain(CANCEL_BY_HAND);
    expect(page()).not.toContain('confirmed only after you pay');
    await pick(/Pay the reservation fee:/);
    expect(screen.getByText(BY_HAND)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reserve this time' })).toBeTruthy();
  });

  it('follows the choice where paying at the clinic is also offered', async () => {
    routes[TERMS] = [ok<Terms>(terms({ approval_mode: 'MANUAL', payment_options: [manual(atClinic), manual(allOnline)] }))];
    await review();
    await screen.findByRole('radio', { name: /Pay at the clinic/ });
    expect(screen.getByRole('button', { name: 'Send booking request' })).toBeTruthy();
    await pick(/Pay everything online/);
    expect(screen.getByRole('button', { name: 'Reserve this time' })).toBeTruthy();
    expect(screen.getByText(BY_HAND)).toBeTruthy();
    await pick(/Pay at the clinic/);
    expect(screen.getByRole('button', { name: 'Send booking request' })).toBeTruthy();
    expect(page()).not.toContain('First you pay online');
    expect(page()).not.toContain('before the clinic answers');
  });

  it.each<[string, Terms['approval_mode'], boolean]>([['approves by hand', 'MANUAL', true], ['confirms by itself', 'AUTO', false]])('tells the unpaid booking what follows the payment where the clinic %s', async (_, approval_mode, says) => {
    routes[TERMS] = [ok<Terms>(terms({ approval_mode, payment_options: [says ? manual(allOnline) : allOnline] }))];
    routes['POST /appointments'] = [booked({ status: 'PENDING_PAYMENT', hold_expires_at: holdEnds, due_at_clinic: php(0), paid_online: php(0), due_online: php(100000) })];
    await review();
    await press('Reserve this time');
    await screen.findByRole('heading', { name: 'Waiting for payment (not confirmed)' });
    expect(page()).toContain('this is not confirmed until your payment is');
    expect(page().includes(THEN_APPROVES)).toBe(says);
    expect(page()).toContain('Still to pay online₱1,000.00');
    expect(page()).not.toContain('To pay at the clinic');
  });

  it.each<[string, string]>([
    ['2027-01-04T01:00:00Z', 'We received your payment. Your visit is not confirmed yet. The clinic has until Mon, Jan 4, 2027, 9:00 AM (Philippine time) to answer. If it does not, the request ends and all the money you paid is returned.'],
    ['2026-01-04T01:00:00Z', 'The clinic had until Sun, Jan 4, 2026, 9:00 AM (Philippine time) to answer. This request is ending. You do not have a visit. All the money you paid is returned.'],
  ])('says what waits after payment, on the visit and in the list (deadline %s)', async (confirm_by, text) => {
    routes['GET /appointments/a1/payment'] = [ok<Pay>(paidPayment({ appointment_status: 'PENDING_CONFIRMATION' }))];
    await view({ status: 'PENDING_CONFIRMATION', confirm_by, ...paidOnline });
    expect(screen.getByText(text)).toBeTruthy();
    cleanup();
    await list({ status: 'PENDING_CONFIRMATION', confirm_by, ...paidOnline });
    expect(screen.getByText(text)).toBeTruthy();
  });

  it('says that cancelling a waiting request returns all the money, with no staff approval', async () => {
    routes['GET /appointments/a1/payment'] = [ok<Pay>(paidPayment({ appointment_status: 'PENDING_CONFIRMATION' }))];
    await view({ status: 'PENDING_CONFIRMATION', confirm_by: '2027-01-04T01:00:00Z', allowed_actions: ['cancel'], ...paidOnline, cancellation_preview: { refund_eligibility: 'FULL', refund_request_amount: php(20000), free_cancel_until: '2027-01-04T01:00:00Z', refund_by_itself: true } });
    await press('Cancel appointment');
    await screen.findByText('Cancelling returns all the money you paid: ₱200.00.');
    expect(page()).not.toMatch(/[Ss]taff/);
  });

  const DECLINED = 'The clinic declined this request. You do not have a visit.';
  const UNANSWERED = 'The clinic did not answer in time, so this request ended. You do not have a visit.';
  const TOO_LATE = 'Your payment came too late for the clinic to answer before the visit, so this request ended. You do not have a visit.';
  const ENDS: [string, Partial<Detail>, string, string][] = [
    ['declined', { status: 'CANCELLED', cancellation_reason: 'BOOKING_DECLINED' }, DECLINED, 'Declined by the clinic'],
    ['unanswered', { status: 'EXPIRED', expiry_reason: 'CLINIC_DID_NOT_ANSWER' }, UNANSWERED, 'Not answered in time'],
    ['paid too late', { status: 'EXPIRED', expiry_reason: 'PAYMENT_TOO_LATE_FOR_CLINIC' }, TOO_LATE, 'Paid too late'],
  ];
  const ended = () => screen.getByRole('link', { name: 'Book another time' }).closest('p')!.textContent;

  it.each(ENDS)('says of a paid request that was %s what the payment shows about the money', async (_, over, text, label) => {
    routes['GET /appointments/a1/payment'] = [ok<Pay>(paidPayment({ refund: refund('APPROVED') }))];
    await view({ ...over, paid_online: php(20000), due_online: php(0), due_at_clinic: php(0) });
    await waitFor(() => expect(ended()).toBe(`${text} The money you paid is being returned. Book another time`));
    expect(screen.getByText(label)).toBeTruthy();
    // The request ended for a reason of its own, not because a reservation ran out.
    expect(page()).not.toContain('The reserved time has ended');
    cleanup();
    await list(over);
    expect(screen.getByText(label)).toBeTruthy();
  });

  it.each<[string, Pay['refund'], string]>([
    ['succeeded', refund('SUCCEEDED'), ' The money you paid was returned.'],
    ['is processing', refund('PROCESSING'), ' The money you paid is being returned.'],
    ['failed', refund('FAILED'), ''],
    ['was refused', refund('REJECTED'), ''],
    ['waits for staff', refund('REQUESTED'), ''],
    ['is not there', null, ''],
  ])('promises only what the refund shows when it %s', async (_, r, money) => {
    routes['GET /appointments/a1/payment'] = [ok<Pay>(paidPayment({ refund: r }))];
    await view({ status: 'CANCELLED', cancellation_reason: 'BOOKING_DECLINED', paid_online: php(20000), due_online: php(0), due_at_clinic: php(0) });
    await screen.findByRole('heading', { name: 'Payment' });
    await waitFor(() => expect(screen.queryByText('Checking payment…')).toBeNull());
    expect(ended()).toBe(`${DECLINED}${money} Book another time`);
  });

  it.each<[string, Partial<Data<'/payments/latest'>>, Partial<Detail> | null, string, string]>([
    ['waiting', { appointment_status: 'PENDING_CONFIRMATION' }, { status: 'PENDING_CONFIRMATION', confirm_by: '2027-01-04T01:00:00Z', ...paidOnline }, 'We received your payment. Your visit is not confirmed yet.', 'Waiting for the clinic (not confirmed)'],
    ['paid too late', { appointment_status: 'EXPIRED', expiry_reason: 'PAYMENT_TOO_LATE_FOR_CLINIC', refund: refund('APPROVED') }, { status: 'EXPIRED', expiry_reason: 'PAYMENT_TOO_LATE_FOR_CLINIC' }, `${TOO_LATE} The money you paid is being returned.`, 'Paid too late'],
    ['unanswered, visit unread', { appointment_status: 'EXPIRED', expiry_reason: 'CLINIC_DID_NOT_ANSWER', refund: refund('SUCCEEDED') }, null, `${UNANSWERED} The money you paid was returned.`, 'Not answered in time'],
  ])('says it on the payment return page too: %s', async (_, payment, visit, text, label) => {
    routes['GET /payments/latest'] = [ok<Data<'/payments/latest'>>(paidPayment(payment))];
    routes['GET /appointments/a1'] = visit ? [ok<Detail>(anAppointment(visit))] : ['network'];
    render(<SessionProvider><PaymentReturn /></SessionProvider>);
    await screen.findByText(`Visit: ${label}`);
    expect(page()).toContain(text);
  });
});

describe('a fee the clinic waived', () => {
  const waived = { reservation_fee_waived_by_clinic: true, due_at_clinic: php(100000) };

  it.each(['CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS', 'INTERRUPTED'] as const)('says so on a %s visit and in the list', async (status) => {
    routes['GET /appointments/a1/payment'] = [noPayment];
    await view({ status, ...waived });
    expect(screen.getByText(WAIVED)).toBeTruthy();
    cleanup();
    await list({ status, ...waived });
    expect(screen.getByText(WAIVED)).toBeTruthy();
  });

  it('says only that it was waived on a completed visit and in the list', async () => {
    routes['GET /appointments/a1/payment'] = [noPayment];
    await view({ status: 'COMPLETED', ...waived });
    expect(screen.getByText('The clinic waived the reservation fee.')).toBeTruthy();
    expect(page()).not.toContain('You pay at the clinic');
    cleanup();
    await list({ status: 'COMPLETED', ...waived });
    expect(screen.getByText('The clinic waived the reservation fee.')).toBeTruthy();
    expect(page()).not.toContain('You pay at the clinic');
  });

  it.each(['CANCELLED', 'NO_SHOW', 'EXPIRED'] as const)('does not speak of paying on a %s visit', async (status) => {
    routes['GET /appointments/a1/payment'] = [noPayment];
    await view({ status, ...waived, due_at_clinic: php(0) });
    expect(page()).not.toContain('waived');
  });
});

// Booking fees: the visit read says who approves (approval_mode), and a completed visit's waived fee.
describe('a visit whose clinic approves by hand, by the visit read alone', () => {
  const PAY_GONE = 'This visit can no longer be paid for here. The clinic may not have enough time left to answer before it. Book another time, or contact the clinic.';
  const unpaid: Partial<Detail> = { status: 'PENDING_PAYMENT', hold_expires_at: holdEnds, paid_online: php(0), due_online: php(20000), due_at_clinic: php(80000) };

  it('says on the visit page that the request still needs approval after paying', async () => {
    routes['GET /appointments/a1/payment'] = [noPayment];
    await view({ ...unpaid, approval_mode: 'MANUAL', allowed_actions: ['pay'] });
    await screen.findByText(/To send your request to the clinic, pay ₱200\.00\./);
    expect(page()).toContain(THEN_APPROVES);
    expect(page()).not.toContain('To confirm this appointment');
  });

  it.each<[string, Partial<Detail>]>([['confirms by itself', { approval_mode: 'AUTO' }], ['is not named', {}]])('stays as before where the clinic %s', async (_, over) => {
    routes['GET /appointments/a1/payment'] = [noPayment];
    await view({ ...unpaid, ...over, allowed_actions: ['pay'] });
    await screen.findByText(/To confirm this appointment, pay ₱200\.00\./);
    expect(page()).not.toContain(THEN_APPROVES);
    cleanup();
    await view({ ...unpaid, ...over });
    await screen.findByText(/Online payment is not available right now/);
    expect(page()).not.toContain(PAY_GONE);
  });

  it('does not tell a patient whose payment is being checked to book again', async () => {
    routes['GET /appointments/a1/payment'] = [ok<Pay>(paidPayment({ appointment_status: 'PENDING_PAYMENT', under_review: true }))];
    await view({ ...unpaid, approval_mode: 'MANUAL' });
    await screen.findByText(/We received a payment that does not match the amount/);
    expect(page()).not.toContain(PAY_GONE);
  });

  it('shows the ordinary unpaid text once the reservation has ended', async () => {
    routes['GET /appointments/a1/payment'] = [noPayment];
    await view({ ...unpaid, approval_mode: 'MANUAL', hold_expires_at: '2026-01-04T01:00:00Z' });
    await screen.findByText(/The reservation ended at/);
    expect(page()).not.toContain(PAY_GONE);
  });
});

describe('refusals and the payment read', () => {
  it('asks for a reload where the server says the page is out of date and still sends no terms', async () => {
    routes[TERMS] = [refuse(404, 'NOT_FOUND', 'Not found.')];
    routes['POST /appointments'] = [refuse(409, 'INVALID_STATE_TRANSITION', 'Update.', 'update_required')];
    await review();
    await press('Reserve this time');
    expect((await screen.findByRole('alert')).textContent).toBe('This page is out of date, so nothing was booked. Reload the page, then try again.');
    expect(sent(TERMS)).toHaveLength(2);
    expect(sent('POST /appointments')).toHaveLength(1);
  });

  const CHANGED = 'The price or rules changed, so nothing was booked. Check the changes, then try again.';

  it('reads the terms again after update_required, shows them and lets the person choose', async () => {
    routes[TERMS] = [refuse(404, 'NOT_FOUND', 'Not found.'), ok<Terms>(terms())];
    routes['POST /appointments'] = [refuse(409, 'INVALID_STATE_TRANSITION', 'Update.', 'update_required'), booked({ status: 'PENDING_PAYMENT', hold_expires_at: holdEnds })];
    await review();
    const button = await screen.findByRole('button', { name: 'Reserve this time' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect((await screen.findByRole('alert')).textContent).toBe(CHANGED);
    await screen.findByRole('radio', { name: /Pay everything online/ });
    expect(page()).not.toContain('out of date');
    expect(sent('POST /appointments')).toHaveLength(1);
    await pick(/Pay everything online/);
    await press('Reserve this time');
    await screen.findByRole('heading', { name: 'Waiting for payment (not confirmed)' });
    const [first, second] = sent('POST /appointments');
    expect(second.body).toEqual({ reservation_id: 'r1', payer_type: 'SELF_PAY', accepted_terms: 'hash-1', payment_choice: 'FULL_ONLINE' });
    expect(second.key).not.toBe(first.key);
  });

  it('after update_required and a failed terms read, shows the terms once a retry reads them', async () => {
    routes[TERMS] = [refuse(404, 'NOT_FOUND', 'Not found.'), 'network', ok<Terms>(terms())];
    routes['POST /appointments'] = [refuse(409, 'INVALID_STATE_TRANSITION', 'Update.', 'update_required')];
    await review();
    await press('Reserve this time');
    await press('Check the terms again');
    await screen.findByRole('radio', { name: /Pay everything online/ });
    expect(page()).toContain(CHANGED);
    expect(sent('POST /appointments')).toHaveLength(1);
  });

  const unpaid: Partial<Detail> = { status: 'PENDING_PAYMENT', hold_expires_at: holdEnds, paid_online: php(0), due_online: php(20000), due_at_clinic: php(80000) };

  it('says that it is too late to pay, and offers no payment any more', async () => {
    routes['GET /appointments/a1/payment'] = [noPayment];
    routes['POST /payments'] = [refuse(409, 'INVALID_STATE_TRANSITION', 'Too close.', 'approval_time_passed')];
    routes['GET /appointments/a1'] = [ok<Detail>(anAppointment({ ...unpaid, allowed_actions: ['pay'] })), ok<Detail>(anAppointment(unpaid))];
    render(<SessionProvider><AppointmentView id="a1" /></SessionProvider>);
    fireEvent.change(await screen.findByLabelText('Payment method'), { target: { value: 'GCASH' } });
    await press('Continue to payment');
    await screen.findByText('It is too late for the clinic to answer before this visit, so it can no longer be paid for. Book another time.');
    await waitFor(() => expect(screen.queryByLabelText('Payment method')).toBeNull());
    expect(page()).not.toContain('Try again later');
    expect(screen.getByRole('link', { name: 'Book another time' })).toBeTruthy();
  });

  it.each<[string, Reply]>([
    ['a proxy', [404, { message: 'proxy' }]],
    ['success false and no code', [404, { success: false, message: 'proxy' }]],
    ['another code', refuse(404, 'ROUTE_NOT_FOUND', 'No route.')],
  ])('could not check, never "no payment", after a 404 from %s', async (_, reply) => {
    routes['GET /appointments/a1/payment'] = [reply];
    await view({ ...unpaid, allowed_actions: ['pay'] });
    await screen.findByText('We could not check the payment. Do not pay again until you can see it here.');
    expect(screen.queryByLabelText('Payment method')).toBeNull();
  });

  it('shows the amounts of a visit paid in full online', async () => {
    routes['GET /appointments/a1/payment'] = [noPayment];
    await view({ status: 'CONFIRMED', paid_online: php(100000), due_online: php(0), due_at_clinic: php(0) });
    expect(page()).toContain('Paid online₱1,000.00');
    expect(page()).not.toMatch(/To pay at the clinic|Still to pay online|You did not pay/);
  });
});

// N-5 (check-fees26): a deadline passes on an open page, and the server's clock decides when.
// Booking fees increment 13, clients (booking-fees-wording-3.md).
describe('why a visit cannot be paid online', () => {
  const unpaid: Partial<Detail> = { status: 'PENDING_PAYMENT', approval_mode: 'MANUAL', hold_expires_at: holdEnds, paid_online: php(0), due_online: php(20000), due_at_clinic: php(80000) };
  const TOO_LATE = 'It is too late for the clinic to answer before this visit, so it can no longer be paid for. Book another time.';
  const UNAVAILABLE = 'Online payment is not available right now. Your appointment is not confirmed. Try again later, or contact the clinic.';
  const NOT_PAYER = 'Only the patient, or the person who manages their care here, can pay for this visit.';
  const REVIEW = 'We received a payment that does not match the amount. Our finance team is checking it. Do not pay again.';
  const OPEN_PAY: Partial<Pay> = { status: 'PENDING', appointment_status: 'PENDING_PAYMENT', paid_at: null };
  const contradicts = /can no longer be paid for here|If you cannot pay online|After you pay|We cannot offer a payment page|pay another way/;
  const reads = () => sent('GET /appointments/a1').length;

  it.each([['approval_time_passed', TOO_LATE], ['online_payment_unavailable', UNAVAILABLE], ['not_the_payer', NOT_PAYER], ['payment_under_review', REVIEW]] as const)('says %s once, with no contradiction', async (pay_blocked_reason, text) => {
    routes['GET /appointments/a1/payment'] = [noPayment];
    await view({ ...unpaid, pay_blocked_reason });
    await waitFor(() => expect(screen.getAllByText(text)).toHaveLength(1));
    expect(page()).toContain('You do not have a visit yet');
    expect(page()).not.toMatch(contradicts);
    expect(screen.queryByLabelText('Payment method')).toBeNull();
    expect(screen.queryAllByRole('link', { name: 'Book another time' })).toHaveLength(pay_blocked_reason === 'approval_time_passed' ? 1 : 0);
  });

  it('says it also to a caller who may not read the payment', async () => {
    routes['GET /appointments/a1/payment'] = [refuse(403, 'FORBIDDEN', 'No.')];
    await view({ ...unpaid, pay_blocked_reason: 'not_the_payer' });
    await screen.findByText(NOT_PAYER);
  });

  it('shows the ended reservation where the server says the hold expired', async () => {
    routes['GET /appointments/a1/payment'] = [noPayment];
    await view({ ...unpaid, pay_blocked_reason: 'hold_expired' });
    await screen.findByRole('link', { name: 'Book a new time' });
    expect(page()).toContain('The reservation ended at');
    expect(page()).not.toContain('Online payment is not available');
  });

  it('offers no other time while finance checks a payment, even after the reservation ended', async () => {
    routes['GET /appointments/a1/payment'] = [ok<Pay>(paidPayment({ appointment_status: 'PENDING_PAYMENT', under_review: true }))];
    await view({ ...unpaid, hold_expires_at: '2026-01-04T01:00:00Z', pay_blocked_reason: 'payment_under_review' });
    await screen.findByText(REVIEW);
    expect(screen.getAllByText(REVIEW)).toHaveLength(1);
    expect(page()).not.toMatch(/Book again|Book a new time|Book another time/);
  });

  it('says too late instead of the old line while a payment is open', async () => {
    routes['GET /appointments/a1/payment'] = [ok<Pay>(paidPayment(OPEN_PAY))];
    await view({ ...unpaid, pay_blocked_reason: 'approval_time_passed' });
    await screen.findByText('Your GCash payment of ₱200.00 is not confirmed yet.');
    expect(screen.getAllByText(TOO_LATE)).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel this payment' }));
    expect(page()).not.toMatch(contradicts);
  });

  it('gives the general text and reads the visit again once for not_awaiting_payment', async () => {
    routes['GET /appointments/a1/payment'] = [noPayment];
    await view({ ...unpaid, pay_blocked_reason: 'not_awaiting_payment' });
    await screen.findByText(UNAVAILABLE);
    await waitFor(() => expect(reads()).toBe(2));
    expect(screen.getAllByText(UNAVAILABLE)).toHaveLength(1);
  });

  it('keeps the general text where no reason is sent (an older server)', async () => {
    routes['GET /appointments/a1/payment'] = [noPayment];
    await view(unpaid);
    await screen.findByText(UNAVAILABLE);
    expect(page()).not.toContain('can no longer be paid for here');
  });

  it('says the reason after booking', async () => {
    routes['POST /appointments'] = [booked({ status: 'PENDING_PAYMENT', hold_expires_at: holdEnds })];
    routes['GET /appointments/a1'] = [ok<Detail>(anAppointment({ ...unpaid, pay_blocked_reason: 'not_the_payer' }))];
    await review();
    await pick(/Pay everything online/);
    await press('Reserve this time');
    await screen.findByText(NOT_PAYER);
    expect(page()).not.toMatch(contradicts);
    expect(page()).not.toContain('Online payment is not available right now. Your');
  });

  it('does not offer a new payment on the return page where the visit says why it cannot be paid', async () => {
    routes['GET /payments/latest'] = [ok<Data<'/payments/latest'>>(paidPayment({ status: 'FAILED', appointment_status: 'PENDING_PAYMENT', paid_at: null, can_start_payment: true }))];
    routes['GET /appointments/a1'] = [ok<Detail>(anAppointment({ ...unpaid, pay_blocked_reason: 'approval_time_passed' }))];
    render(<SessionProvider><PaymentReturn /></SessionProvider>);
    await screen.findByText(/The payment did not go through/);
    expect(page()).not.toContain('You can start a new payment');
  });
});

describe('payments recorded at the clinic', () => {
  const noPay = () => { routes['GET /appointments/a1/payment'] = [noPayment]; };
  const NOTE = 'The clinic recorded these payments. If something is wrong, contact the clinic. This is not an official receipt.';
  const desk = (id: string, amount: number, method: NonNullable<Detail['desk_payments']>[number]['method']) => ({ id, amount_collected: amount, currency: 'PHP', method, recorded_at: '2027-01-05T03:00:00Z' });
  const part: Partial<Detail> = { status: 'COMPLETED', paid_at_clinic: php(50000), due_at_clinic: php(30000), desk_payments: [desk('d1', 20000, 'CASH'), desk('d2', 10000, 'CARD'), desk('d3', 15000, 'BANK_TRANSFER'), desk('d4', 5000, 'OTHER')] };

  it('shows what was paid, what is left and each recorded payment on the visit page', async () => {
    noPay();
    await view(part);
    expect(page()).toContain('Paid at the clinic₱500.00');
    expect(page()).toContain('Still to pay at the clinic₱300.00');
    const lines = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(lines).toEqual(['Tue, Jan 5, 2027 · Cash · ₱200.00', 'Tue, Jan 5, 2027 · Card · ₱100.00', 'Tue, Jan 5, 2027 · Bank transfer · ₱150.00', 'Tue, Jan 5, 2027 · Other · ₱50.00']);
    expect(screen.getByText(NOTE)).toBeTruthy();
    expect(page()).not.toMatch(/paid in full/i);
  });

  it('shows the same two amounts in the list', async () => {
    await list(part);
    expect(page()).toContain('Paid at the clinic: ₱500.00');
    expect(page()).toContain('Still to pay at the clinic: ₱300.00');
  });

  it('says nothing about a rest where nothing is left, also after a waived fee', async () => {
    noPay();
    await view({ status: 'COMPLETED', reservation_fee_waived_by_clinic: true, paid_at_clinic: php(100000), due_at_clinic: php(0), desk_payments: [desk('d1', 100000, 'CASH')] });
    expect(page()).toContain('Paid at the clinic₱1,000.00');
    expect(screen.getByText('The clinic waived the reservation fee.')).toBeTruthy();
    expect(page()).not.toMatch(/Still to pay|To pay at the clinic|paid in full|You pay at the clinic/i);
  });

  it('shows nothing of it where the server sends nothing', async () => {
    noPay();
    await view({ status: 'COMPLETED' });
    expect(page()).not.toMatch(/Paid at the clinic|Still to pay|recorded these payments/);
  });
});

// Last in the file: its server clock stays with the module.
describe('deadline texts on an open page', () => {
  // Last in this file: a Date header sets the server's clock for every later test.
  const at = (offset: number) => new Date(Date.now() + offset).toISOString();
  /** The answer of a server whose clock is `ahead` of this device's. */
  const served = (detail: Partial<Detail>, ahead = 0): Reply => [200, { success: true, data: anAppointment({ fee: php(0), ...detail }), meta: {}, message: null }, { Date: new Date(Date.now() + ahead).toUTCString() }];
  const show = async (reply: Reply) => {
    routes['GET /appointments/a1'] = [reply];
    render(<SessionProvider><AppointmentView id="a1" /></SessionProvider>);
    await screen.findByRole('heading', { name: 'Appointment MCTEST2345' });
  };

  it('changes the clinic’s deadline text when the deadline passes', async () => {
    await show(served({ status: 'PENDING_CONFIRMATION', confirm_by: at(2500) }));
    expect(page()).toContain('The clinic has until');
    await waitFor(() => expect(page()).toContain('The clinic had until'), { timeout: 5000 });
  });

  it('changes it in the list too', async () => {
    routes['GET /appointments'] = [ok<Data<'/appointments'>>([anAppointment({ status: 'PENDING_CONFIRMATION', confirm_by: at(2500) })])];
    render(<SessionProvider><AppointmentList /></SessionProvider>);
    await screen.findByText(/The clinic has until/);
    await screen.findByText(/The clinic had until/, undefined, { timeout: 5000 });
  });

  it('changes the reservation text when the reservation ends', async () => {
    routes['GET /appointments/a1/payment'] = [noPayment];
    await show(served({ status: 'PENDING_PAYMENT', hold_expires_at: at(2500) }));
    expect(page()).toContain('The time is reserved until');
    await waitFor(() => expect(page()).toContain('The reservation ended at'), { timeout: 5000 });
  });

  it('keeps an open request open on a device whose clock is two hours fast', async () => {
    await show(served({ status: 'PENDING_CONFIRMATION', confirm_by: at(-3600_000) }, -7200_000));
    expect(page()).toContain('The clinic has until');
    expect(page()).not.toContain('You do not have a visit');
  });

  it('still offers payment on a device whose clock is two hours fast', async () => {
    routes['GET /appointments/a1/payment'] = [noPayment];
    await show(served({ status: 'PENDING_PAYMENT', hold_expires_at: at(-3600_000), fee: php(100000), allowed_actions: ['pay'] }, -7200_000));
    await screen.findByText(/To confirm this appointment, pay/);
    expect(page()).toContain('The time is reserved until');
    expect(page()).not.toContain('The reservation ended');
  });

  it('says that a request ended on a device whose clock is two hours slow', async () => {
    await show(served({ status: 'PENDING_CONFIRMATION', confirm_by: at(3600_000) }, 7200_000));
    expect(page()).toContain('The clinic had until');
  });
});
