import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppointmentView } from '@/components/patient/AppointmentView';
import { SessionProvider } from '@/lib/session';
import { anAccount, type Data } from './contract';

const ID = '01a1ed01-0000-7000-8000-0000000000a1';
const soon = new Date(Date.now() + 600_000).toISOString();
type Detail = Data<'/appointments/{id}'>;
type Preview = NonNullable<Detail['cancellation_preview']>;
const preview = (refund_eligibility: Preview['refund_eligibility'], amount: number | null = null): Preview => ({ refund_eligibility, refund_request_amount: amount === null ? null : { amount, currency: 'PHP' },
  // A deadline that passed is sent with its time; null is only where nothing is refunded or the fee is never returned.
  free_cancel_until: refund_eligibility === 'NONE' ? '2026-01-04T01:00:00Z' : null });
const FULL = preview('FULL', 65001);
const NONE = preview('NONE');
const appointment: Detail = { id: ID, reference_code: 'MCTEST2345', status: 'CONFIRMED', consultation_type: 'IN_PERSON', starts_at: soon, ends_at: soon, timezone: 'Asia/Manila', patient: { id: 'p1', first_name: 'Juan', last_name: 'Testpatient' }, doctor: { id: 'd1', display_name: 'Dr. Test' }, location: { id: 'l1', name: 'Branch', clinic_id: 'c1', clinic_name: 'Test Clinic' }, service: { id: 'sv1', name: 'Consultation' }, payer_type: 'HMO', fee: { amount: 70000, currency: 'PHP' }, hold_expires_at: null, cancelled_by_party: null, cancellation_reason: null, refund_eligibility: null, needs_rescheduling: false, checked_in_at: null, history: [], reschedule_proposal: null, has_open_reschedule_proposal: false, reservation_fee_waived_by_clinic: false, coverage: null, clinic_payment: null, allowed_actions: ['cancel'], doctor_service_mode_id: 'm1' };

type Reply = [number, object] | 'network';
const ok = <T = never,>(data: NoInfer<T>): Reply => [200, { success: true, data, meta: {}, message: null }];
const refuse = (status: number, code: string, reason_code?: string): Reply => [status, { success: false, code, message: 'x', errors: {}, reason_code }];
const detail = (cancellation_preview: Preview | null, over: Partial<Detail> = {}) => ok<Detail>({ ...appointment, cancellation_preview, ...over });
const READ = `GET /appointments/${ID}`;
const CANCEL = `POST /appointments/${ID}/cancel`;

let routes: Record<string, Reply[]>;
let calls: { route: string; key: string | undefined; body: unknown }[];

beforeEach(() => {
  calls = [];
  routes = { 'GET /auth/me': [ok<Data<'/auth/me'>>(anAccount())], [READ]: [detail(FULL)], [CANCEL]: [ok<Detail>(appointment)] };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname.replace('/api/v1', '');
    if (path === '/sanctum/csrf-cookie') return new Response(null, { status: 204 });
    const route = `${init.method ?? 'GET'} ${path}`;
    calls.push({ route, key: (init.headers as Record<string, string>)?.['Idempotency-Key'], body: init.body ? JSON.parse(String(init.body)) : undefined });
    const queue = routes[route] ?? [refuse(404, 'NOT_FOUND')];
    const reply = queue.length > 1 ? queue.shift()! : queue[0];
    if (reply === 'network') throw new TypeError('offline');
    return Response.json(reply[1], { status: reply[0] });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const sent = () => calls.filter((c) => c.route === CANCEL);
const confirmButton = () => screen.getByRole('button', { name: 'Yes, cancel it' }) as HTMLButtonElement;
const open = async () => {
  render(<SessionProvider><AppointmentView id={ID} /></SessionProvider>);
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel appointment' }));
  fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'OTHER' } });
};
const confirm = async () => {
  await waitFor(() => expect(confirmButton().disabled).toBe(false));
  fireEvent.click(confirmButton());
};

