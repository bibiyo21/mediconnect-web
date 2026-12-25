import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountShell } from '@/components/patient/AccountShell';
import { SignInForm } from '@/components/patient/SignInForm';
import { SESSION_ENDED, SessionProvider, TWO_STEP_NEEDED, useSession } from '@/lib/session';

/** A session that now owes two-step sign-in is answered 401 MFA_REQUIRED (backend cca2434). The real session runs; fetch is faked. */
const replace = vi.fn();
const router = { replace, push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/account/family' }));

/** null: signed in. Otherwise the 401 the server gives, and whether it is the API's own envelope. */
let refusal: { code: string; envelope: boolean } | null;
import { anAccount, type Cookie, type Data } from './contract';

/** What POST /auth/login answers with `data`, when a test signs in. */
let login: Cookie<Data<'/auth/login', 'post'>> | null;
let session: ReturnType<typeof useSession>;

beforeEach(() => {
  refusal = null;
  login = null;
  replace.mockReset();
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    // Signing in, and the sign-out that follows a setup-only session, are answered apart from the session check.
    if (login && url.endsWith('/sanctum/csrf-cookie')) return new Response(null, { status: 204 });
    if (login && /\/auth\/(login|logout)$/.test(url)) return new Response(JSON.stringify({ success: true, data: login }), { status: 200 });
    return refusal
      ? new Response(JSON.stringify({ ...(refusal.envelope ? { success: false } : {}), message: 'No.', code: refusal.code }), { status: 401 })
      : new Response(JSON.stringify({ data: { ...anAccount(), ...({ unread_count: 0 } satisfies Data<'/notifications/unread-count'>) } }), { status: 200 });
  });
});
afterEach(() => vi.unstubAllGlobals());

const owes = { code: 'MFA_REQUIRED', envelope: true };

function Probe() {
  // eslint-disable-next-line react-hooks/globals -- the test drives the context from outside
  session = useSession();
  return null;
}
const mount = () => act(async () => { render(<SessionProvider><Probe /><AccountShell>page</AccountShell></SessionProvider>); });
const check = () => act(async () => { await session.refresh(); });

describe('why a session that owes two-step sign-in is at the sign-in page', () => {
  it('says so, not that the session ended, and keeps the way back', async () => {
    await mount();
    refusal = owes;
    await check();
    expect([session.status, session.notice]).toEqual(['signedOut', TWO_STEP_NEEDED]);
    expect(replace).toHaveBeenCalledWith('/sign-in?next=%2Faccount%2Ffamily');
  });

  it('tells an account with or without two-step sign-in what signing in will do (B-2)', () => {
    expect(TWO_STEP_NEEDED).toBe('This account now needs two-step sign-in. Sign in again: we will ask for your code, or show you where to set it up.');
  });

  it('is gone once the server answers an ordinary 401: whoever is there now is not told (B-1)', async () => {
    refusal = owes;
    await act(async () => { render(<SessionProvider><Probe /><SignInForm /></SessionProvider>); });
    expect(document.body.textContent).toContain(TWO_STEP_NEEDED);
    refusal = { code: 'UNAUTHENTICATED', envelope: true };
    await check();
    expect([session.status, session.notice]).toEqual(['signedOut', null]);
    expect(document.body.textContent).not.toContain(TWO_STEP_NEEDED);
  });

  it('stays while the server still says so', async () => {
    refusal = owes;
    await mount();
    await check();
    expect(session.notice).toBe(TWO_STEP_NEEDED);
  });

  it('is gone once the server accepts a sign-in, one that still owes setup included (B-1)', async () => {
    refusal = owes;
    await act(async () => { render(<SessionProvider><Probe /><SignInForm /></SessionProvider>); });
    login = { user: anAccount(), device_id: 'd1', mfa: { setup_required: true, setup_url: null } };
    fireEvent.change(screen.getByLabelText('Email or mobile number'), { target: { value: 'juan.testpatient@example.test' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'synthetic-password' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sign in' })); });
    expect(document.body.textContent).toContain('two-step sign-in set up first');
    expect(session.notice).toBeNull();
  });

  it('says so after a reload too, on the sign-in page', async () => {
    refusal = owes;
    await act(async () => { render(<SessionProvider><SignInForm /></SessionProvider>); });
    expect(document.body.textContent).toContain(TWO_STEP_NEEDED);
  });

  it.each([
    ['an ordinary 401', { code: 'UNAUTHENTICATED', envelope: true }],
    ['the code on a page that is not the API’s answer', { code: 'MFA_REQUIRED', envelope: false }],
  ])('does not say it for %s', async (_, answer) => {
    await mount();
    refusal = answer;
    await check();
    expect(session.notice).toBe(SESSION_ENDED);
  });

  it('is gone once somebody is signed in', async () => {
    refusal = owes;
    await mount();
    refusal = null;
    await check();
    expect([session.status, session.notice]).toEqual(['signedIn', null]);
  });
});
