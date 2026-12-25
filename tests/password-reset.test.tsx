import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MAY_HAVE_CHANGED, ResetPasswordForm, UNKNOWN_OUTCOME } from '@/components/patient/ResetPasswordForm';
import { SESSION_ENDED, SessionProvider, useSession } from '@/lib/session';

function SessionProbe() {
  const { status, notice } = useSession();
  return <p data-testid="session-status">{`${status}|${notice ?? ''}`}</p>;
}

const server = vi.hoisted(() => {
  const state = { routes: {} as Record<string, () => Response>, calls: [] as { key: string; body: string }[] };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const path = new URL(request.url).pathname.replace('/api/v1', '');
    const key = `${request.method} ${path}`;
    state.calls.push({ key, body: request.method === 'GET' ? '' : await request.text() });
    if (path === '/sanctum/csrf-cookie') return new Response(null, { status: 204 });
    const route = state.routes[key];
    if (!route) throw new TypeError('network');
    return route();
  }) as typeof fetch;
  return state;
});

import { anAccount, type Data } from './contract';

type Code = Data<'/auth/forgot-password', 'post'>;
type Verified = Data<'/auth/otp/verify', 'post'>;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ok = <T = never,>(data: NoInfer<T>, status = 200) => () => json(status, { success: true, data, meta: {}, message: null });
const fail = (status: number, message: string, errors: Record<string, string[]> = {}) => () => json(status, { success: false, message, errors, code: 'ERROR' });

