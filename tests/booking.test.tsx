import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppointmentList } from '@/components/patient/AppointmentList';
import { AppointmentView } from '@/components/patient/AppointmentView';
import { BookingFlow } from '@/components/patient/BookingFlow';
import { ApiError } from '@/lib/api';
import { formatFee, formatTime, formatWhen, freeCancelAfterAccept, keepsKey, unpaidMessage } from '@/lib/appointments';
import { afterSignIn, signInHref, withNext } from '@/lib/next';
import { SessionProvider } from '@/lib/session';
import { aProfile, anAccount, type Card, type Data, type Schema } from './contract';

const DOCTOR = '01a1ed01-0000-7000-8000-00000000d001';
const SLOT = '01a1ed01-0000-7000-8000-0000000005a1';
const APPOINTMENT = '01a1ed01-0000-7000-8000-0000000000a1';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(`slot=${SLOT}`),
}));

const inTwoDays = new Date(Date.now() + 2 * 86400_000).toISOString();
const slot: Schema<'AvailabilitySlotResource'> = { slot_id: SLOT, starts_at: inTwoDays, ends_at: inTwoDays, local_date: inTwoDays.slice(0, 10), timezone: 'Asia/Manila', clinic_location_id: 'l1', doctor_service_id: 'sv1', service_name: 'Consultation', consultation_type: 'IN_PERSON', doctor_service_mode_id: 'm1' };
type Detail = Data<'/appointments/{id}'>;
type List = Data<'/appointments'>;
type Me = Data<'/auth/me'>;
type Held = Data<'/availability/holds', 'post'>;
type Times = Data<'/doctors/{doctorId}/availability'>;
type Booked = Data<'/appointments', 'post'>;
type Released = Data<'/availability/holds/{reservationId}', 'delete'>;
const holdEnds = new Date(Date.now() + 600_000).toISOString();
const appointment: Detail = { id: APPOINTMENT, reference_code: 'MCTEST2345', status: 'PENDING_PAYMENT', consultation_type: 'IN_PERSON', starts_at: inTwoDays, ends_at: inTwoDays, timezone: 'Asia/Manila', patient: { id: 'p1', first_name: 'Juan', last_name: 'Testpatient' }, doctor: { id: DOCTOR, display_name: 'Dr. Test' }, location: { id: 'l1', name: 'Branch', clinic_id: 'c1', clinic_name: 'Test Clinic' }, service: { id: 'sv1', name: 'Consultation' }, payer_type: 'SELF_PAY', fee: { amount: 65000, currency: 'PHP' }, hold_expires_at: holdEnds, cancelled_by_party: null, cancellation_reason: null, refund_eligibility: null, needs_rescheduling: false, checked_in_at: null, history: [], reschedule_proposal: null, has_open_reschedule_proposal: false, reservation_fee_waived_by_clinic: false, coverage: null, clinic_payment: null, allowed_actions: ['cancel'], doctor_service_mode_id: 'm1' };

type Reply = [number, object] | 'network' | 'hang';
const ok = <T = never,>(data: NoInfer<T>, status = 200): Reply => [status, { success: true, data, meta: {}, message: null }];
const refuse = (status: number, code: string, message: string, reason_code?: string): Reply => [status, { success: false, code, message, errors: {}, reason_code }];

let routes: Record<string, Reply[]>;
let calls: { route: string; key: string | undefined; body: unknown }[];

beforeEach(() => {
  calls = [];
  routes = {
    'GET /auth/me': [ok<Me>(anAccount())],
    [`GET /doctors/${DOCTOR}/availability`]: [ok<Times>([slot])],
    'GET /appointments': [ok<List>([])],
    'GET /patients/me/dependents': [ok<Data<'/patients/me/dependents'>>([{ id: 'dep1', first_name: 'Mia', middle_name: null, last_name: 'Testpatient', date_of_birth: null, sex: null, relationship: 'CHILD', authorized_at: null }])],
    'POST /availability/holds': [ok<Held>({ reservation_id: 'r1', slot_id: SLOT, starts_at: inTwoDays, ends_at: inTwoDays, expires_at: holdEnds }, 201)],
  };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname.replace('/api/v1', '');
    if (path === '/sanctum/csrf-cookie') return new Response(null, { status: 204 });
    const route = `${init.method ?? 'GET'} ${path}`;
    calls.push({ route, key: (init.headers as Record<string, string>)?.['Idempotency-Key'], body: init.body ? JSON.parse(String(init.body)) : undefined });
    const queue = routes[route] ?? [refuse(404, 'NOT_FOUND', 'Not found.')];
    const reply = queue.length > 1 ? queue.shift()! : queue[0];
    if (reply === 'network') throw new TypeError('offline');
    if (reply === 'hang') return new Promise<Response>(() => {});
    return Response.json(reply[1], { status: reply[0] });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const flow = (fee = '₱650.00') => render(<SessionProvider><BookingFlow doctorId={DOCTOR} doctorName="Dr. Test" services={[{ id: 'sv1', name: 'Consultation', minutes: 20, fee }]} locations={[{ id: 'l1', label: 'Test Clinic' }]} /></SessionProvider>);
const press = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }));
const sent = (route: string) => calls.filter((c) => c.route === route);

