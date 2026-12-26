import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppointmentView } from '@/components/patient/AppointmentView';
import { SessionProvider } from '@/lib/session';
import { anAccount, type Data } from './contract';

const ID = '01a1ed01-0000-7000-8000-0000000000a1';
const soon = new Date(Date.now() + 600_000).toISOString();
type Detail = Data<'/appointments/{id}'>;
type Payment = Data<'/appointments/{id}/payment'>;
const appointment: Detail = { id: ID, reference_code: 'MCTEST2345', status: 'PENDING_PAYMENT', consultation_type: 'IN_PERSON', starts_at: soon, ends_at: soon, timezone: 'Asia/Manila', patient: { id: 'p1', first_name: 'Juan', last_name: 'Testpatient' }, doctor: { id: 'd1', display_name: 'Dr. Test' }, location: { id: 'l1', name: 'Branch', clinic_id: 'c1', clinic_name: 'Test Clinic' }, service: { id: 'sv1', name: 'Consultation' }, payer_type: 'SELF_PAY', fee: { amount: 65000, currency: 'PHP' }, hold_expires_at: soon, cancelled_by_party: null, cancellation_reason: null, refund_eligibility: null, needs_rescheduling: false, checked_in_at: null, history: [], reschedule_proposal: null, has_open_reschedule_proposal: false, reservation_fee_waived_by_clinic: false, coverage: null, clinic_payment: null, allowed_actions: ['pay', 'cancel'], doctor_service_mode_id: 'm1' };
const URL_ = 'https://fake-gateway.invalid/checkout/fake_pay_1';
const payment: Payment = { id: 'pay1', payable_type: 'APPOINTMENT', payable_id: ID, method: 'GCASH', amount: { amount: 65000, currency: 'PHP' }, status: 'PENDING', appointment_status: 'PENDING_PAYMENT', under_review: false, expires_at: soon, paid_at: null, next_action: { type: 'REDIRECT', url: URL_ }, refund: null, can_start_payment: false, cancel_requested: false };
const paid: Payment = { ...payment, status: 'PAID', appointment_status: 'CONFIRMED', next_action: null };

type Reply = [number, object] | 'network';
const ok = <T = never,>(data: NoInfer<T>, status = 200): Reply => [status, { success: true, data, meta: {}, message: null }];
const refuse = (status: number, code: string, reason_code?: string): Reply => [status, { success: false, code, message: 'x', errors: {}, reason_code }];
const none = refuse(404, 'NOT_FOUND');
const PAYMENT = `GET /appointments/${ID}/payment`;
const APPOINTMENT = `GET /appointments/${ID}`;

let routes: Record<string, Reply[]>;
let calls: { route: string; key: string | undefined; body: unknown }[];

