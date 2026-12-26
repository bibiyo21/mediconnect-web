import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONTACT_UNKNOWN, ContactChange } from '@/components/patient/ContactChange';
import { UNDER_REVIEW } from '@/components/patient/PaymentPanel';
import { PaymentReturn } from '@/components/patient/PaymentReturn';
import { afterSignIn } from '@/lib/next';
import { anAccount, anAppointment, type Data } from './contract';

const session = vi.hoisted(() => ({ status: 'signedIn', account: { id: 'u1', email: 'juan@example.test' as string | null, mobile_masked: null }, refresh: vi.fn() }));
vi.mock('@/lib/session', () => ({ useSession: () => session, REQUEST_TIMEOUT_MS: 10_000 }));

type Reply = [number, object] | 'network';
const ok = <T = never,>(data: NoInfer<T>, status = 200): Reply => [status, { success: true, data, meta: {} }];
const refuse = (status: number, errors: Record<string, string[]> = {}): Reply => [status, { success: false, message: 'Refused.', errors }];
/** The API's own "there is none". */
const noneFound: Reply = [404, { success: false, code: 'NOT_FOUND', message: 'Refused.', errors: {} }];

let routes: Record<string, Reply[]>;
let calls: { route: string; body: unknown; url: string }[];

beforeEach(() => {
  session.status = 'signedIn';
  session.account = { id: 'u1', email: 'juan@example.test', mobile_masked: null };
  vi.clearAllMocks();
  calls = [];
  routes = {
    'POST /auth/contact/otp': [ok<Data<'/auth/contact/otp', 'post'>>({ challenge_id: 'ch1', channel: 'EMAIL', destination_masked: 'n***@example.test', expires_at: '2027-01-01T00:10:00Z' }, 202)],
    'POST /auth/otp/verify': [ok<Data<'/auth/otp/verify', 'post'>>({ verification_token: 't'.repeat(64), expires_in_minutes: 10 })],
    'PUT /auth/contact': [ok<Data<'/auth/contact', 'put'>>(anAccount())],
  };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname.replace('/api/v1', '');
    if (path === '/sanctum/csrf-cookie') return new Response(null, { status: 204 });
    const route = `${init.method ?? 'GET'} ${path}`;
    calls.push({ route, url, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const queue = routes[route] ?? [noneFound];
    const reply = queue.length > 1 ? queue.shift()! : queue[0];
    if (reply === 'network') throw new TypeError('offline');
    return Response.json(reply[1], { status: reply[0] });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const sent = (route: string) => calls.filter((c) => c.route === route);
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = async (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const show = async (node: React.ReactNode) => act(async () => { render(node); });
const toCode = async () => {
  await show(<ContactChange kind="email" />);
  type('New email address', 'new@example.test');
  type('Password', 'synthetic-pass-1');
  await press('Send code');
};

describe('changing the email address or mobile number', () => {
  it('asks for the password, verifies the code once and puts the new address', async () => {
    routes['PUT /auth/contact'] = [refuse(429), ok<Data<'/auth/contact', 'put'>>(anAccount())];
    await toCode();
    expect(sent('POST /auth/contact/otp')[0].body).toEqual({ email: 'new@example.test', current_password: 'synthetic-pass-1' });
    type('6-digit code', '123456');
    await press('Save new email address');
    await press('Save new email address');
    expect(sent('POST /auth/otp/verify')).toHaveLength(1);
    expect(sent('PUT /auth/contact')[1].body).toEqual({ email: 'new@example.test', verification_token: 't'.repeat(64) });
    expect(screen.getByRole('heading', { name: 'Your email address was changed' })).toBeTruthy();
    expect(session.refresh).toHaveBeenCalled();
  });

  it('sends nothing without a valid number and the password, and shows the server’s refusal', async () => {
    routes['POST /auth/contact/otp'] = [refuse(422, { current_password: ['The password is incorrect.'] })];
    await show(<ContactChange kind="mobile" />);
    await press('Send code');
    expect(sent('POST /auth/contact/otp')).toHaveLength(0);
    type('New mobile number', '0917 123 4567');
    type('Password', 'wrong');
    await press('Send code');
    expect(sent('POST /auth/contact/otp')[0].body).toEqual({ mobile: '09171234567', current_password: 'wrong' });
    expect(screen.getByText('The password is incorrect.')).toBeTruthy();
  });

  it('does not say it was saved when the answer is lost', async () => {
    routes['PUT /auth/contact'] = ['network'];
    await toCode();
    type('6-digit code', '123456');
    await press('Save new email address');
    expect(screen.getByRole('alert').textContent).toBe(CONTACT_UNKNOWN);
    expect(session.refresh).toHaveBeenCalled();
    expect(screen.queryByText('Your email address was changed')).toBeNull();
  });
});

describe('a lost or slow answer to the change (review-6w8 m-4)', () => {
  it('goes to "changed" when the account read again has the new address', async () => {
    routes['PUT /auth/contact'] = ['network'];
    session.refresh.mockImplementation(async () => { session.account = { ...session.account, email: 'new@example.test' }; });
    await toCode();
    type('6-digit code', '123456');
    await press('Save new email address');
    expect(screen.getByRole('heading', { name: 'Your email address was changed' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save new email address' })).toBeNull();
  });

  it('for a mobile number offers the account, not the same button', async () => {
    routes['PUT /auth/contact'] = ['network'];
    await show(<ContactChange kind="mobile" />);
    type('New mobile number', '0917 123 4567');
    type('Password', 'synthetic-pass-1');
    await press('Send code');
    type('6-digit code', '123456');
    await press('Save new mobile number');
    expect(screen.getByRole('link', { name: 'Check your account' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save new mobile number' })).toBeNull();
  });

  it('gives each of the three requests a time limit', async () => {
    const limit = vi.spyOn(AbortSignal, 'timeout');
    await toCode();
    type('6-digit code', '123456');
    await press('Save new email address');
    expect(limit).toHaveBeenCalledTimes(3);
    limit.mockRestore();
  });
});

describe('rules of the contact form (review-6w8 m-6)', () => {
  it('needs the password, and an address that looks like one', async () => {
    await show(<ContactChange kind="email" />);
    type('New email address', 'new@example.test');
    await press('Send code');
    expect(screen.getByText('Enter your password.')).toBeTruthy();
    type('New email address', 'not-an-address');
    type('Password', 'synthetic-pass-1');
    await press('Send code');
    expect(screen.getByText('Enter a valid email address.')).toBeTruthy();
    expect(sent('POST /auth/contact/otp')).toHaveLength(0);
  });

  it('checks the session on 401', async () => {
    routes['POST /auth/contact/otp'] = [refuse(401)];
    await toCode();
    expect(session.refresh).toHaveBeenCalled();
  });

  it('forgets the proof after a new code and after the server refuses it', async () => {
    vi.useFakeTimers();
    try {
      routes['PUT /auth/contact'] = [refuse(429), refuse(422, { verification_token: ['The verification is invalid or has expired.'] }), ok<Data<'/auth/contact', 'put'>>(anAccount())];
      await toCode();
      expect((screen.getByRole('button', { name: /Send a new code/ }) as HTMLButtonElement).disabled).toBe(true);
      type('6-digit code', '123456');
      await press('Save new email address');
      for (let i = 0; i < 90; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      await press('Send a new code');
      type('6-digit code', '123456');
      await press('Save new email address');
      await press('Save new email address');
      expect(sent('POST /auth/otp/verify')).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

type Detail = Data<'/appointments/{id}'>;
type Payment = Data<'/payments/latest'>;
const visit = (id: string, extra: Partial<Detail> = {}) => anAppointment({ id, ...extra });
const payment = (extra: Partial<Payment> = {}): Payment => ({
  id: 'pay1', payable_type: 'APPOINTMENT', payable_id: 'a1', method: 'GCASH', amount: { amount: 65000, currency: 'PHP' }, status: 'PENDING', appointment_status: 'PENDING_PAYMENT',
  under_review: false, can_start_payment: false, cancel_requested: false, expires_at: '2027-01-05T00:30:00Z', paid_at: null, refund: null, next_action: null, ...extra,
});

describe('the payment return page', () => {
  const latest = 'GET /payments/latest';
  const detail = 'GET /appointments/a1';
  const found = (extra: Partial<Payment> = {}) => ok<Payment>(payment({ payable_id: 'a1', ...extra }));
  beforeEach(() => { routes[detail] = [ok<Detail>(visit('a1'))]; });

  it('shows only what the server says, whatever the address says', async () => {
    window.history.pushState({}, '', '/payments/return?status=paid&payment_id=evil');
    routes[latest] = [found()];
    await show(<PaymentReturn />);
    expect(screen.getByText('Your GCash payment of ₱650.00 is not confirmed yet. If you have paid, do not pay again.')).toBeTruthy();
    expect(screen.getByText(/Dr. Test/)).toBeTruthy();
    expect(screen.queryByText(/We received/)).toBeNull();
    expect(calls.every((c) => !c.url.includes('evil'))).toBe(true);
    expect(calls.map((c) => c.route)).toEqual([latest, detail]);
  });

  it('404 says that no payment was found; a failed read does not', async () => {
    await show(<PaymentReturn />);
    expect(screen.getByText(/We found no payment\. If you paid from another account/)).toBeTruthy();
    routes[latest] = ['network'];
    await press('Check again');
    expect(screen.getByRole('alert').textContent).toContain('Do not pay again');
    cleanup();
    await show(<PaymentReturn />);
    expect(screen.getByRole('alert').textContent).toContain('Do not pay again');
    expect(screen.queryByText(/We found no payment/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('never takes a 404 that is not the API’s own as "no payment"', async () => {
    routes[latest] = [refuse(404)];
    await show(<PaymentReturn />);
    expect(screen.getByRole('alert').textContent).toContain('Do not pay again');
    expect(screen.queryByText(/We found no payment/)).toBeNull();
  });

  it('keeps the payment when the visit cannot be read', async () => {
    routes[latest] = [found({ status: 'PAID', appointment_status: 'CONFIRMED' })];
    routes[detail] = [refuse(500)];
    await show(<PaymentReturn />);
    expect(screen.getByText(/We received your GCash payment of ₱650.00. Your appointment is confirmed./)).toBeTruthy();
    expect(screen.getByText('We could not load the visit details just now.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open this visit' }).getAttribute('href')).toBe('/account/appointments/a1');
  });

  it('a cancelled payment whose money came late is being returned, and the visit is not confirmed', async () => {
    const refund: NonNullable<Payment['refund']> = { status: 'PROCESSING', reason_code: 'PAYMENT_CANCELLED_BY_PAYER', amount: { amount: 65000, currency: 'PHP' } };
    routes[latest] = [found({ status: 'PAID', refund }), found({ status: 'REFUNDED', refund: { ...refund, status: 'SUCCEEDED' } })];
    await show(<PaymentReturn />);
    expect(screen.getByText(/This payment had been cancelled\. It is being returned in full\. Your visit is not confirmed\./)).toBeTruthy();
    expect(screen.queryByText(/Contact the clinic/)).toBeNull();
    await press('Check again');
    expect(screen.getByText(/It was returned in full: ₱650.00 was refunded\. Your visit is not confirmed\./)).toBeTruthy();
  });

  it('works signed out: asks to sign in, reads nothing, and comes back here', async () => {
    session.status = 'signedOut';
    await show(<PaymentReturn />);
    expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('/sign-in?next=%2Fpayments%2Freturn');
    expect(afterSignIn('?next=%2Fpayments%2Freturn')).toBe('/payments/return');
    expect(calls).toHaveLength(0);
  });

  it('warns about a waiting payment, shows a review as such, re-reads on return and cleans the address (m-6, n-5, n-6)', async () => {
    window.history.pushState({}, '', '/payments/return?status=paid');
    routes[latest] = [found(), found({ under_review: true })];
    await show(<PaymentReturn />);
    expect(window.location.search).toBe('');
    expect(screen.getByText(/If you have paid, do not pay again\./)).toBeTruthy();
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(screen.queryByText(/If you have paid, do not pay again\./)).toBeNull();
    expect(screen.getByText(UNDER_REVIEW)).toBeTruthy();
    await press('Check again');
    expect(screen.getByText(/Last checked at/)).toBeTruthy();
  });

  it('checks the session on 401, and says when the check failed', async () => {
    routes[latest] = [refuse(401)];
    await show(<PaymentReturn />);
    expect(session.refresh).toHaveBeenCalled();
    cleanup();
    session.status = 'unavailable';
    await show(<PaymentReturn />);
    expect(screen.getByRole('alert').textContent).toContain('Do not pay again');
  });

  it('builds the page again for another account, showing nothing of the one before', async () => {
    routes[latest] = [found(), noneFound];
    let again!: (node: React.ReactNode) => void;
    await act(async () => { again = render(<PaymentReturn />).rerender; });
    expect(screen.getByRole('heading', { level: 2 })).toBeTruthy();
    session.account = { ...session.account, id: 'u2' };
    await act(async () => { again(<PaymentReturn />); });
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
    expect(screen.getByText(/We found no payment/)).toBeTruthy();
  });
});

describe('"Send a new code" after a lost answer (review-6w9 m-5)', () => {
  it('still has the password', async () => {
    vi.useFakeTimers();
    session.refresh.mockReset();
    try {
      routes['PUT /auth/contact'] = ['network'];
      await toCode();
      type('6-digit code', '123456');
      await press('Save new email address');
      for (let i = 0; i < 90; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      await press('Send a new code');
      expect(sent('POST /auth/contact/otp')[1].body).toEqual({ email: 'new@example.test', current_password: 'synthetic-pass-1' });
    } finally {
      vi.useRealTimers();
    }
  });
});