describe('helpers', () => {
  it('formats the server fee without doing sums on it', () => {
    expect(formatFee({ amount: 0, currency: 'PHP' })).toBe('Free');
    expect(formatFee({ amount: -50, currency: 'PHP' })).toBe('-₱0.50');
    expect(formatFee({ amount: 123456705, currency: 'PHP' })).toBe('₱1,234,567.05');
  });

  it('never calls an unpaid booking confirmed', () => {
    expect(unpaidMessage('2026-12-08T03:00:00Z', 'Asia/Manila', new Date('2026-12-08T02:50:00Z'))).toMatch(/do not have a visit.*reserved until.*11:00 AM/);
    expect(unpaidMessage('2026-12-08T03:00:00Z', 'Asia/Manila', new Date('2026-12-08T04:00:00Z'))).toMatch(/reservation ended/);
    expect(unpaidMessage(null)).not.toMatch(/paid by|pay at/);
  });

  it('reuses an Idempotency-Key only when the answer was not final', () => {
    expect(keepsKey(new TypeError('offline'))).toBe(true);
    expect(keepsKey(new ApiError(503, 'x'))).toBe(true);
    expect(keepsKey(new ApiError(409, 'x', {}, 'CONCURRENT_MODIFICATION'))).toBe(true);
    expect(keepsKey(new ApiError(409, 'x', {}, 'SLOT_UNAVAILABLE'))).toBe(false);
    for (const status of [401, 419, 429]) expect(keepsKey(new ApiError(status, 'x'))).toBe(true);
    expect(keepsKey(new ApiError(403, 'x'))).toBe(false);
  });

  it('only returns to our own pages after sign-in', () => {
    for (const bad of ['https://evil.test', '//evil.test', '/account/appointments/../../x', '/book/nope', `/book/${DOCTOR}?slot=${SLOT}&x=1`]) {
      expect(afterSignIn(`?next=${encodeURIComponent(bad)}`)).toBe('/account');
      expect(signInHref(bad)).toBe('/sign-in');
    }
    const good = `/book/${DOCTOR}?slot=${SLOT}`;
    expect(afterSignIn(`?next=${encodeURIComponent(good)}`)).toBe(good);
    expect(withNext('/register', `?next=${encodeURIComponent(good)}`)).toBe(`/register?next=${encodeURIComponent(good)}`);
  });
});

