import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppointmentList } from '@/components/patient/AppointmentList';
import { AppointmentView } from '@/components/patient/AppointmentView';
import { BookingFlow } from '@/components/patient/BookingFlow';
import { ApiError } from '@/lib/api';
import { formatFee, keepsKey, unpaidMessage } from '@/lib/appointments';
import { afterSignIn, signInHref, withNext } from '@/lib/next';
import { SessionProvider } from '@/lib/session';

const DOCTOR = '01a1ed01-0000-7000-8000-00000000d001';
const SLOT = '01a1ed01-0000-7000-8000-0000000005a1';
const APPOINTMENT = '01a1ed01-0000-7000-8000-0000000000a1';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(`slot=${SLOT}`),
}));

const inTwoDays = new Date(Date.now() + 2 * 86400_000).toISOString();
const slot = { slot_id: SLOT, starts_at: inTwoDays, ends_at: inTwoDays, local_date: inTwoDays.slice(0, 10), timezone: 'Asia/Manila', clinic_location_id: 'l1', doctor_service_id: 'sv1', service_name: 'Consultation', consultation_type: 'IN_PERSON' };
const appointment = { id: APPOINTMENT, reference_code: 'MCTEST2345', status: 'PENDING_PAYMENT', consultation_type: 'IN_PERSON', starts_at: inTwoDays, ends_at: inTwoDays, timezone: 'Asia/Manila', patient: { id: 'p1', first_name: 'Juan', last_name: 'Testpatient' }, doctor: { id: DOCTOR, display_name: 'Dr. Test' }, location: { id: 'l1', name: 'Branch', clinic_id: 'c1', clinic_name: 'Test Clinic' }, service: { id: 'sv1', name: 'Consultation' }, payer_type: 'SELF_PAY', fee: { amount: 65000, currency: 'PHP' }, hold_expires_at: new Date(Date.now() + 600_000).toISOString(), cancelled_by_party: null, cancellation_reason: null, refund_eligibility: null as string | null, needs_rescheduling: false, checked_in_at: null, history: [], allowed_actions: ['cancel'] };

type Reply = [number, object] | 'network';
const ok = (data: unknown, status = 200): Reply => [status, { success: true, data, meta: {}, message: null }];
const refuse = (status: number, code: string, message: string, reason_code?: string): Reply => [status, { success: false, code, message, errors: {}, reason_code }];

let routes: Record<string, Reply[]>;
let calls: { route: string; key: string | undefined; body: unknown }[];

