import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONTACT_UNKNOWN, ContactChange } from '@/components/patient/ContactChange';
import { PaymentReturn } from '@/components/patient/PaymentReturn';
import { afterSignIn } from '@/lib/next';

const session = vi.hoisted(() => ({ status: 'signedIn', account: { id: 'u1', email: 'juan@example.test', mobile_masked: null }, refresh: vi.fn() }));
vi.mock('@/lib/session', () => ({ useSession: () => session, REQUEST_TIMEOUT_MS: 10_000 }));

type Reply = [number, object] | 'network';
const ok = (data: unknown, status = 200): Reply => [status, { success: true, data, meta: {} }];
const refuse = (status: number, errors: Record<string, string[]> = {}): Reply => [status, { success: false, message: 'Refused.', errors }];

let routes: Record<string, Reply[]>;
let calls: { route: string; body: unknown; url: string }[];

beforeEach(() => {
  session.status = 'signedIn';
  vi.clearAllMocks();
  calls = [];
  routes = {
    'POST /auth/contact/otp': [ok({ challenge_id: 'ch1', destination_masked: 'n***@example.test' }, 202)],
    'POST /auth/otp/verify': [ok({ verification_token: 't'.repeat(64) })],
    'PUT /auth/contact': [ok({ id: 'u1' })],
  };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname.replace('/api/v1', '');
    if (path === '/sanctum/csrf-cookie') return new Response(null, { status: 204 });
    const route = `${init.method ?? 'GET'} ${path}`;
    calls.push({ route, url, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const queue = routes[route] ?? [refuse(404)];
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
    routes['PUT /auth/contact'] = [refuse(429), ok({ id: 'u1' })];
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

const visit = (id: string, extra: object = {}) => ({ id, status: 'PENDING_PAYMENT', payer_type: 'SELF_PAY', fee: { amount: 65000, currency: 'PHP' }, starts_at: '2027-01-05T01:00:00Z', timezone: 'Asia/Manila', doctor: { id: 'd1', display_name: 'Dr. Test' }, service: { id: 's1', name: 'Consultation' }, ...extra });
const payment = (extra: object = {}) => ({ id: 'pay1', method: 'GCASH', amount: { amount: 65000, currency: 'PHP' }, status: 'PENDING', appointment_status: 'PENDING_PAYMENT', under_review: false, refund: null, next_action: null, ...extra });

describe('the payment return page', () => {
  it('shows only what the server says, whatever the address says', async () => {
    window.history.pushState({}, '', '/payments/return?status=paid&payment_id=evil');
    routes['GET /appointments'] = [ok([visit('a1'), visit('a2', { payer_type: 'HMO' })])];
    routes['GET /appointments/a1/payment'] = [ok(payment())];
    await show(<PaymentReturn />);
    expect(screen.getByText('Your GCash payment of ₱650.00 is not confirmed yet.')).toBeTruthy();
    expect(screen.queryByText(/We received/)).toBeNull();
    expect(calls.every((c) => !c.url.includes('evil'))).toBe(true);
    expect(sent('GET /appointments/a2/payment')).toHaveLength(0);
  });

  it('says nothing was found, and does not say that when a read failed', async () => {
    routes['GET /appointments'] = [ok([visit('a1')])];
    await show(<PaymentReturn />);
    expect(screen.getByText('We found no payment for your upcoming visits.')).toBeTruthy();
    routes['GET /appointments/a1/payment'] = ['network'];
    await press('Check again');
    expect(screen.getByRole('alert').textContent).toContain('Do not pay again');
    expect(screen.queryByText('We found no payment for your upcoming visits.')).toBeNull();
  });

  it('works signed out: asks to sign in, reads nothing, and comes back here', async () => {
    session.status = 'signedOut';
    await show(<PaymentReturn />);
    expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('/sign-in?next=%2Fpayments%2Freturn');
    expect(afterSignIn('?next=%2Fpayments%2Freturn')).toBe('/payments/return');
    expect(calls).toHaveLength(0);
  });
});