beforeEach(() => {
  calls = [];
  routes = { 'GET /auth/me': [ok<Data<'/auth/me'>>(anAccount())], [APPOINTMENT]: [ok<Detail>(appointment)], [PAYMENT]: [none], 'POST /payments': [ok<Payment>(payment, 201)] };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname.replace('/api/v1', '');
    if (path === '/sanctum/csrf-cookie') return new Response(null, { status: 204 });
    const route = `${init.method ?? 'GET'} ${path}`;
    calls.push({ route, key: (init.headers as Record<string, string>)?.['Idempotency-Key'], body: init.body ? JSON.parse(String(init.body)) : undefined });
    const queue = routes[route] ?? [none];
    const reply = queue.length > 1 ? queue.shift()! : queue[0];
    if (reply === 'network') throw new TypeError('offline');
    return Response.json(reply[1], { status: reply[0] });
  }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const view = () => render(<SessionProvider><AppointmentView id={ID} /></SessionProvider>);
const posts = () => calls.filter((c) => c.route === 'POST /payments');
const pay = async (method = 'GCASH', button = 'Continue to payment') => {
  fireEvent.change(await screen.findByLabelText('Payment method'), { target: { value: method } });
  fireEvent.click(screen.getByRole('button', { name: button }));
};

describe('paying for an appointment', () => {
  it('asks for a method, sends no money fields and links to the provider without calling it paid', async () => {
    view();
    fireEvent.click(await screen.findByRole('button', { name: 'Continue to payment' }));
    expect(screen.getByText('Choose how to pay.')).toBeTruthy();
    expect(posts()).toHaveLength(0);
    await pay();
    const link = await screen.findByRole('link', { name: /Open the payment page/ });
    expect(link.getAttribute('href')).toBe(URL_);
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(posts()[0].body).toEqual({ payable_type: 'APPOINTMENT', payable_id: ID, method: 'GCASH' });
    expect(posts()[0].key).toMatch(/^[0-9a-f-]{36}$/);
    expect(screen.getByText(/is not confirmed yet/)).toBeTruthy();
    expect(screen.queryByText(/appointment is confirmed/)).toBeNull();
    expect(screen.queryByLabelText('Payment method')).toBeNull();
  });

  it('shows confirmed only after the server says so, by polling', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    routes[PAYMENT] = [ok<Payment>(payment), ok<Payment>(paid)];
    routes[APPOINTMENT] = [ok<Detail>(appointment), ok<Detail>({ ...appointment, status: 'CONFIRMED', hold_expires_at: null })];
    view();
    await screen.findByText(/is not confirmed yet/);
    await act(() => vi.advanceTimersByTimeAsync(12_000));
    expect(await screen.findByText(/Your appointment is confirmed/)).toBeTruthy();
    expect(screen.getByText('Confirmed')).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Open the payment page/ })).toBeNull();
  });

  it('retries an unknown outcome with the same key and a locked method', async () => {
    routes['POST /payments'] = ['network', ok<Payment>(payment, 201)];
    view();
    await pay();
    expect(await screen.findByText(/We do not know whether the payment was started/)).toBeTruthy();
    expect((screen.getByLabelText('Payment method') as HTMLSelectElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByRole('link', { name: /Open the payment page/ });
    expect(posts()).toHaveLength(2);
    expect(posts()[1].key).toBe(posts()[0].key);
  });

  it('says plainly when online payment is unavailable', async () => {
    routes['POST /payments'] = [refuse(503, 'DEPENDENCY_UNAVAILABLE')];
    view();
    await pay();
    expect(await screen.findByText(/Online payment is not available right now/)).toBeTruthy();
  });

  it('shows the open payment when another method is already in progress', async () => {
    routes[PAYMENT] = [none, ok<Payment>(payment)];
    routes['POST /payments'] = [refuse(409, 'INVALID_STATE_TRANSITION', 'payment_in_progress')];
    view();
    await pay('MAYA');
    expect(await screen.findByText(/another method is already in progress/)).toBeTruthy();
    expect(screen.getByText(/Your GCash payment/)).toBeTruthy();
  });

  it.each<[Payment['status'], RegExp]>([['FAILED', /did not go through/], ['EXPIRED', /payment expired/], ['CANCELLED', /was cancelled/]])('shows a %s payment and lets the patient try again', async (status, text) => {
    routes[PAYMENT] = [ok<Payment>({ ...payment, status, next_action: null, can_start_payment: true })];
    view();
    expect(await screen.findByText(text)).toBeTruthy();
    await pay('MAYA');
    await waitFor(() => expect(posts()).toHaveLength(1));
  });

  it('gets the link again with the same method when the server has none', async () => {
    routes[PAYMENT] = [ok<Payment>({ ...payment, status: 'INITIATED', next_action: null })];
    view();
    fireEvent.click(await screen.findByRole('button', { name: 'Get the payment link again' }));
    await screen.findByRole('link', { name: /Open the payment page/ });
    expect(posts()[0].body).toMatchObject({ method: 'GCASH' });
  });

  it('never follows a script address', async () => {
    routes[PAYMENT] = [ok<Payment>({ ...payment, next_action: { type: 'DEEP_LINK', url: 'javascript:alert(1)' } })];
    view();
    await screen.findByText(/is not confirmed yet/);
    expect(screen.queryByRole('link', { name: /Open the payment page/ })).toBeNull();
  });

  it('does not offer payment when the payment state cannot be read', async () => {
    routes[PAYMENT] = [refuse(500, 'SERVER_ERROR'), none];
    view();
    expect(await screen.findByText(/Do not pay again until/)).toBeTruthy();
    expect(screen.queryByLabelText('Payment method')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByLabelText('Payment method')).toBeTruthy();
  });

  it('offers a new booking, not payment, after the reservation ended', async () => {
    routes[APPOINTMENT] = [ok<Detail>({ ...appointment, status: 'EXPIRED', hold_expires_at: null })];
    view();
    expect((await screen.findByRole('link', { name: 'Book a new time' })).getAttribute('href')).toBe('/book/d1');
    expect(screen.queryByLabelText('Payment method')).toBeNull();
  });

  it('says that a requested refund waits for staff approval', async () => {
    routes[APPOINTMENT] = [ok<Detail>({ ...appointment, status: 'CANCELLED', hold_expires_at: null, allowed_actions: [] })];
    routes[PAYMENT] = [ok<Payment>({ ...payment, status: 'PAID', paid_at: soon, next_action: null, appointment_status: 'CANCELLED', refund: { status: 'REQUESTED', reason_code: 'PATIENT_CANCELLATION', amount: payment.amount } })];
    view();
    expect(await screen.findByText(/A refund of ₱650\.00 is requested and waits for staff approval\. No money has been returned yet\./)).toBeTruthy();
  });

  it('reports a refund as not completed until it is', async () => {
    routes[APPOINTMENT] = [ok<Detail>({ ...appointment, status: 'CANCELLED', hold_expires_at: null, allowed_actions: [] })];
    routes[PAYMENT] = [ok<Payment>({ ...paid, appointment_status: 'CANCELLED', refund: { status: 'PROCESSING', reason_code: 'CAPTURE_ON_CANCELLED_BOOKING', amount: payment.amount } })];
    view();
    expect(await screen.findByText(/A refund of ₱650.00 is recorded but not completed yet/)).toBeTruthy();
  });

  it('uses a new key after the server showed the payment of a lost request', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    routes['POST /payments'] = ['network', ok<Payment>(payment, 201)];
    routes[PAYMENT] = [none, ok<Payment>(payment), ok<Payment>({ ...payment, status: 'FAILED', next_action: null, can_start_payment: true })];
    view();
    await pay();
    await screen.findByText(/is not confirmed yet/);
    await act(() => vi.advanceTimersByTimeAsync(12_000));
    await screen.findByText(/did not go through/);
    await pay();
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1].key).not.toBe(posts()[0].key);
  });

  it('keeps the key after a concurrent change', async () => {
    routes['POST /payments'] = [refuse(409, 'CONCURRENT_MODIFICATION'), ok<Payment>(payment, 201)];
    view();
    await pay();
    await screen.findByText(/being changed at the same time/);
    await pay();
    await screen.findByRole('link', { name: /Open the payment page/ });
    expect(posts()[1].key).toBe(posts()[0].key);
  });

  it.each([['hold_expired', /reserved time has ended, so/], ['not_awaiting_payment', /no longer waiting for payment/]])('explains a %s refusal', async (reason, text) => {
    routes['POST /payments'] = [refuse(409, 'INVALID_STATE_TRANSITION', reason)];
    view();
    await pay();
    expect(await screen.findByText(text)).toBeTruthy();
  });

  it('pauses polling in a hidden tab, then stops after the limit and says so', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    routes[PAYMENT] = [ok<Payment>(payment)];
    const reads = () => calls.filter((c) => c.route === PAYMENT).length;
    view();
    await screen.findByText(/is not confirmed yet/);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(reads()).toBe(1);
    hidden.mockReturnValue(false);
    await act(() => vi.advanceTimersByTimeAsync(12_000 * 50));
    expect(screen.getByText(/We stopped checking automatically/)).toBeTruthy();
    expect(screen.queryByText(/This page updates/)).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(reads()).toBe(51);
    hidden.mockRestore();
  });

  it.each<[NonNullable<Payment['next_action']>['type'], string]>([['REDIRECT', 'http://pay.example.test/x'], ['DEEP_LINK', 'intent://pay']])('refuses a %s link to %s and sends the patient to the clinic, not into a retry', async (type, url) => {
    routes[PAYMENT] = [ok<Payment>({ ...payment, next_action: { type, url } })];
    view();
    expect(await screen.findByText(/We cannot open this payment link here/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Open the payment page/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Get the payment link again' })).toBeNull();
  });

  it('warns not to pay an open payment on a cancelled booking', async () => {
    routes[APPOINTMENT] = [ok<Detail>({ ...appointment, status: 'CANCELLED', hold_expires_at: null, allowed_actions: [] })];
    routes[PAYMENT] = [ok<Payment>({ ...payment, appointment_status: 'CANCELLED', next_action: null })];
    view();
    expect(await screen.findByText(/Do not pay on the provider/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Get the payment link again' })).toBeNull();
  });

  it('hides the panel when the server forbids it', async () => {
    routes[PAYMENT] = [refuse(403, 'FORBIDDEN')];
    view();
    await screen.findByRole('heading', { level: 1 });
    await waitFor(() => expect(calls.some((c) => c.route === PAYMENT)).toBe(true));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Payment' })).toBeNull());
  });

  it.each<[NonNullable<Payment['refund']>['status'] | null, RegExp]>([
    [null, /The appointment is cancelled\. Contact the clinic about a refund/],
    ['SUCCEEDED', /₱650.00 was refunded/],
    ['FAILED', /A refund of ₱650.00 did not go through/],
  ])('words a paid, cancelled booking with refund %s', async (refund, text) => {
    routes[APPOINTMENT] = [ok<Detail>({ ...appointment, status: 'CANCELLED', hold_expires_at: null, allowed_actions: [] })];
    routes[PAYMENT] = [ok<Payment>({ ...paid, appointment_status: 'CANCELLED', refund: refund && { status: refund, reason_code: 'CAPTURE_ON_CANCELLED_BOOKING', amount: payment.amount } })];
    view();
    expect(await screen.findByText(text)).toBeTruthy();
  });

  it('asks for no payment on a free visit', async () => {
    routes[APPOINTMENT] = [ok<Detail>({ ...appointment, fee: { amount: 0, currency: 'PHP' } })];
    view();
    await screen.findByRole('heading', { level: 1, name: 'Appointment MCTEST2345' });
    expect(screen.queryByRole('heading', { name: 'Payment' })).toBeNull();
    expect(calls.some((c) => c.route === PAYMENT)).toBe(false);
  });

  it('shows no pay form or link, and says so, when the server does not offer pay', async () => {
    routes[APPOINTMENT] = [ok<Detail>({ ...appointment, allowed_actions: ['cancel'] })];
    view();
    expect(await screen.findByText(/Online payment is not available right now/)).toBeTruthy();
    expect(screen.queryByLabelText('Payment method')).toBeNull();
    expect(screen.queryByRole('link', { name: /Open the payment page/ })).toBeNull();
  });

  it('keeps an open payment visible without pay, with no payment link or new attempt', async () => {
    routes[APPOINTMENT] = [ok<Detail>({ ...appointment, allowed_actions: ['cancel'] })];
    routes[PAYMENT] = [ok<Payment>(payment)];
    view();
    expect(await screen.findByText(/Your GCash payment/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Open the payment page/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Get the payment link again' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Check payment status' })).toBeTruthy();
    expect(posts()).toHaveLength(0);
  });
});

describe('cancelling an open payment', () => {
  const CANCEL = 'POST /payments/pay1/cancel';
  const press = async (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });

  it('asks first, sends a key, and lets the patient start again only on the server’s answer', async () => {
    routes[PAYMENT] = [ok<Payment>(payment)];
    routes[CANCEL] = [ok<Payment>({ ...payment, status: 'CANCELLED', next_action: null, can_start_payment: true })];
    view();
    await screen.findByRole('button', { name: 'Cancel this payment' });
    await press('Cancel this payment');
    expect(calls.filter((c) => c.route === CANCEL)).toHaveLength(0);
    await press('Yes, cancel the payment');
    expect(await screen.findByText('The payment was cancelled.')).toBeTruthy();
    expect(calls.find((c) => c.route === CANCEL)!.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(screen.getByLabelText('Payment method')).toBeTruthy();
  });

  it('says it was already paid, and reads the payment again', async () => {
    routes[PAYMENT] = [ok<Payment>(payment), ok<Payment>(paid)];
    routes[CANCEL] = [refuse(409, 'INVALID_STATE_TRANSITION', 'payment_already_paid')];
    view();
    await screen.findByRole('button', { name: 'Cancel this payment' });
    await press('Cancel this payment');
    await press('Yes, cancel the payment');
    expect(await screen.findByText('This payment was already made, so it cannot be cancelled.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cancel this payment' })).toBeNull();
  });

  it('offers neither paying nor cancelling while finance checks a wrong amount', async () => {
    routes[PAYMENT] = [ok<Payment>({ ...payment, status: 'FAILED', under_review: true, next_action: null })];
    // What the server sends during a review: `pay` is not offered.
    routes[APPOINTMENT] = [ok<Detail>({ ...appointment, allowed_actions: ['cancel'] })];
    view();
    expect(await screen.findByText('We received a payment that does not match the amount. Our finance team is checking it. Do not pay again.')).toBeTruthy();
    expect(screen.queryByText(/did not go through|not available|Try again later/)).toBeNull();
    expect(screen.queryByLabelText('Payment method')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel this payment' })).toBeNull();
  });

  const confirmCancel = async () => {
    await press('Cancel this payment');
    await press('Yes, cancel the payment');
  };
  const cancels = () => calls.filter((c) => c.route === CANCEL);
  const UNSURE = /We do not know whether the payment was cancelled/;

  it('says an unanswered cancel is unknown and repeats it with the same key (review-6w7 m-5)', async () => {
    routes[PAYMENT] = [ok<Payment>(payment)];
    routes[CANCEL] = ['network', 'network'];
    view();
    await screen.findByRole('button', { name: 'Cancel this payment' });
    await confirmCancel();
    expect(screen.getByText(UNSURE)).toBeTruthy();
    expect(screen.queryByText('The payment was cancelled.')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Payment' }));
    await confirmCancel();
    expect(cancels()[1].key).toBe(cancels()[0].key);
  });

  it('drops the unknown message once the server says the payment is final (n-2)', async () => {
    routes[PAYMENT] = [ok<Payment>(payment), ok<Payment>({ ...payment, status: 'CANCELLED', next_action: null })];
    routes[CANCEL] = ['network'];
    view();
    await screen.findByRole('button', { name: 'Cancel this payment' });
    await confirmCancel();
    expect(screen.getByText('The payment was cancelled.')).toBeTruthy();
    expect(screen.queryByText(UNSURE)).toBeNull();
  });

  it('says when the provider could not cancel yet, and "Keep it" keeps the keyboard in the section (m-5, n-3)', async () => {
    routes[PAYMENT] = [ok<Payment>(payment)];
    routes[CANCEL] = [refuse(409, 'INVALID_STATE_TRANSITION', 'payment_not_cancellable')];
    view();
    await screen.findByRole('button', { name: 'Cancel this payment' });
    await confirmCancel();
    expect(screen.getByText('The payment provider could not cancel this payment yet. Check its status and try again.')).toBeTruthy();
    await press('Cancel this payment');
    await press('Keep it');
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Payment' }));
  });

  it('a status check asked for before the cancel cannot overwrite its answer (m-5)', async () => {
    routes[PAYMENT] = [ok<Payment>(payment)];
    routes[CANCEL] = [ok<Payment>({ ...payment, status: 'CANCELLED', next_action: null })];
    view();
    await screen.findByRole('button', { name: 'Cancel this payment' });
    const real = globalThis.fetch;
    let late!: () => void;
    let held = false;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      if (!held && String(url).endsWith('/payment')) {
        held = true;
        await new Promise<void>((resolve) => { late = resolve; });
        return Response.json(ok<Payment>(payment)[1], { status: 200 });
      }
      return real(url, init);
    });
    await press('Check payment status');
    await confirmCancel();
    await act(async () => late());
    expect(screen.getByText('The payment was cancelled.')).toBeTruthy();
  });
});

