import { act, fireEvent, render, screen } from '@testing-library/react';
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChangePassword, PASSWORD_UNKNOWN } from '@/components/patient/ChangePassword';
import { DeleteAccount } from '@/components/patient/DeleteAccount';
import { PaymentPanel } from '@/components/patient/PaymentPanel';
import { PaymentReturn } from '@/components/patient/PaymentReturn';
import { notConfirmed } from '@/lib/api';
import { afterSignIn } from '@/lib/next';
import { useIdempotencyKey, type AppointmentDetail } from '@/lib/appointments';

/** review-6w9 screens, and the password and deletion lookups of backend b223883. Synthetic data only. */
const session = vi.hoisted(() => ({ status: 'signedIn', account: { id: 'u1' }, refresh: vi.fn(), endSession: vi.fn() }));
vi.mock('@/lib/session', () => ({ useSession: () => session, REQUEST_TIMEOUT_MS: 10_000 }));

type Reply = [number, object] | 'network';
const ok = (data: unknown, meta: object = {}): Reply => [200, { success: true, data, meta }];
const refuse = (status: number, errors: Record<string, string[]> = {}): Reply => [status, { success: false, message: 'Refused.', errors }];

let routes: Record<string, Reply>;
let calls: { route: string; body: Record<string, string> }[];

beforeEach(() => {
  vi.clearAllMocks();
  calls = [];
  routes = {};
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname.replace('/api/v1', '');
    if (path === '/sanctum/csrf-cookie') return new Response(null, { status: 204 });
    const route = `${init.method ?? 'GET'} ${path}`;
    calls.push({ route, body: init.body ? JSON.parse(String(init.body)) : {} });
    const reply = routes[route] ?? refuse(404);
    if (reply === 'network') throw new TypeError('offline');
    return Response.json(reply[1], { status: reply[0] });
  });
});
afterEach(() => vi.unstubAllGlobals());

const sent = (route: string) => calls.filter((c) => c.route === route);
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = async (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const show = async (node: React.ReactNode) => act(async () => { render(node); });

describe('changing the password while signed in', () => {
  const PATH = 'POST /auth/change-password';
  const submit = async (password = 'synthetic-pass-2', confirmation = password) => {
    await show(<ChangePassword />);
    type('Current password', 'synthetic-pass-1');
    type('New password', password);
    type('Confirm new password', confirmation);
    await press('Change password');
  };

  it('is a page a visitor can come back to after signing in', () => {
    expect(afterSignIn('?next=%2Faccount%2Fpassword')).toBe('/account/password');
  });

  it('sends the current and new password and says the other devices were signed out', async () => {
    routes[PATH] = ok(null);
    await submit();
    expect(sent(PATH)[0].body).toEqual({ current_password: 'synthetic-pass-1', password: 'synthetic-pass-2', password_confirmation: 'synthetic-pass-2' });
    expect(screen.getByText('You are still signed in here. Your other devices were signed out.')).toBeTruthy();
  });

  it('sends nothing when the two new passwords differ, and shows the server’s refusal', async () => {
    await submit('synthetic-pass-2', 'synthetic-pass-3');
    expect(screen.getByText('The passwords do not match.')).toBeTruthy();
    expect(sent(PATH)).toHaveLength(0);
    routes[PATH] = refuse(422, { current_password: ['The password is incorrect.'] });
    type('Confirm new password', 'synthetic-pass-2');
    await press('Change password');
    expect(screen.getByText('The password is incorrect.')).toBeTruthy();
  });

  it('after a lost answer empties the form and does not send again by itself', async () => {
    routes[PATH] = 'network';
    await submit();
    expect(screen.getByRole('alert').textContent).toBe(PASSWORD_UNKNOWN);
    expect((screen.getByLabelText('Current password') as HTMLInputElement).value).toBe('');
    expect(sent(PATH)).toHaveLength(1);
  });
});

describe('a lost answer to the deletion request', () => {
  const ask = async () => {
    routes['POST /auth/account/deletion-request'] = 'network';
    await show(<DeleteAccount />);
    fireEvent.click(screen.getByRole('checkbox'));
    type('Password', 'synthetic-pass-1');
    await press('Delete my account');
  };

  it('asks with the same receipt and ends the session with the date when it was received', async () => {
    routes['POST /auth/account/deletion-status'] = ok({ received: true, deletion_scheduled_for: '2027-01-22T00:00:00Z' });
    await ask();
    expect(sent('POST /auth/account/deletion-status')[0].body.receipt).toBe(sent('POST /auth/account/deletion-request')[0].body.receipt);
    expect(session.endSession).toHaveBeenCalledWith(expect.stringContaining('Jan 22, 2027'));
  });

  it('says to check email or messages when the server does not know it', async () => {
    routes['POST /auth/account/deletion-status'] = ok({ received: false, deletion_scheduled_for: null });
    await ask();
    expect(screen.getByRole('alert').textContent).toContain('Check your email or messages.');
    expect(session.endSession).not.toHaveBeenCalled();
    session.refresh.mockResolvedValueOnce('signedOut');
    await press('Delete my account');
    expect(session.endSession).toHaveBeenCalledWith(expect.stringContaining('We could not confirm that your deletion request was received.'));
  });
});

const visit = { id: 'a1', status: 'PENDING_PAYMENT', payer_type: 'SELF_PAY', fee: { amount: 65000, currency: 'PHP' }, starts_at: '2027-01-05T01:00:00Z', timezone: 'Asia/Manila', doctor: { id: 'd1', display_name: 'Dr. Test' }, service: { id: 's1', name: 'Consultation' }, allowed_actions: ['pay'] };

describe('payment screens', () => {
  it('gives each look at a payment a time limit, shorter than the poll (m-3)', async () => {
    const limit = vi.spyOn(AbortSignal, 'timeout');
    await show(<PaymentPanel appointment={visit as unknown as AppointmentDetail} onChanged={async () => {}} />);
    expect(limit).toHaveBeenCalledWith(10_000);
    limit.mockRestore();
  });

  it('says visits were left out when there is a next page (m-7)', async () => {
    routes['GET /appointments'] = ok([visit], { next_cursor: 'more' });
    await show(<PaymentReturn />);
    expect(screen.getByText(/We checked 5 of your visits only/)).toBeTruthy();
  });

  it('keeps the retry key when nothing was sent (m-7)', () => {
    const { result } = renderHook(() => useIdempotencyKey());
    const key = result.current.keyFor('a1:GCASH');
    result.current.settle(notConfirmed());
    expect(result.current.keyFor('a1:GCASH')).toBe(key);
  });
});