describe('booking', () => {
  it('holds for a dependant, retries an unknown outcome with the same key and says it is not confirmed', async () => {
    routes['POST /appointments'] = ['network', ok<Booked>(appointment, 201)];
    flow();
    await screen.findByRole('option', { name: 'Mia Testpatient' });
    fireEvent.change(screen.getByLabelText('Who is the visit for?'), { target: { value: 'dep1' } });
    await press('Hold this time');
    expect(await screen.findByText('Your visit is confirmed only after you pay online. If you do not pay in time, the time is released and you do not have a visit. Online payment is still being set up and may not work yet.')).toBeTruthy();
    await press('Reserve this time');
    expect(await screen.findByText(/do not know whether your booking was made/)).toBeTruthy();
    await press('Reserve this time');
    expect(await screen.findByRole('heading', { name: 'Waiting for payment (not confirmed)' })).toBeTruthy();
    expect(screen.getByText(/You do not have a visit/)).toBeTruthy();
    expect(screen.queryByText('Appointment confirmed')).toBeNull();

    expect(sent('POST /availability/holds')[0].body).toEqual({ slot_id: SLOT, patient_profile_id: 'dep1' });
    expect(sent('POST /availability/holds')[0].key).toBeTruthy();
    const [first, second] = sent('POST /appointments');
    expect(first.body).toEqual({ reservation_id: 'r1', payer_type: 'SELF_PAY' });
    expect(second.key).toBe(first.key);
  });

  it('goes back to the times when the hold ended', async () => {
    routes['POST /appointments'] = [refuse(409, 'SLOT_UNAVAILABLE', 'Your hold on this time has ended. Please choose a time again.')];
    flow();
    await press('Hold this time');
    await press('Reserve this time');
    expect(await screen.findByText(/hold on this time has ended/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Choose a time' })).toBeTruthy();
    await waitFor(() => expect(sent(`GET /doctors/${DOCTOR}/availability`)).toHaveLength(2));
  });

  it('keeps the key when the time was busy', async () => {
    routes['POST /appointments'] = [refuse(409, 'CONCURRENT_MODIFICATION', 'Busy.'), ok<Booked>({ ...appointment, status: 'CONFIRMED', fee: { amount: 0, currency: 'PHP' }, hold_expires_at: null }, 201)];
    flow('Free');
    await press('Hold this time');
    expect(screen.queryByText(/confirmed only after you pay online\. If you do not pay/)).toBeNull();
    await press('Book this time');
    expect(await screen.findByText(/busy for a moment/)).toBeTruthy();
    await press('Book this time');
    expect(await screen.findByRole('heading', { name: 'Appointment confirmed' })).toBeTruthy();
    const [first, second] = sent('POST /appointments');
    expect(second.key).toBe(first.key);
  });

  const RELEASE = 'DELETE /availability/holds/r1';
  const confirmed = ok<Booked>({ ...appointment, status: 'CONFIRMED', fee: { amount: 0, currency: 'PHP' }, hold_expires_at: null }, 201);
  const holdFree = async () => {
    flow('Free');
    await press('Hold this time');
    await screen.findByRole('heading', { name: 'Check and book' });
  };

  it('says released only after the server released the hold', async () => {
    routes[RELEASE] = [ok<Released>({ reservation_id: 'r1', status: 'RELEASED' })];
    await holdFree();
    await press('Choose another time');
    expect(await screen.findByText('The time was released.')).toBeTruthy();
  });

  it.each([['network' as Reply], [refuse(500, 'SERVER_ERROR', 'x')]])('does not say released when the release failed', async (reply) => {
    routes[RELEASE] = [reply];
    await holdFree();
    await press('Choose another time');
    expect(await screen.findByText(/could not release it; it is released automatically at .*Philippine time/)).toBeTruthy();
    expect(screen.queryByText('The time was released.')).toBeNull();
  });

  it('stays on the review when the hold is already a booking', async () => {
    routes[RELEASE] = [refuse(422, 'VALIDATION_FAILED', 'This time is already booked.')];
    await holdFree();
    await press('Choose another time');
    expect(await screen.findByText(/already booked\. Check My appointments/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Check and book' })).toBeTruthy();
  });

  const unanswered = async (release: Reply, ...bookings: Reply[]) => {
    routes['POST /appointments'] = ['network', ...bookings];
    routes[RELEASE] = [release];
    await holdFree();
    await press('Book this time');
    await screen.findByText(/do not know whether your booking was made/);
    await press('Choose another time');
  };

  it('releases the hold after an unanswered booking and never sends the booking again', async () => {
    await unanswered(ok<Released>({ reservation_id: 'r1', status: 'RELEASED' }), confirmed);
    expect(await screen.findByText(/did not book a visit/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Choose a time' })).toBeTruthy();
    expect(sent(RELEASE)).toHaveLength(1);
    expect(sent('POST /appointments')).toHaveLength(1);
  });

  it('shows the booking, with the same key, only when the release says it was made', async () => {
    await unanswered(refuse(422, 'VALIDATION_FAILED', 'This time was used for a booking.'), confirmed);
    expect(await screen.findByRole('heading', { name: 'Appointment confirmed' })).toBeTruthy();
    expect(screen.getByText(/had booked this visit/)).toBeTruthy();
    const [first, second] = sent('POST /appointments');
    expect(second.key).toBe(first.key);
  });

  it('keeps the unknown state when the release gets no answer either', async () => {
    await unanswered('network', confirmed);
    expect(await screen.findByText(/could not release this time/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Check and book' })).toBeTruthy();
    expect(sent('POST /appointments')).toHaveLength(1);
  });

  it('explains an HMO that the regulator no longer lists', async () => {
    routes['POST /appointments'] = [refuse(422, 'VALIDATION_FAILED', 'x', 'hmo_not_on_register')];
    await holdFree();
    await press('Book this time');
    expect(await screen.findByText(/official regulator does not list this HMO.*Nothing was booked/)).toBeTruthy();
  });

  it.each([
    [refuse(404, 'NOT_FOUND', 'Hold not found.'), /hold on this time has ended/],
    [refuse(409, 'SLOT_UNAVAILABLE', 'This hold was already used for a booking.'), /already used for a booking\. Check My appointments/],
  ])('returns to the times when the hold cannot be booked', async (reply, text) => {
    routes['POST /appointments'] = [reply];
    await holdFree();
    await press('Book this time');
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Choose a time' })).toBeTruthy();
  });

  it('locks the choice after an unanswered hold and resends it with the same key', async () => {
    routes['POST /availability/holds'] = ['network', routes['POST /availability/holds'][0]];
    flow();
    await press('Hold this time');
    expect(await screen.findByText(/do not know whether the time was held/)).toBeTruthy();
    expect((screen.getByLabelText('Who is the visit for?') as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByLabelText('Date') as HTMLSelectElement).disabled).toBe(true);
    await press('Try again');
    await screen.findByRole('heading', { name: 'Check and book' });
    const [first, second] = sent('POST /availability/holds');
    expect(second).toEqual(first);
  });

  it('keeps the hold key when a retry of an unanswered hold is throttled', async () => {
    routes['POST /availability/holds'] = ['network', refuse(429, 'RATE_LIMITED', 'x'), routes['POST /availability/holds'][0]];
    flow();
    await press('Hold this time');
    await screen.findByText(/do not know whether the time was held/);
    await press('Try again');
    await screen.findByText(/Too many attempts/);
    await press('Try again');
    await screen.findByRole('heading', { name: 'Check and book' });
    expect(new Set(sent('POST /availability/holds').map((c) => c.key)).size).toBe(1);
  });

  it('asks a signed-out visitor to sign in and come back', async () => {
    routes['GET /auth/me'] = [refuse(401, 'UNAUTHENTICATED', 'Unauthenticated.')];
    flow();
    const link = await screen.findByRole('link', { name: 'Sign in to continue' });
    expect(link.getAttribute('href')).toBe(`/sign-in?next=${encodeURIComponent(`/book/${DOCTOR}?slot=${SLOT}`)}`);
  });
});

describe('cancel', () => {
  const view = () => render(<SessionProvider><AppointmentView id={APPOINTMENT} /></SessionProvider>);

  it('shows the cancel action only when the server allows it', async () => {
    routes[`GET /appointments/${APPOINTMENT}`] = [ok<Detail>({ ...appointment, allowed_actions: [] })];
    view();
    await screen.findByRole('heading', { name: 'Appointment MCTEST2345' });
    expect(screen.queryByRole('button', { name: 'Cancel appointment' })).toBeNull();
  });

  // Confirming waits until the appointment has been read again.
  const open = async () => {
    await press('Cancel appointment');
    await waitFor(() => expect((screen.getByRole('button', { name: 'Yes, cancel it' }) as HTMLButtonElement).disabled).toBe(false));
  };
  const submit = async () => {
    await open();
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'OTHER' } });
    await press('Yes, cancel it');
  };

  it('keeps the success message when the reload fails', async () => {
    routes[`GET /appointments/${APPOINTMENT}`] = [ok<Detail>(appointment), ok<Detail>(appointment), 'network'];
    routes[`POST /appointments/${APPOINTMENT}/cancel`] = [ok<Detail>(appointment)];
    view();
    await submit();
    expect(await screen.findByText(/could not reach MediConnect/)).toBeTruthy();
    expect(screen.getByText('The appointment was cancelled.')).toBeTruthy();
  });

  it('locks the reason and reuses the key while the cancellation is unknown', async () => {
    routes[`GET /appointments/${APPOINTMENT}`] = [ok<Detail>(appointment)];
    routes[`POST /appointments/${APPOINTMENT}/cancel`] = ['network', ok<Detail>(appointment)];
    view();
    await submit();
    expect(await screen.findByText(/do not know whether the cancellation went through/)).toBeTruthy();
    expect((screen.getByLabelText('Reason') as HTMLSelectElement).disabled).toBe(true);
    await press('Yes, cancel it');
    expect(await screen.findByText('The appointment was cancelled.')).toBeTruthy();
    const [first, second] = sent(`POST /appointments/${APPOINTMENT}/cancel`);
    expect(second).toEqual(first);
  });

  it('never mentions a refund, when no money was taken', async () => {
    routes[`GET /appointments/${APPOINTMENT}`] = [ok<Detail>(appointment), ok<Detail>(appointment), ok<Detail>({ ...appointment, status: 'CANCELLED', refund_eligibility: 'NONE', allowed_actions: [] })];
    routes[`POST /appointments/${APPOINTMENT}/cancel`] = [ok<Detail>(appointment)];
    view();
    await open();
    await press('Yes, cancel it');
    expect(await screen.findByText('Choose a reason.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'OTHER' } });
    await press('Yes, cancel it');
    expect(await screen.findByText('The appointment was cancelled.')).toBeTruthy();
    expect(screen.queryByText(/refund/i)).toBeNull();
    expect(sent(`POST /appointments/${APPOINTMENT}/cancel`)[0]).toMatchObject({ body: { reason: 'OTHER' }, key: expect.any(String) });
  });

  it('explains a closed cancellation window', async () => {
    routes[`GET /appointments/${APPOINTMENT}`] = [ok<Detail>(appointment), ok<Detail>(appointment), ok<Detail>({ ...appointment, status: 'CHECKED_IN', allowed_actions: [] })];
    routes[`POST /appointments/${APPOINTMENT}/cancel`] = [refuse(409, 'INVALID_STATE_TRANSITION', 'No.', 'patient_cancel_closed')];
    view();
    await submit();
    expect(await screen.findByText(/can no longer be cancelled here/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cancel appointment' })).toBeNull();
  });
});

describe('list', () => {
  const list = () => render(<SessionProvider><AppointmentList /></SessionProvider>);
  const page = (id: string, next: string | null): Reply => [200, { success: true, data: [{ ...appointment, id, reference_code: id }] satisfies List, meta: { next_cursor: next }, message: null }];

  it('offers a retry after a failed load', async () => {
    routes['GET /appointments'] = ['network', page('MCAAA', null)];
    list();
    expect(await screen.findByText(/could not reach MediConnect/)).toBeTruthy();
    await press('Try again');
    expect(await screen.findByText(/Reference MCAAA/)).toBeTruthy();
  });

  it('adds the next page and keeps the first when "Show more" fails', async () => {
    routes['GET /appointments'] = [page('MCAAA', 'c2'), 'network', page('MCBBB', null)];
    list();
    await press('Show more');
    expect(await screen.findByText(/could not reach MediConnect/)).toBeTruthy();
    expect(screen.getByText(/Reference MCAAA/)).toBeTruthy();
    await press('Try again');
    expect(await screen.findByText(/Reference MCBBB/)).toBeTruthy();
    expect(screen.getByText(/Reference MCAAA/)).toBeTruthy();
  });

  it('marks only the appointments that have a proposed new time', async () => {
    const item = (id: string, proposed: boolean): Detail => ({ ...appointment, id, reference_code: id, has_open_reschedule_proposal: proposed });
    routes['GET /appointments'] = [[200, { success: true, data: [item('MCAAA', true), item('MCBBB', false)] satisfies List, meta: { next_cursor: null }, message: null }]];
    list();
    const notes = await screen.findAllByRole('note');
    expect(notes).toHaveLength(1);
    expect(notes[0].textContent).toMatch(/proposed a new time.*has not moved/);
    expect(notes[0].closest('li')?.textContent).toMatch(/Reference MCAAA/);
  });
});

describe('moving an appointment', () => {
  const NEW = '01a1ed01-0000-7000-8000-0000000005a2';
  const later = new Date(Date.now() + 3 * 86400_000).toISOString();
  const confirmed: Detail = { ...appointment, status: 'CONFIRMED', allowed_actions: ['cancel', 'reschedule'] };
  const move = `POST /appointments/${APPOINTMENT}/reschedule`;

  beforeEach(() => {
    routes[`GET /appointments/${APPOINTMENT}`] = [ok<Detail>(confirmed)];
    routes[`GET /doctors/${DOCTOR}/availability`] = [ok<Times>([
      { ...slot, slot_id: NEW, starts_at: later, local_date: later.slice(0, 10) },
      { ...slot, slot_id: 'elsewhere', clinic_location_id: 'l2' },
    ])];
    routes['DELETE /availability/holds/r1'] = [ok<Released>({ reservation_id: 'r1', status: 'RELEASED' })];
  });

  const toConfirm = async () => {
    render(<SessionProvider><AppointmentView id={APPOINTMENT} /></SessionProvider>);
    await press('Move appointment');
    fireEvent.click(await screen.findByRole('button', { name: formatTime(later) }));
    await press('Hold this time');
    await screen.findByRole('heading', { name: 'Check the new time' });
  };

  it('is offered only when the server allows it', async () => {
    routes[`GET /appointments/${APPOINTMENT}`] = [ok<Detail>(appointment)];
    render(<SessionProvider><AppointmentView id={APPOINTMENT} /></SessionProvider>);
    await screen.findByRole('button', { name: 'Cancel appointment' });
    expect(screen.queryByRole('button', { name: 'Move appointment' })).toBeNull();
  });

  it('lists only times at the same place, holds for the same patient and retries with the same key', async () => {
    routes[move] = ['network', ok<Detail>({ ...confirmed, starts_at: later })];
    await toConfirm();
    expect(sent('POST /availability/holds')[0].body).toEqual({ slot_id: NEW, patient_profile_id: 'p1' });
    await press('Confirm new time');
    expect(await screen.findByText(/do not know whether your appointment was moved/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Choose another time' }) as HTMLButtonElement).disabled).toBe(true);
    await press('Confirm new time');
    expect(await screen.findByText(/Your appointment was moved to/)).toBeTruthy();
    const posts = sent(move);
    expect(posts[1].key).toBe(posts[0].key);
    expect(posts[0].body).toEqual({ reservation_id: 'r1' });
  });

  it.each([
    ['reschedule_patient_only', /Only the patient or their guardian/],
    ['reschedule_not_confirmed', /Only a confirmed appointment/],
    ['reschedule_started', /already started/],
    ['reschedule_window_closed', /too close to the visit/],
    ['reschedule_other_patient', /different patient/],
    ['reschedule_other_service', /different service/],
    ['reschedule_price_differs', /fee for this service has changed/],
  ])('explains %s and releases the new hold', async (code, text) => {
    routes[move] = [refuse(409, 'INVALID_STATE_TRANSITION', 'x', code)];
    await toConfirm();
    await press('Confirm new time');
    expect(await screen.findByText(text)).toBeTruthy();
    expect(sent('DELETE /availability/holds/r1')).toHaveLength(1);
  });

  it('goes back to the times when the new one was taken', async () => {
    routes[move] = [refuse(409, 'SLOT_UNAVAILABLE', 'That time was just taken.')];
    await toConfirm();
    await press('Confirm new time');
    expect(await screen.findByText('That time was just taken.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Move this appointment' })).toBeTruthy();
  });

  const RELEASE = 'DELETE /availability/holds/r1';
  const open = async () => {
    render(<SessionProvider><AppointmentView id={APPOINTMENT} /></SessionProvider>);
    await press('Move appointment');
  };
  const pick = async () => fireEvent.click(await screen.findByRole('button', { name: formatTime(later) }));
  const loads = () => sent(`GET /appointments/${APPOINTMENT}`).length;
  const offer = (...slots: Partial<Schema<'AvailabilitySlotResource'>>[]) => {
    routes[`GET /doctors/${DOCTOR}/availability`] = [ok<Times>(slots.map((s, i) => ({ ...slot, slot_id: `s${i}`, starts_at: later, local_date: later.slice(0, 10), ...s })))];
  };

  it('leaves out other places, even on the same day', async () => {
    offer({}, { clinic_location_id: 'l2', service_name: 'Elsewhere' });
    await open();
    expect(await screen.findAllByRole('button', { name: formatTime(later) })).toHaveLength(1);
    expect(screen.queryByRole('group', { name: /Elsewhere/ })).toBeNull();
  });

  it('offers only times of the same service mode', async () => {
    offer({ doctor_service_mode_id: 'm1' }, { doctor_service_mode_id: 'm2', service_name: 'Other service' });
    await open();
    expect(await screen.findAllByRole('button', { name: formatTime(later) })).toHaveLength(1);
    expect(screen.queryByRole('group', { name: /Other service/ })).toBeNull();
  });

  it('reloads the times after the server refuses a time for another service', async () => {
    offer({});
    routes[move] = [refuse(409, 'INVALID_STATE_TRANSITION', 'x', 'reschedule_other_service')];
    await open();
    await pick();
    await press('Hold this time');
    await press('Confirm new time');
    expect(await screen.findByText(/different service/)).toBeTruthy();
    expect(sent('GET /doctors/' + DOCTOR + '/availability')).toHaveLength(2);
    expect(await screen.findByRole('button', { name: formatTime(later) })).toBeTruthy();
  });

  it.each([
    [refuse(409, 'SLOT_UNAVAILABLE', 'That time was just taken.')],
    [refuse(403, 'FORBIDDEN', 'Not allowed.')],
    [refuse(404, 'NOT_FOUND', 'Appointment not found.')],
  ])('releases the new hold on a refusal without a reason code', async (reply) => {
    routes[move] = [reply];
    await toConfirm();
    await press('Confirm new time');
    await screen.findByRole('heading', { name: 'Move this appointment' });
    expect(sent(RELEASE)).toHaveLength(1);
  });

  it('uses a new move key for a new hold', async () => {
    routes[move] = [refuse(409, 'SLOT_UNAVAILABLE', 'Taken.'), ok<Detail>(confirmed)];
    await toConfirm();
    await press('Confirm new time');
    await pick();
    await press('Hold this time');
    await press('Confirm new time');
    await screen.findByText(/Your appointment was moved to/);
    const [first, second] = sent(move);
    expect(second.key).not.toBe(first.key);
  });

  it.each([
    [refuse(409, 'CONCURRENT_MODIFICATION', 'Busy.')],
    [refuse(429, 'RATE_LIMITED', 'x')],
    [refuse(419, 'CSRF', 'x')],
  ])('keeps the hold and the key when the answer is not final', async (reply) => {
    routes[move] = ['network', reply, ok<Detail>(confirmed)];
    await toConfirm();
    await press('Confirm new time');
    await screen.findByText(/do not know whether your appointment was moved/);
    await press('Confirm new time');
    await waitFor(() => expect(sent(move)).toHaveLength(2));
    await press('Confirm new time');
    await screen.findByText(/Your appointment was moved to/);
    expect(new Set(sent(move).map((c) => c.key)).size).toBe(1);
    expect(sent(RELEASE)).toHaveLength(0);
  });

  it('asks to check the time when an unanswered move then finds the hold used', async () => {
    routes[move] = ['network', refuse(409, 'SLOT_UNAVAILABLE', 'Your hold has ended or was already used.')];
    await toConfirm();
    await press('Confirm new time');
    await screen.findByText(/do not know whether your appointment was moved/);
    await press('Confirm new time');
    expect(await screen.findByText(/Check the time shown below/)).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Move this appointment' })).toBeNull();
    expect(loads()).toBe(2);
  });

  it('says released after "Choose another time"', async () => {
    await toConfirm();
    await press('Choose another time');
    expect(await screen.findByText('The new time was released. Your appointment has not changed.')).toBeTruthy();
    expect(sent(RELEASE)).toHaveLength(1);
  });

  it('does not say released when the release failed', async () => {
    routes[RELEASE] = ['network'];
    await toConfirm();
    await press('Choose another time');
    expect(await screen.findByText(/will be freed automatically at .*Philippine time.*has not changed/)).toBeTruthy();
    expect(screen.queryByText(/was released/)).toBeNull();
  });

  it('keeps the current time without reloading when no move was sent', async () => {
    await open();
    await press('Keep current time');
    expect(await screen.findByRole('button', { name: 'Move appointment' })).toBeTruthy();
    expect(loads()).toBe(1);
  });

  it('reloads on "Keep current time" after a move was sent', async () => {
    routes[move] = [refuse(409, 'SLOT_UNAVAILABLE', 'Taken.')];
    await toConfirm();
    await press('Confirm new time');
    await press('Keep current time');
    await waitFor(() => expect(loads()).toBe(2));
  });

  it('gives back an unanswered hold on "Keep current time"', async () => {
    routes['POST /availability/holds'] = ['network', routes['POST /availability/holds'][0]];
    await open();
    await pick();
    await press('Hold this time');
    await screen.findByText(/do not know whether the time was held/);
    await press('Keep current time');
    await waitFor(() => expect(sent(RELEASE)).toHaveLength(1));
    const [first, second] = sent('POST /availability/holds');
    expect(second).toEqual(first);
  });
});

describe('a proposed new time', () => {
  const later = new Date(Date.now() + 3 * 86400_000).toISOString();
  const deadline = new Date(Date.now() + 3600_000).toISOString();
  const cutoff = new Date(Date.now() + 2 * 86400_000).toISOString();
  const proposal: NonNullable<Detail['reschedule_proposal']> = { id: 'pr1', proposed_by: 'CLINIC', starts_at: later, ends_at: later, expires_at: deadline, free_cancel_until_if_accepted: cutoff };
  const offered: Detail = { ...appointment, status: 'CONFIRMED', reschedule_proposal: proposal, allowed_actions: ['cancel', 'accept_reschedule', 'decline_reschedule'] };
  const after: Detail = { ...appointment, status: 'CONFIRMED', starts_at: later, allowed_actions: ['cancel'] };
  const read = `GET /appointments/${APPOINTMENT}`;
  const accept = `POST /appointments/${APPOINTMENT}/reschedule-proposals/pr1/accept`;
  const decline = `POST /appointments/${APPOINTMENT}/reschedule-proposals/pr1/decline`;

  const view = () => render(<SessionProvider><AppointmentView id={APPOINTMENT} /></SessionProvider>);
  const toConfirm = async () => {
    view();
    await press('Accept new time');
    await screen.findByRole('heading', { name: 'Accept this new time?' });
  };

  beforeEach(() => {
    routes[read] = [ok<Detail>(offered)];
  });

  it('words the free-cancel rule without promising money', () => {
    const now = new Date('2026-12-09T00:00:00Z');
    expect(freeCancelAfterAccept('2026-12-10T01:00:00Z', 'Asia/Manila', now)).toMatch(/free cancellation applies until Thu, Dec 10, 2026, 9:00 AM/);
    expect(freeCancelAfterAccept('2026-12-08T01:00:00Z', 'Asia/Manila', now)).toMatch(/cannot cancel for free.*ended on/);
    for (const until of ['2026-12-10T01:00:00Z', '2026-12-08T01:00:00Z']) expect(freeCancelAfterAccept(until, undefined, now)).not.toMatch(/refund|money/i);
  });

  it('shows the new time, the deadline and the free-cancel time', async () => {
    view();
    expect(await screen.findByRole('heading', { name: 'The clinic proposed a new time' })).toBeTruthy();
    expect(screen.getByText(formatWhen(later))).toBeTruthy();
    expect(screen.getByText(formatWhen(deadline))).toBeTruthy();
    expect(screen.getByText(`If you accept, free cancellation applies until ${formatWhen(cutoff)}.`)).toBeTruthy();
  });

  it.each<[Detail['allowed_actions'], boolean, boolean]>([
    [['accept_reschedule'], true, false],
    [['decline_reschedule'], false, true],
    [[], false, false],
  ])('offers only the listed actions %j', async (allowed_actions, accepts, declines) => {
    routes[read] = [ok<Detail>({ ...offered, allowed_actions })];
    view();
    await screen.findByRole('heading', { name: 'The clinic proposed a new time' });
    expect(Boolean(screen.queryByRole('button', { name: 'Accept new time' }))).toBe(accepts);
    expect(Boolean(screen.queryByRole('button', { name: 'Decline' }))).toBe(declines);
  });

  it('reads the appointment again before the confirmation and shows what it says then', async () => {
    const past = new Date(Date.now() - 3600_000).toISOString();
    routes[read] = [ok<Detail>(offered), ok<Detail>({ ...offered, reschedule_proposal: { ...proposal, free_cancel_until_if_accepted: past } })];
    await toConfirm();
    expect(sent(read)).toHaveLength(2);
    expect(screen.getByText(/you cannot cancel for free/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cancel appointment' })).toBeNull();
    expect(sent(accept)).toHaveLength(0);
  });

  it.each<[string, Detail, RegExp]>([
    ['gone', { ...after, allowed_actions: ['cancel'] }, /no longer open/],
    ['replaced', { ...offered, reschedule_proposal: { ...proposal, id: 'pr2' } }, /changed while you were looking/],
    ['no longer acceptable', { ...offered, allowed_actions: ['decline_reschedule'] }, /changed while you were looking/],
  ])('does not open the confirmation when the offer is %s', async (_, fresh, text) => {
    routes[read] = [ok<Detail>(offered), ok<Detail>(fresh)];
    view();
    await press('Accept new time');
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Yes, accept new time' })).toBeNull();
  });

  it('stays on the offer when the fresh read fails', async () => {
    routes[read] = [ok<Detail>(offered), 'network'];
    view();
    await press('Accept new time');
    expect(await screen.findByText(/could not reach MediConnect/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Accept new time' })).toBeTruthy();
  });

  it('retries an unanswered accept with the same key and then says it moved', async () => {
    // Load, review, one check before each of the three sends, then the reload.
    routes[read] = [ok<Detail>(offered), ok<Detail>(offered), ok<Detail>(offered), ok<Detail>(offered), ok<Detail>(offered), ok<Detail>(after)];
    routes[accept] = ['network', refuse(429, 'RATE_LIMITED', 'x'), ok<Detail>(after)];
    await toConfirm();
    await press('Yes, accept new time');
    expect(await screen.findByText(/do not know whether your appointment was moved/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Go back' }) as HTMLButtonElement).disabled).toBe(true);
    await press('Yes, accept new time');
    expect(await screen.findByText(/Too many attempts/)).toBeTruthy();
    await press('Yes, accept new time');
    expect(await screen.findByText(`Your appointment was moved to ${formatWhen(later)}.`)).toBeTruthy();
    const keys = sent(accept).map((c) => c.key);
    expect(keys[0]).toBeTruthy();
    expect(new Set(keys).size).toBe(1);
    expect(screen.queryByRole('heading', { name: /proposed a new time/ })).toBeNull();
  });

  it('asks to check the time when an unanswered accept then finds the offer closed', async () => {
    // The check before the retry already finds the offer closed; the retry is still sent.
    routes[read] = [ok<Detail>(offered), ok<Detail>(offered), ok<Detail>(offered), ok<Detail>(after)];
    routes[accept] = ['network', refuse(409, 'INVALID_STATE_TRANSITION', 'x', 'proposal_closed')];
    await toConfirm();
    await press('Yes, accept new time');
    await screen.findByText(/do not know whether/);
    await press('Yes, accept new time');
    expect(await screen.findByText(/could not tell whether your earlier answer/)).toBeTruthy();
  });

  it.each([
    [409, 'INVALID_STATE_TRANSITION', 'proposal_closed', /no longer open/],
    [409, 'INVALID_STATE_TRANSITION', 'reschedule_price_differs', /fee for this service has changed/],
    [409, 'SLOT_UNAVAILABLE', undefined, /proposed time is no longer available/],
    [404, 'NOT_FOUND', undefined, /no longer open/],
  ])('explains a refusal %i %s %s and reads the appointment again', async (status, code, reason, text) => {
    routes[accept] = [refuse(status, code, 'x', reason)];
    await toConfirm();
    await press('Yes, accept new time');
    expect(await screen.findByText(text)).toBeTruthy();
    expect(sent(read)).toHaveLength(4);
  });

  it('sends nothing and asks again when the free-cancel rule changed under the confirmation', async () => {
    const past = new Date(Date.now() - 3600_000).toISOString();
    const lapsed: Detail = { ...offered, reschedule_proposal: { ...proposal, free_cancel_until_if_accepted: past } };
    routes[read] = [ok<Detail>(offered), ok<Detail>(offered), ok<Detail>(lapsed), ok<Detail>(lapsed), ok<Detail>(after)];
    routes[accept] = [ok<Detail>(after)];
    await toConfirm();
    await press('Yes, accept new time');
    expect(await screen.findByText(/What happens if you accept has changed/)).toBeTruthy();
    expect(screen.getByText(/you cannot cancel for free/)).toBeTruthy();
    expect(screen.queryByText(/free cancellation applies until/)).toBeNull();
    expect(sent(accept)).toHaveLength(0);
    await press('Yes, accept new time');
    expect(await screen.findByText(/Your appointment was moved to/)).toBeTruthy();
    expect(sent(accept)).toHaveLength(1);
  });

  it('sends nothing when the shown free-cancel time passes while the confirmation is open', async () => {
    const soon: Detail = { ...offered, reschedule_proposal: { ...proposal, free_cancel_until_if_accepted: new Date(Date.now() + 60_000).toISOString() } };
    routes[read] = [ok<Detail>(soon)];
    await toConfirm();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 120_000 });
    try {
      await press('Yes, accept new time');
      // The clock stays moved until the check has answered.
      expect(await screen.findByText(/What happens if you accept has changed/)).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
    expect(sent(accept)).toHaveLength(0);
  });

  it.each<[string, Detail, RegExp]>([
    ['gone', after, /no longer open/],
    ['replaced', { ...offered, reschedule_proposal: { ...proposal, id: 'pr2' } }, /changed while you were looking/],
    ['no longer acceptable', { ...offered, allowed_actions: ['decline_reschedule'] }, /changed while you were looking/],
  ])('sends nothing when the offer is %s by the time of "Yes"', async (_, fresh, text) => {
    routes[read] = [ok<Detail>(offered), ok<Detail>(offered), ok<Detail>(fresh)];
    await toConfirm();
    await press('Yes, accept new time');
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Yes, accept new time' })).toBeNull();
    expect(sent(accept)).toHaveLength(0);
  });

  it('sends nothing when the check before accepting fails', async () => {
    routes[read] = [ok<Detail>(offered), ok<Detail>(offered), 'network'];
    await toConfirm();
    await press('Yes, accept new time');
    expect(await screen.findByText(/could not reach MediConnect/)).toBeTruthy();
    expect(sent(accept)).toHaveLength(0);
  });

  it('keeps the in-doubt message and the reload way out while the retry cannot read', async () => {
    routes[read] = [ok<Detail>(offered), ok<Detail>(offered), ok<Detail>(offered), 'network'];
    routes[accept] = ['network'];
    await toConfirm();
    await press('Yes, accept new time');
    await screen.findByText(/reload this page to see where it stands/);
    await press('Yes, accept new time');
    expect(await screen.findByText(/reload this page to see where it stands/)).toBeTruthy();
    expect(sent(accept)).toHaveLength(1);
  });

  it('says a proposed time can only be declined', async () => {
    routes[read] = [ok<Detail>({ ...offered, allowed_actions: ['decline_reschedule'] })];
    view();
    expect(await screen.findByText('This proposed time can no longer be accepted. Contact the clinic.')).toBeTruthy();
  });

  it('says a free appointment has no fee', async () => {
    routes[read] = [ok<Detail>({ ...offered, fee: { amount: 0, currency: 'PHP' }, reschedule_proposal: { ...proposal, free_cancel_until_if_accepted: null } })];
    view();
    expect(await screen.findByText('This appointment has no fee.')).toBeTruthy();
  });

  it.each([
    [409, 'INVALID_STATE_TRANSITION', 'proposal_closed'],
    [404, 'NOT_FOUND', undefined],
  ])('asks to check when an unanswered decline then gets %i %s', async (status, code, reason) => {
    routes[decline] = ['network', refuse(status, code, 'x', reason)];
    view();
    await press('Decline');
    await press('Yes, decline it');
    await screen.findByText(/do not know whether your answer was received/);
    await press('Yes, decline it');
    expect(await screen.findByText(/could not tell whether your earlier answer/)).toBeTruthy();
  });

  it('asks to press again after a concurrent change, with the same key', async () => {
    routes[decline] = [refuse(409, 'CONCURRENT_MODIFICATION', 'x'), ok<Detail>(appointment)];
    view();
    await press('Decline');
    await press('Yes, decline it');
    expect(await screen.findByText(/changed at the same time/)).toBeTruthy();
    await press('Yes, decline it');
    await screen.findByText(/You declined the new time/);
    const [first, second] = sent(decline);
    expect(second).toEqual(first);
  });

  it('checks the session again after a 401', async () => {
    routes[decline] = [refuse(401, 'UNAUTHENTICATED', 'x')];
    view();
    await press('Decline');
    const before = sent('GET /auth/me').length;
    await press('Yes, decline it');
    await waitFor(() => expect(sent('GET /auth/me').length).toBeGreaterThan(before));
  });

  it('declines after a confirmation, retrying with the same key', async () => {
    routes[read] = [ok<Detail>(offered), ok<Detail>({ ...appointment, status: 'CONFIRMED', allowed_actions: ['cancel'] })];
    routes[decline] = ['network', ok<Detail>(appointment)];
    view();
    await press('Decline');
    expect(sent(decline)).toHaveLength(0);
    await press('Yes, decline it');
    expect(await screen.findByText(/do not know whether your answer was received/)).toBeTruthy();
    await press('Yes, decline it');
    expect(await screen.findByText('You declined the new time. Your appointment has not changed.')).toBeTruthy();
    const [first, second] = sent(decline);
    expect(second).toEqual(first);
  });
});

describe('booking confirmation payment link', () => {
  const reserve = async () => {
    routes['POST /appointments'] = [ok<Booked>(appointment, 201)];
    flow();
    await screen.findByRole('option', { name: 'Mia Testpatient' });
    fireEvent.change(screen.getByLabelText('Who is the visit for?'), { target: { value: 'dep1' } });
    await press('Hold this time');
    await press('Reserve this time');
    await screen.findByRole('heading', { name: 'Waiting for payment (not confirmed)' });
  };

  it('links to payment only when the appointment detail offers pay', async () => {
    routes[`GET /appointments/${APPOINTMENT}`] = [ok<Detail>({ ...appointment, allowed_actions: ['pay', 'cancel'] })];
    await reserve();
    expect(await screen.findByRole('link', { name: 'Go to payment' })).toBeTruthy();
  });

  it('does not link to payment, and says it is unavailable, when pay is not offered', async () => {
    routes[`GET /appointments/${APPOINTMENT}`] = [ok<Detail>({ ...appointment, allowed_actions: [] })];
    await reserve();
    expect(await screen.findByText(/Online payment is not available right now/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Go to payment' })).toBeNull();
    expect(screen.getByRole('link', { name: 'View this appointment' })).toBeTruthy();
  });
});

describe('booking: what the patient already holds (gate fixes m-4, m-6, n-2)', () => {
  const upcoming: Detail = { ...appointment, status: 'CONFIRMED' };

  it('lists the upcoming visit again after the session ended during an unanswered booking', async () => {
    routes['POST /appointments'] = ['network', refuse(401, 'UNAUTHENTICATED', 'Unauthenticated.')];
    routes['GET /auth/me'] = [ok<Me>(anAccount()), refuse(401, 'UNAUTHENTICATED', 'Unauthenticated.')];
    flow();
    await press('Hold this time');
    await press('Reserve this time');
    await screen.findByText(/do not know whether your booking was made/);
    await press('Reserve this time');
    await screen.findByRole('link', { name: 'Sign in to continue' });

    cleanup();
    routes['GET /auth/me'] = [ok<Me>(anAccount())];
    routes['GET /appointments'] = [ok<List>([{ ...upcoming, id: 'other', doctor: { id: 'someone-else', display_name: 'Dr. Other' } }, upcoming])];
    flow();
    expect(await screen.findByText(/You already have a booking with this doctor/)).toBeTruthy();
    expect(screen.getAllByRole('link', { name: /Philippine time/ }).map((l) => l.getAttribute('href'))).toEqual([`/account/appointments/${APPOINTMENT}`]);
  });

  it('says so when the upcoming visits cannot be checked', async () => {
    routes['GET /appointments'] = [refuse(500, 'SERVER_ERROR', 'x'), ok<List>([upcoming])];
    flow();
    await press('Check my visits again');
    expect(await screen.findByText(/You already have a booking with this doctor/)).toBeTruthy();
  });

  it('says the upcoming visits are still loading, without blocking booking (gate m-5)', async () => {
    routes['GET /appointments'] = ['hang'];
    flow();
    expect(await screen.findByText(/Checking your upcoming visits with this doctor/)).toBeTruthy();
    expect((await screen.findByRole('button', { name: 'Hold this time' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('keeps the retry button, and focus, while the visits are read again, then focuses the result', async () => {
    routes['GET /appointments'] = [refuse(500, 'SERVER_ERROR', 'x'), 'hang'];
    flow();
    const retry = await screen.findByRole('button', { name: 'Check my visits again' });
    retry.focus();
    fireEvent.click(retry);
    expect(await screen.findByText(/Checking your upcoming visits/)).toBeTruthy();
    expect(document.activeElement).toBe(retry);
    fireEvent.click(retry);
    expect(sent('GET /appointments')).toHaveLength(2);

    cleanup();
    routes['GET /appointments'] = [refuse(500, 'SERVER_ERROR', 'x'), ok<List>([])];
    flow();
    await press('Check my visits again');
    const none = await screen.findByText('We found no upcoming visits with this doctor.');
    await waitFor(() => expect(document.activeElement).toBe(none.parentElement));
  });

  it('checks the session once per page load, also when React runs effects twice', async () => {
    render(<StrictMode><SessionProvider><BookingFlow doctorId={DOCTOR} doctorName="Dr. Test" services={[]} locations={[]} /></SessionProvider></StrictMode>);
    await screen.findByRole('heading', { name: 'Choose a time' });
    expect(sent('GET /auth/me')).toHaveLength(1);
  });

  it('moves focus to the times after a release and shows it as good news', async () => {
    routes['DELETE /availability/holds/r1'] = [ok<Released>({ reservation_id: 'r1', status: 'RELEASED' })];
    flow();
    await press('Hold this time');
    await press('Choose another time');
    const message = await screen.findByText('The time was released.');
    expect(message.className).toContain('notice--success');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Choose a time' })));
  });

  it('reads the cards again after a card is refused as not on the register', async () => {
    const card: Card = { id: 'card1', patient_profile_id: 'p1', hmo: { id: 'h1', name: 'Example Health', listed: true, regulator_not_listed: false }, submission: null, plan: null, membership_number_masked: '••••4321', member_name: 'Juan', relationship_to_principal: null, principal_member_id: null, valid_from: null, valid_until: null, expired: false, verification_status: 'UNVERIFIED', coverage_requires_manual_confirmation: false };
    routes['GET /patients/me'] = [ok<Data<'/patients/me'>>(aProfile())];
    routes['GET /patients/me/hmo-memberships'] = [ok<Card[]>([card]), ok<Card[]>([{ ...card, hmo: { ...card.hmo!, regulator_not_listed: true } }])];
    routes['POST /appointments'] = [refuse(422, 'VALIDATION_FAILED', 'x', 'hmo_not_on_register')];
    flow();
    await press('Hold this time');
    fireEvent.click(await screen.findByRole('radio', { name: 'Use an HMO card' }));
    fireEvent.change(await screen.findByRole('combobox', { name: 'HMO card' }), { target: { value: 'card1' } });
    await press('Book this time');
    expect(await screen.findByText(/cannot be used: the official regulator does not list this HMO/)).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'HMO card' })).toBeNull();
    expect((screen.getByRole('button', { name: 'Book this time' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
