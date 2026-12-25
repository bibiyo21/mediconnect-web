import { act, render } from '@testing-library/react';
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
let session: ReturnType<typeof useSession>;

beforeEach(() => {
  refusal = null;
  replace.mockReset();
  vi.stubGlobal('fetch', async () => (refusal
    ? new Response(JSON.stringify({ ...(refusal.envelope ? { success: false } : {}), message: 'No.', code: refusal.code }), { status: 401 })
    : new Response(JSON.stringify({ data: { id: 'u1', unread_count: 0 } }), { status: 200 })));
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