const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = async (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const called = (key: string) => server.calls.filter((c) => c.key === key);

async function toPasswordStep() {
  await act(async () => { render(<SessionProvider><ResetPasswordForm /></SessionProvider>); });
  await enterPasswordStep();
}

async function enterPasswordStep() {
  type('Email or mobile number', '0917 000 0000');
  await click('Send code');
  type('6-digit code', '123456');
  await click('Verify');
  type('New password', 'synthetic-pass-2');
  type('Confirm new password', 'synthetic-pass-2');
}

beforeEach(() => {
  server.routes = {
    'GET /auth/me': fail(401, 'Unauthenticated.'),
    'POST /auth/forgot-password': ok<Code>({ challenge_id: 'c1', channel: 'SMS', destination_masked: '+63*******000', expires_at: '2026-12-08T00:05:00Z' }, 202),
    'POST /auth/otp/verify': ok<Verified>({ verification_token: 'v'.repeat(64), expires_in_minutes: 10 }),
    'POST /auth/reset-password': ok<Data<'/auth/reset-password', 'post'>>({}),
  };
  server.calls = [];
});

describe('password reset', () => {
  it('checks the contact before sending anything', async () => {
    await act(async () => { render(<SessionProvider><ResetPasswordForm /></SessionProvider>); });
    type('Email or mobile number', '12345');
    await click('Send code');
    expect(screen.getByLabelText('Email or mobile number').getAttribute('aria-invalid')).toBe('true');
    expect(called('POST /auth/forgot-password')).toHaveLength(0);
  });

  it('does not say whether the account exists, sends the token once and stores nothing', async () => {
    await act(async () => { render(<SessionProvider><ResetPasswordForm /></SessionProvider>); });
    type('Email or mobile number', '0917 000 0000');
    await click('Send code');
    expect(screen.getByText(/^If an account uses \+63\*+000, we have sent/)).toBeTruthy();
    type('6-digit code', '123456');
    await click('Verify');
    type('New password', 'synthetic-pass-2');
    type('Confirm new password', 'synthetic-pass-3');
    await click('Change password');
    expect(screen.getByText('The passwords do not match.')).toBeTruthy();
    expect(called('POST /auth/reset-password')).toHaveLength(0);
    type('Confirm new password', 'synthetic-pass-2');
    await click('Change password');
    expect(screen.getByText(/Your password was changed/)).toBeTruthy();
    expect(JSON.parse(called('POST /auth/reset-password')[0].body)).toEqual({ mobile: '09170000000', verification_token: 'v'.repeat(64), password: 'synthetic-pass-2', password_confirmation: 'synthetic-pass-2' });
    expect(localStorage.length + sessionStorage.length).toBe(0);
  });

  it('keeps the checked code when the server refuses the password', async () => {
    server.routes['POST /auth/reset-password'] = fail(422, 'Validation failed', { password: ['This password has appeared in a data leak.'] });
    await toPasswordStep();
    await click('Change password');
    expect(screen.getByText('This password has appeared in a data leak.')).toBeTruthy();
    server.routes['POST /auth/reset-password'] = ok<Data<'/auth/reset-password', 'post'>>({});
    await click('Change password');
    expect(screen.getByText(/Your password was changed/)).toBeTruthy();
    expect(called('POST /auth/otp/verify')).toHaveLength(1);
  });

  it('starts again when the verification has expired', async () => {
    server.routes['POST /auth/reset-password'] = fail(422, 'Expired.', { verification_token: ['This verification has expired. Please request a new code.'] });
    await toPasswordStep();
    await click('Change password');
    expect(screen.getByRole('heading', { name: 'Step 1 of 3: Your contact' })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('This verification has expired. Please request a new code.');
  });

  it('does not claim failure when the outcome is unknown', async () => {
    delete server.routes['POST /auth/reset-password'];
    await toPasswordStep();
    await click('Change password');
    expect(screen.getByRole('alert').textContent).toBe(UNKNOWN_OUTCOME);
    expect(screen.getByRole('link', { name: 'Sign in' })).toBeTruthy();
  });

  it('does not say the reset failed when a retry finds the token spent after an unknown outcome', async () => {
    delete server.routes['POST /auth/reset-password'];
    await toPasswordStep();
    await click('Change password');
    server.routes['POST /auth/reset-password'] = fail(422, 'Expired.', { verification_token: ['This verification has expired. Please request a new code.'] });
    await click('Change password');
    expect(screen.getByRole('heading', { name: 'Step 1 of 3: Your contact' })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe(MAY_HAVE_CHANGED);
    // One link from the message, one from "Remembered it?".
    expect(screen.getAllByRole('link', { name: 'Sign in' })).toHaveLength(2);
  });

  it('shows the unknown-outcome message for a server fault and no field errors', async () => {
    server.routes['POST /auth/reset-password'] = fail(500, 'Server error.');
    await toPasswordStep();
    await click('Change password');
    expect(screen.getByRole('alert').textContent).toBe(UNKNOWN_OUTCOME);
    expect(screen.getByRole('heading', { name: 'Step 3 of 3: New password' })).toBeTruthy();
    expect(document.querySelectorAll('.field-error')).toHaveLength(0);
  });

  it('keeps the form on the code step for a wrong code', async () => {
    server.routes['POST /auth/otp/verify'] = fail(422, 'Invalid.', { code: ['The code is not correct.'] });
    await act(async () => { render(<SessionProvider><ResetPasswordForm /></SessionProvider>); });
    type('Email or mobile number', '0917 000 0000');
    await click('Send code');
    type('6-digit code', '000000');
    await click('Verify');
    expect(screen.getByText('The code is not correct.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Step 2 of 3: Enter your code' })).toBeTruthy();
    expect(called('POST /auth/reset-password')).toHaveLength(0);
  });

  it('shows the rate-limit message when a code request is refused', async () => {
    server.routes['POST /auth/forgot-password'] = fail(429, 'Too many.');
    await act(async () => { render(<SessionProvider><ResetPasswordForm /></SessionProvider>); });
    type('Email or mobile number', '0917 000 0000');
    await click('Send code');
    expect(screen.getByRole('alert').textContent).toBe('Too many attempts. Please wait a few minutes and try again.');
    expect(screen.getByRole('heading', { name: 'Step 1 of 3: Your contact' })).toBeTruthy();
  });

  it('pauses resend while counting down, then asks for a new challenge and verifies against it', async () => {
    vi.useFakeTimers();
    try {
      await act(async () => { render(<SessionProvider><ResetPasswordForm /></SessionProvider>); });
      type('Email or mobile number', '0917 000 0000');
      await click('Send code');
      expect(screen.getByRole('button', { name: 'Send a new code (in 60 s)' }).hasAttribute('disabled')).toBe(true);
      server.routes['POST /auth/forgot-password'] = ok<Code>({ challenge_id: 'c2', channel: 'SMS', destination_masked: '+63*******000', expires_at: '2026-12-08T00:05:00Z' }, 202);
      // One second per act, so React re-renders and schedules the next tick.
      for (let second = 0; second < 60; second += 1) {
        await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      }
      await click('Send a new code');
      expect(screen.getByText('A new code has been requested.')).toBeTruthy();
      expect(called('POST /auth/forgot-password')).toHaveLength(2);
      type('6-digit code', '123456');
      await click('Verify');
      expect(JSON.parse(called('POST /auth/otp/verify').at(-1)!.body).challenge_id).toBe('c2');
    } finally {
      vi.useRealTimers();
    }
  });

  it('ends a signed-in browser session after the reset', async () => {
    server.routes['GET /auth/me'] = ok<Data<'/auth/me'>>(anAccount({ id: 'synthetic-account' }));
    await act(async () => { render(<SessionProvider><ResetPasswordForm /><SessionProbe /></SessionProvider>); });
    expect(screen.getByTestId('session-status').textContent).toBe('signedIn|');
    await enterPasswordStep();
    server.routes['GET /auth/me'] = fail(401, 'Unauthenticated.');
    await click('Change password');
    expect(screen.getByText(/Your password was changed/)).toBeTruthy();
    expect(screen.getByTestId('session-status').textContent).toBe(`signedOut|${SESSION_ENDED}`);
  });
});