describe('the server says whether a new payment can be started (6P-4)', () => {
  const returned: Payment = { ...payment, status: 'REFUNDED', paid_at: soon, next_action: null, refund: { status: 'SUCCEEDED', reason_code: 'PAYMENT_CANCELLED_BY_PAYER', amount: payment.amount } };
  const press = async (name: string) => { const button = await screen.findByRole('button', { name }); await act(async () => { fireEvent.click(button); }); };

  it('offers a new payment after the cancelled money was returned', async () => {
    routes[PAYMENT] = [ok<Payment>({ ...returned, can_start_payment: true })];
    view();
    expect(await screen.findByText(/It was returned in full/)).toBeTruthy();
    await pay('MAYA');
    await waitFor(() => expect(posts()[0].body).toMatchObject({ method: 'MAYA' }));
    expect(screen.queryByText(/appointment is confirmed/)).toBeNull();
  });

  it.each<[string, Payment]>([['REFUNDED', returned], ['FAILED', { ...payment, status: 'FAILED', next_action: null }]])('offers none after a %s payment when the server does not', async (_, data) => {
    routes[PAYMENT] = [ok<Payment>(data)];
    view();
    await screen.findByRole('heading', { name: 'Payment' });
    await screen.findByText(/returned in full|did not go through/);
    expect(screen.queryByLabelText('Payment method')).toBeNull();
  });

  it('treats a refund closed with no money as none (D-10e)', async () => {
    const closed: NonNullable<Payment['refund']> = { status: 'CLOSED', reason_code: 'SERVICE_ISSUE', amount: { amount: 0, currency: 'PHP' } };
    routes[PAYMENT] = [ok<Payment>({ ...payment, status: 'FAILED', next_action: null, refund: closed, can_start_payment: true })];
    view();
    expect(await screen.findByText(/did not go through. Your appointment is not confirmed/)).toBeTruthy();
    expect(screen.getByLabelText('Payment method')).toBeTruthy();
    expect(screen.queryByText(/refund|₱0.00/i)).toBeNull();
  });

  const asked: Payment = { ...payment, cancel_requested: true, next_action: null };

  it('says "You asked to cancel" from the server’s flag, also on a fresh load, and gets the link again', async () => {
    routes[PAYMENT] = [ok<Payment>(asked)];
    view();
    expect(await screen.findByText(/You asked to cancel this payment/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Open the payment page/ })).toBeNull();
    await press('Continue with this payment');
    expect(await screen.findByRole('link', { name: /Open the payment page/ })).toBeTruthy();
    expect(posts()[0].body).toMatchObject({ method: 'GCASH' });
  });

  it('shows the link and no such claim when the server says no cancel is recorded', async () => {
    routes[PAYMENT] = [ok<Payment>(payment)];
    routes['POST /payments/pay1/cancel'] = ['network'];
    view();
    await press('Cancel this payment');
    await press('Yes, cancel the payment');
    expect(await screen.findByRole('link', { name: /Open the payment page/ })).toBeTruthy();
    expect(screen.queryByText(/You asked to cancel this payment/)).toBeNull();
  });

  it('keeps no old link when neither the cancel nor the next read is answered', async () => {
    routes[PAYMENT] = [ok<Payment>(payment), 'network'];
    routes['POST /payments/pay1/cancel'] = ['network'];
    view();
    await screen.findByRole('link', { name: /Open the payment page/ });
    await press('Cancel this payment');
    await press('Yes, cancel the payment');
    expect(await screen.findByRole('button', { name: 'Get the payment link again' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Open the payment page/ })).toBeNull();
    expect(screen.queryByText(/You asked to cancel this payment/)).toBeNull();
  });

  it('holds back the link of a payment whose cancel got no answer, until the patient goes on with it', async () => {
    routes[PAYMENT] = [ok<Payment>(payment), ok<Payment>(asked)];
    routes['POST /payments/pay1/cancel'] = ['network'];
    view();
    await screen.findByRole('link', { name: /Open the payment page/ });
    await press('Cancel this payment');
    await press('Yes, cancel the payment');
    expect(await screen.findByText(/money paid for it may be returned/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Open the payment page/ })).toBeNull();
    await press('Continue with this payment');
    expect(await screen.findByRole('link', { name: /Open the payment page/ })).toBeTruthy();
    expect(posts()[0].body).toMatchObject({ method: 'GCASH' });
  });

  it('says late money is returned after a cancel the server accepted, whatever it closed as', async () => {
    routes[PAYMENT] = [ok<Payment>(payment)];
    routes['POST /payments/pay1/cancel'] = [ok<Payment>({ ...payment, status: 'EXPIRED', next_action: null, can_start_payment: true })];
    view();
    await press('Cancel this payment');
    await press('Yes, cancel the payment');
    expect(await screen.findByText(/still arrives, it is returned in full/)).toBeTruthy();
    expect(screen.getByLabelText('Payment method')).toBeTruthy();
  });
});