describe('cancelling an appointment', () => {
  it('re-reads when the confirmation opens and words money as a request from the amount', async () => {
    routes[READ] = [detail(NONE), detail(FULL)];
    await open();
    expect(await screen.findByText('Cancelling will open a refund request for ₱650.01. Staff must approve it before any money is returned.')).toBeTruthy();
    await confirm();
    await screen.findByText('The appointment was cancelled.');
    expect(sent()[0].body).toEqual({ reason: 'OTHER', expected_refund_eligibility: 'FULL', expected_refund_by_itself: false });
  });

  it.each<[Preview['refund_eligibility'], string]>([
    ['FULL', 'Cancelling will not open a refund request. If you have paid, contact the clinic.'],
    [null, 'Cancelling will not open a refund request. If you have paid, contact the clinic.'],
    ['NONE', 'The free cancellation period has ended. Cancelling will not open a refund request. If you have paid, contact the clinic.'],
  ])('shows no figure for %s without an amount, and sends it', async (eligibility, text) => {
    routes[READ] = [detail(preview(eligibility))];
    await open();
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.queryByText(/full refund|₱650/i)).toBeNull();
    await confirm();
    await screen.findByText('The appointment was cancelled.');
    expect(sent()[0].body).toEqual({ reason: 'OTHER', expected_refund_eligibility: eligibility, expected_refund_by_itself: false });
  });

  it('shows a partial refund with the kept fee and sends PARTIAL, again after refund_changed', async () => {
    routes[READ] = [detail(preview('PARTIAL', 50000))];
    routes[CANCEL] = [refuse(409, 'INVALID_STATE_TRANSITION', 'refund_changed'), ok<Detail>(appointment)];
    await open();
    expect(await screen.findByText('The reservation fee is not returned. Cancelling will open a refund request for ₱500.00. Staff must approve it before any money is returned.')).toBeTruthy();
    await confirm();
    await screen.findByText(/The refund outcome changed, so nothing was cancelled/);
    await confirm();
    await screen.findByText('The appointment was cancelled.');
    expect(sent()[1].body).toEqual({ reason: 'OTHER', expected_refund_eligibility: 'PARTIAL', expected_refund_by_itself: false });
    expect(sent()[1].key).not.toBe(sent()[0].key);
  });

  it('says a free appointment has no fee', async () => {
    routes[READ] = [detail(preview(null), { fee: { amount: 0, currency: 'PHP' } })];
    await open();
    expect(await screen.findByText('This appointment has no fee.')).toBeTruthy();
  });

  it('says nothing about refunds and sends no expectation when there is no preview', async () => {
    routes[READ] = [detail(null)];
    await open();
    await confirm();
    await screen.findByText('The appointment was cancelled.');
    expect(sent()[0].body).toEqual({ reason: 'OTHER' });
  });

  it('on refund_changed shows the new outcome, asks again and uses a new key', async () => {
    routes[READ] = [detail(FULL), detail(FULL), detail(NONE)];
    routes[CANCEL] = [refuse(409, 'INVALID_STATE_TRANSITION', 'refund_changed'), ok<Detail>(appointment)];
    await open();
    await confirm();
    expect(await screen.findByText(/The free cancellation period has ended/)).toBeTruthy();
    expect(screen.getByText(/nothing was cancelled/)).toBeTruthy();
    expect(screen.queryByText(/₱650/)).toBeNull();
    expect(sent()).toHaveLength(1);
    await confirm();
    await screen.findByText('The appointment was cancelled.');
    expect(sent()[1].body).toEqual({ reason: 'OTHER', expected_refund_eligibility: 'NONE', expected_refund_by_itself: false });
    expect(sent()[1].key).not.toBe(sent()[0].key);
  });

  it('uses a new key after refund_changed even if the outcome reads the same again', async () => {
    routes[CANCEL] = [refuse(409, 'INVALID_STATE_TRANSITION', 'refund_changed'), ok<Detail>(appointment)];
    await open();
    await confirm();
    await screen.findByText(/nothing was cancelled/);
    await confirm();
    await screen.findByText('The appointment was cancelled.');
    expect(sent()[1].key).not.toBe(sent()[0].key);
  });

  const BY_ITSELF = 'Cancelling returns all the money you paid: ₱650.01.';
  const waiting = { status: 'PENDING_CONFIRMATION' as const, payer_type: 'SELF_PAY' as const };

  it('says the money returns by itself only when the preview says so, and sends that it was shown', async () => {
    routes[READ] = [detail({ ...FULL, refund_by_itself: true }, waiting)];
    await open();
    expect(await screen.findByText(BY_ITSELF)).toBeTruthy();
    expect(screen.queryByText(/[Ss]taff/)).toBeNull();
    await confirm();
    await screen.findByText('The appointment was cancelled.');
    expect(sent()[0].body).toEqual({ reason: 'OTHER', expected_refund_eligibility: 'FULL', expected_refund_by_itself: true });
  });

  it('does not work it out from a waiting status', async () => {
    routes[READ] = [detail(FULL, waiting)];
    await open();
    expect(await screen.findByText(/Cancelling will open a refund request for ₱650\.01\. Staff must approve it/)).toBeTruthy();
    expect(screen.queryByText(BY_ITSELF)).toBeNull();
    await confirm();
    await screen.findByText('The appointment was cancelled.');
    expect(sent()[0].body).toEqual({ reason: 'OTHER', expected_refund_eligibility: 'FULL', expected_refund_by_itself: false });
  });

  it('cancels nothing when the clinic approves while the question is open, then asks again with a new key', async () => {
    routes[READ] = [detail({ ...FULL, refund_by_itself: true }, waiting), detail({ ...FULL, refund_by_itself: true }, waiting), detail(FULL)];
    routes[CANCEL] = [refuse(409, 'INVALID_STATE_TRANSITION', 'refund_changed'), ok<Detail>(appointment)];
    await open();
    expect(await screen.findByText(BY_ITSELF)).toBeTruthy();
    await confirm();
    expect(await screen.findByText(/refund request for ₱650\.01/)).toBeTruthy();
    expect(screen.getByText(/nothing was cancelled/)).toBeTruthy();
    expect(screen.queryByText(BY_ITSELF)).toBeNull();
    expect(sent()).toHaveLength(1);
    await confirm();
    await screen.findByText('The appointment was cancelled.');
    expect(sent()[0].body).toMatchObject({ expected_refund_by_itself: true });
    expect(sent()[1].body).toEqual({ reason: 'OTHER', expected_refund_eligibility: 'FULL', expected_refund_by_itself: false });
    expect(sent()[1].key).not.toBe(sent()[0].key);
  });

  it('retries an unknown outcome with the same key and body', async () => {
    routes[CANCEL] = ['network', ok<Detail>(appointment)];
    await open();
    await confirm();
    await screen.findByText(/We do not know whether the cancellation went through/);
    await confirm();
    await screen.findByText('The appointment was cancelled.');
    expect(sent()[1]).toEqual(sent()[0]);
  });

  it('does not let the patient confirm until the outcome could be read', async () => {
    routes[READ] = [detail(FULL), refuse(500, 'SERVER_ERROR'), detail(FULL)];
    await open();
    expect(await screen.findByText(/We could not check what cancelling would do/)).toBeTruthy();
    expect(confirmButton().disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText(/refund request for ₱650\.01/)).toBeTruthy();
    expect(sent()).toHaveLength(0);
  });

  it('closes the confirmation when the fresh read no longer allows cancelling', async () => {
    routes[READ] = [detail(FULL), detail(null, { status: 'CHECKED_IN', allowed_actions: [] })];
    render(<SessionProvider><AppointmentView id={ID} /></SessionProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel appointment' }));
    expect(await screen.findByText(/can no longer be cancelled/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Yes, cancel it' })).toBeNull();
  });
});