beforeEach(() => {
  calls = [];
  routes = {
    'GET /auth/me': [ok({ id: 'u1' })],
    [`GET /doctors/${DOCTOR}/availability`]: [ok([slot])],
    'GET /patients/me/dependents': [ok([{ id: 'dep1', first_name: 'Mia', last_name: 'Testpatient' }])],
    'POST /availability/holds': [ok({ reservation_id: 'r1', slot_id: SLOT, starts_at: inTwoDays, ends_at: inTwoDays, expires_at: appointment.hold_expires_at }, 201)],
  };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname.replace('/api/v1', '');
    if (path === '/sanctum/csrf-cookie') return new Response(null, { status: 204 });
    const route = `${init.method ?? 'GET'} ${path}`;
    calls.push({ route, key: (init.headers as Record<string, string>)?.['Idempotency-Key'], body: init.body ? JSON.parse(String(init.body)) : undefined });
    const queue = routes[route] ?? [refuse(404, 'NOT_FOUND', 'Not found.')];
    const reply = queue.length > 1 ? queue.shift()! : queue[0];
    if (reply === 'network') throw new TypeError('offline');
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
    expect(keepsKey(new ApiError(429, 'x'))).toBe(false);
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
    routes['POST /appointments'] = ['network', ok(appointment, 201)];
    flow();
    await screen.findByRole('option', { name: 'Mia Testpatient' });
    fireEvent.change(screen.getByLabelText('Who is the visit for?'), { target: { value: 'dep1' } });
    await press('Hold this time');
    expect(await screen.findByText(/will be released at .* and you will not have a visit/)).toBeTruthy();
    await press('Reserve this time');
    expect(await screen.findByText(/do not know whether your booking was made/)).toBeTruthy();
    await press('Reserve this time');
    expect(await screen.findByRole('heading', { name: 'Not booked: online payment is not available yet' })).toBeTruthy();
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
    routes['POST /appointments'] = [refuse(409, 'CONCURRENT_MODIFICATION', 'Busy.'), ok({ ...appointment, status: 'CONFIRMED', fee: { amount: 0, currency: 'PHP' }, hold_expires_at: null }, 201)];
    flow('Free');
    await press('Hold this time');
    expect(screen.queryByText(/you will not have a visit/)).toBeNull();
    await press('Book this time');
    expect(await screen.findByText(/busy for a moment/)).toBeTruthy();
    await press('Book this time');
    expect(await screen.findByRole('heading', { name: 'Appointment confirmed' })).toBeTruthy();
    const [first, second] = sent('POST /appointments');
    expect(second.key).toBe(first.key);
  });

  const RELEASE = 'DELETE /availability/holds/r1';
  const confirmed = ok({ ...appointment, status: 'CONFIRMED', fee: { amount: 0, currency: 'PHP' }, hold_expires_at: null }, 201);
  const holdFree = async () => {
    flow('Free');
    await press('Hold this time');
    await screen.findByRole('heading', { name: 'Check and book' });
  };

  it('says released only after the server released the hold', async () => {
    routes[RELEASE] = [ok(null)];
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

  it('settles an unknown booking with the same key instead of releasing it', async () => {
    routes['POST /appointments'] = ['network', confirmed];
    routes[RELEASE] = [ok(null)];
    await holdFree();
    await press('Book this time');
    await screen.findByText(/do not know whether your booking was made/);
    await press('Choose another time');
    expect(await screen.findByRole('heading', { name: 'Appointment confirmed' })).toBeTruthy();
    expect(screen.getByText(/the time was not released/)).toBeTruthy();
    expect(sent(RELEASE)).toHaveLength(0);
    const [first, second] = sent('POST /appointments');
    expect(second.key).toBe(first.key);
  });

  it('blocks "Choose another time" while the booking is still unknown', async () => {
    routes['POST /appointments'] = ['network'];
    await holdFree();
    await press('Book this time');
    await screen.findByText(/do not know whether your booking was made/);
    await press('Choose another time');
    expect(await screen.findByText(/not released this time\. Check My appointments first/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Choose another time' }) as HTMLButtonElement).disabled).toBe(true);
    expect(sent(RELEASE)).toHaveLength(0);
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
    routes[`GET /appointments/${APPOINTMENT}`] = [ok({ ...appointment, allowed_actions: [] })];
    view();
    await screen.findByRole('heading', { name: 'Appointment MCTEST2345' });
    expect(screen.queryByRole('button', { name: 'Cancel appointment' })).toBeNull();
  });

  const submit = async () => {
    await press('Cancel appointment');
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'OTHER' } });
    await press('Yes, cancel it');
  };

  it('keeps the success message when the reload fails', async () => {
    routes[`GET /appointments/${APPOINTMENT}`] = [ok(appointment), 'network'];
    routes[`POST /appointments/${APPOINTMENT}/cancel`] = [ok(appointment)];
    view();
    await submit();
    expect(await screen.findByText(/could not reach MediConnect/)).toBeTruthy();
    expect(screen.getByText('The appointment was cancelled.')).toBeTruthy();
  });

  it('locks the reason and reuses the key while the cancellation is unknown', async () => {
    routes[`GET /appointments/${APPOINTMENT}`] = [ok(appointment)];
    routes[`POST /appointments/${APPOINTMENT}/cancel`] = ['network', ok(appointment)];
    view();
    await submit();
    expect(await screen.findByText(/do not know whether the cancellation went through/)).toBeTruthy();
    expect((screen.getByLabelText('Reason') as HTMLSelectElement).disabled).toBe(true);
    await press('Yes, cancel it');
    expect(await screen.findByText('The appointment was cancelled.')).toBeTruthy();
    const [first, second] = sent(`POST /appointments/${APPOINTMENT}/cancel`);
    expect(second).toEqual(first);
  });

  it('never mentions a refund, since nothing can be paid yet', async () => {
    routes[`GET /appointments/${APPOINTMENT}`] = [ok(appointment), ok({ ...appointment, status: 'CANCELLED', refund_eligibility: 'NONE', allowed_actions: [] })];
    routes[`POST /appointments/${APPOINTMENT}/cancel`] = [ok(appointment)];
    view();
    await press('Cancel appointment');
    await press('Yes, cancel it');
    expect(await screen.findByText('Choose a reason.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'OTHER' } });
    await press('Yes, cancel it');
    expect(await screen.findByText('The appointment was cancelled.')).toBeTruthy();
    expect(screen.queryByText(/refund/i)).toBeNull();
    expect(sent(`POST /appointments/${APPOINTMENT}/cancel`)[0]).toMatchObject({ body: { reason: 'OTHER' }, key: expect.any(String) });
  });

  it('explains a closed cancellation window', async () => {
    routes[`GET /appointments/${APPOINTMENT}`] = [ok(appointment), ok({ ...appointment, status: 'CHECKED_IN', allowed_actions: [] })];
    routes[`POST /appointments/${APPOINTMENT}/cancel`] = [refuse(409, 'INVALID_STATE_TRANSITION', 'No.', 'patient_cancel_closed')];
    view();
    await press('Cancel appointment');
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'OTHER' } });
    await press('Yes, cancel it');
    expect(await screen.findByText(/can no longer be cancelled here/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cancel appointment' })).toBeNull();
  });
});

describe('list', () => {
  const list = () => render(<SessionProvider><AppointmentList /></SessionProvider>);
  const page = (id: string, next: string | null): Reply => [200, { success: true, data: [{ ...appointment, id, reference_code: id }], meta: { next_cursor: next }, message: null }];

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
});