// check-fees27 M-1: one page never says that the money is back and that it is not.
describe('the visit is read again while the money returns', () => {
  const NOT_BACK = 'Paid online, not returned so far';
  const money = { amount: 65000, currency: 'PHP' };
  const before: Detail = { ...appointment, status: 'CANCELLED', hold_expires_at: null, allowed_actions: [], paid_online: money };
  const after: Detail = { ...before, paid_online: { amount: 0, currency: 'PHP' } };
  const refunded = (status: NonNullable<Payment['refund']>['status']): Payment => ({ ...paid, status: status === 'SUCCEEDED' ? 'REFUNDED' : 'PAID', appointment_status: 'CANCELLED', paid_at: soon, refund: { status, amount: money, reason_code: 'BOOKING_NOT_APPROVED' } });
  const visits = () => calls.filter((c) => c.route === APPOINTMENT).length;
  const reads = () => calls.filter((c) => c.route === PAYMENT).length;

  it('reads it again when the refund had ended after the visit was read, once only', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    routes[APPOINTMENT] = [ok<Detail>(before), ok<Detail>(after)];
    routes[PAYMENT] = [ok<Payment>(refunded('SUCCEEDED'))];
    view();
    await screen.findByText(/₱650\.00 was refunded/);
    await waitFor(() => expect(screen.queryByText(NOT_BACK)).toBeNull());
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(visits()).toBe(2);
    expect(reads()).toBe(1);
  });

  it('keeps checking while the refund is approved or processing, then reads the visit again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    routes[APPOINTMENT] = [ok<Detail>(before), ok<Detail>(before), ok<Detail>(before), ok<Detail>(after)];
    routes[PAYMENT] = [ok<Payment>(refunded('APPROVED')), ok<Payment>(refunded('PROCESSING')), ok<Payment>(refunded('SUCCEEDED'))];
    view();
    await screen.findByText(/is recorded but not completed yet/);
    expect(screen.getByText(NOT_BACK)).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(24_000));
    await screen.findByText(/₱650\.00 was refunded/);
    await waitFor(() => expect(screen.queryByText(NOT_BACK)).toBeNull());
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(reads()).toBe(3);
    expect(visits()).toBe(4);
  });

  it('stops checking at the limit, and "Check payment status" still clears it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    routes[APPOINTMENT] = [ok<Detail>(before)];
    routes[PAYMENT] = [ok<Payment>(refunded('PROCESSING'))];
    view();
    await screen.findByText(/is recorded but not completed yet/);
    await act(() => vi.advanceTimersByTimeAsync(12_000 * 50));
    expect(screen.getByText(/We stopped checking automatically/)).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(reads()).toBe(51);
    expect(visits()).toBe(2);
    routes[APPOINTMENT] = [ok<Detail>(after)];
    routes[PAYMENT] = [ok<Payment>(refunded('SUCCEEDED'))];
    fireEvent.click(screen.getByRole('button', { name: 'Check payment status' }));
    await screen.findByText(/₱650\.00 was refunded/);
    await waitFor(() => expect(screen.queryByText(NOT_BACK)).toBeNull());
  });

  it('does not check a refund that waits for staff', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    routes[APPOINTMENT] = [ok<Detail>(before)];
    routes[PAYMENT] = [ok<Payment>(refunded('REQUESTED'))];
    view();
    await screen.findByText(/waits for staff approval/);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(reads()).toBe(1);
  });
});

// check-fees27 M-2, the website's side: nothing to pay with after "too late".
describe('a payment refused as too late with one already open', () => {
  it('offers no link, no time to pay by and no restart, whatever the visit still says', async () => {
    routes[PAYMENT] = [ok<Payment>({ ...payment, next_action: null })];
    routes['POST /payments'] = [refuse(409, 'INVALID_STATE_TRANSITION', 'approval_time_passed')];
    view();
    await screen.findByText(/is not confirmed yet/);
    routes[PAYMENT] = [ok<Payment>(payment)];
    fireEvent.click(screen.getByRole('button', { name: 'Get the payment link again' }));
    await screen.findByText(/It is too late for the clinic to answer/);
    await waitFor(() => expect(calls.filter((c) => c.route === PAYMENT).length).toBeGreaterThan(1));
    expect(screen.queryByRole('link', { name: /Open the payment page/ })).toBeNull();
    expect(screen.queryByText(/Pay by /)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Get the payment link again' })).toBeNull();
  });
});
