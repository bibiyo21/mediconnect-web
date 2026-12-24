import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountShell } from '@/components/patient/AccountShell';
import { ClinicInvitations } from '@/components/patient/ClinicInvitations';
import { DeleteAccount } from '@/components/patient/DeleteAccount';
import { PaymentReturn } from '@/components/patient/PaymentReturn';
import { SignInForm } from '@/components/patient/SignInForm';
import { deletion } from '@/lib/deletion';
import { SessionProvider } from '@/lib/session';

/**
 * Two-step sign-in asked of a session that is already signed in (backend cca2434, review book2 B-3): every
 * route but setup and logout answers 401 MFA_REQUIRED. The real session and transport run; only fetch is faked.
 */
const replace = vi.fn();
const router = { replace, push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/account/clinic-invitations', useSearchParams: () => new URLSearchParams() }));

const account = { id: 'u1', email: 'juan.testpatient@example.test', roles: ['PATIENT'], profile: { first_name: 'Juan', last_name: 'Testpatient' } };
const invitation = { id: 'i1', clinic: { id: 'c1', name: 'Santos Clinic' }, location: null, member_role: 'CLINIC_MANAGER', status: 'PENDING', invited_at: '2026-12-20T02:00:00Z', expires_at: '2027-01-03T02:00:00Z' };

/** `owes`: the server's answer to everything but logout. `reads`: only the page's own reads do. */
let server: { signedIn: boolean; owes: boolean; readsOwe: boolean; grantOnAccept: boolean; logout: 'ok' | 'lost'; code: string; envelope: boolean };
let asked: string[];

const answer = (status: number, body: object) => new Response(JSON.stringify(body), { status });
const ok = (data: unknown, meta: object = {}) => answer(200, { success: true, data, meta });
const no = (status: number, code: string) => answer(status, { ...(server.envelope ? { success: false } : {}), message: 'Set up multi-factor authentication to continue.', code });

beforeEach(() => {
  server = { signedIn: true, owes: false, readsOwe: false, grantOnAccept: false, logout: 'ok', code: 'MFA_REQUIRED', envelope: true };
  asked = [];
  replace.mockReset();
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname.replace('/api/v1', '');
    asked.push(`${init?.method ?? 'GET'} ${path}`);
    if (path === '/sanctum/csrf-cookie') return new Response(null, { status: 204 });
    if (path === '/auth/logout') {
      if (server.logout === 'lost') throw new TypeError('offline');
      server.signedIn = false;
      return ok(null);
    }
    if (!server.signedIn) return no(401, 'UNAUTHENTICATED');
    if (server.owes || (server.readsOwe && path !== '/auth/me')) return no(401, server.code);
    if (path === '/auth/me') return ok(account);
    if (path === '/notifications/unread-count') return ok({ unread_count: 0 });
    if (path === '/me/clinic-invitations') return ok([invitation], { last_page: 1 });
    if (path.endsWith('/accept')) {
      if (server.grantOnAccept) server.owes = true;
      return ok({ ...invitation, status: 'ACCEPTED' });
    }
    return no(404, 'NOT_FOUND');
  });
});
afterEach(() => vi.unstubAllGlobals());

const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setTimeout(r, 0)); });
const mount = async (ui: React.ReactNode) => {
  const view = render(<SessionProvider>{ui}</SessionProvider>);
  await settle();
  return view;
};
const invitations = <AccountShell><ClinicInvitations /></AccountShell>;
const notice = () => screen.queryByRole('heading', { level: 1, name: 'Two-step sign-in' });
const text = () => document.body.textContent ?? '';

const expectNotice = () => {
  expect(notice()).toBeTruthy();
  expect(text()).toContain('This account needs two-step sign-in, which cannot be set up on this website. If it is not set up yet, set it up in the clinic console; ask your administrator.');
  expect(text()).toContain('When it is set up, sign out here and sign in again.');
  expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  expect(replace).not.toHaveBeenCalled();
};

/** Coming back to the tab or the window asks nothing. */
const expectQuiet = async () => {
  const before = asked.length;
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('online'));
  });
  await settle();
  expect(asked.slice(before)).toEqual([]);
};

describe('a signed-in session that now needs two-step sign-in', () => {
  it('right after accepting a manager invitation: says it was accepted, then what to do', async () => {
    server.grantOnAccept = true;
    await mount(invitations);
    fireEvent.click(screen.getByRole('button', { name: /^Accept invitation/ }));
    await settle();
    expectNotice();
    expect(text()).toContain('You accepted. You are now a clinic manager at Santos Clinic.');
    expect(text()).not.toContain('Santos Clinic 1');
    expect(screen.queryByRole('navigation', { name: 'My account' })).toBeNull();
    expect(document.activeElement).toBe(notice());
    await expectQuiet();
  });

  it('after a reload: the account pages say it instead of sending the person to sign in', async () => {
    server.owes = true;
    await mount(invitations);
    expectNotice();
    expect(text()).not.toContain('You accepted');
    expect(asked).toEqual(['GET /auth/me']);
    await expectQuiet();
  });

  it('on an open page: a refused read is enough, and nothing is asked after it', async () => {
    server.readsOwe = true;
    await mount(invitations);
    expectNotice();
    expect(asked.filter((a) => a === 'GET /auth/me')).toHaveLength(1);
    await expectQuiet();
  });

  it('says it on the payment return page and the sign-in page too', async () => {
    server.owes = true;
    const view = await mount(<PaymentReturn />);
    expectNotice();
    view.unmount();
    await mount(<SignInForm />);
    expectNotice();
  });

  it('a refused deletion request leaves no warning that it may have arrived', async () => {
    await mount(<AccountShell><DeleteAccount /></AccountShell>);
    server.owes = true;
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'synthetic-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Delete my account' }));
    await settle();
    expectNotice();
    expect(asked).toContain('POST /auth/account/deletion-request');
    expect(deletion.receipt).toBeNull();
  });

  it.each([
    ['an ordinary 401', () => { server.code = 'UNAUTHENTICATED'; }],
    ['the code on a page that is not the API’s answer', () => { server.envelope = false; }],
  ])('does not say it for %s', async (_, arrange) => {
    arrange();
    server.owes = true;
    await mount(invitations);
    expect(notice()).toBeNull();
  });

  it('signs out, and only then is the notice gone', async () => {
    server.owes = true;
    server.logout = 'lost';
    await mount(invitations);
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await settle();
    expectNotice();
    expect(text()).toContain('We could not confirm that you are signed out.');
    server.logout = 'ok';
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await settle();
    expect(notice()).toBeNull();
    expect(asked.filter((a) => a === 'POST /auth/logout')).toHaveLength(2);
    expect(replace).toHaveBeenCalledWith('/sign-in');
  });

  it('is cleared when another window signs in', async () => {
    server.owes = true;
    await mount(invitations);
    expectNotice();
    server.owes = false;
    const other = new BroadcastChannel('mediconnect-session');
    await act(async () => { other.postMessage('changed'); await new Promise((r) => setTimeout(r, 50)); });
    await settle();
    other.close();
    expect(notice()).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'Clinic invitations' })).toBeTruthy();
    expect(text()).not.toContain('You accepted');
  });
});
