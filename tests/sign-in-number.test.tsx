import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeleteAccount } from '@/components/patient/DeleteAccount';
import { ProfileForm } from '@/components/patient/ProfileForm';
import { SignInForm } from '@/components/patient/SignInForm';
import { SessionProvider, useSession } from '@/lib/session';

/** One person's form never reaches the next person's account (review-6w7 M-1, m-1, m-2). */
type Reply = [number, unknown] | 'network' | Promise<[number, unknown]>;
let routes: Record<string, Reply>;
let calls: string[];
let headers: Record<string, string | null>;
const named = (route: string) => headers[route] ?? null;
let session: ReturnType<typeof useSession>;
let other: BroadcastChannel;

import { aProfile, anAccount, type Cookie, type Data } from './contract';

const ok = <T = never,>(data: NoInfer<T>): [number, unknown] => [200, { success: true, data }];
const me = (id: string) => ok<Data<'/auth/me'>>(anAccount({ id }));
const DOWN: [number, unknown] = [503, { success: false, message: 'down' }];
const profile = aProfile({ first_name: 'Ana', date_of_birth: '1990-05-17' });
const hold = () => { let answer!: (r: [number, unknown]) => void; const reply = new Promise<[number, unknown]>((r) => { answer = r; }); return { reply, answer }; };
const sent = (route: string) => calls.filter((c) => c === route).length;

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));

beforeEach(() => {
  calls = [];
  headers = {};
  routes = { 'GET /auth/me': me('ana'), 'GET /patients/me': ok<Data<'/patients/me'>>(profile), 'GET /sanctum/csrf-cookie': [204, null], 'PATCH /patients/me': ok<Data<'/patients/me'>>(profile), 'POST /auth/logout': ok<Data<'/auth/logout', 'post'>>({}) };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const route = `${init.method ?? 'GET'} ${new URL(url).pathname.replace('/api/v1', '')}`;
    calls.push(route);
    headers[route] = new Headers(init.headers).get('X-Account-Id');
    const found = routes[route] ?? [404, { message: 'Not found.' }];
    const reply = await found;
    if (reply === 'network') throw new TypeError('offline');
    return reply[0] === 204 ? new Response(null, { status: 204 }) : Response.json(reply[1], { status: reply[0] });
  });
  other = new BroadcastChannel('mediconnect-session');
});
afterEach(() => {
  cleanup();
  other.close();
  vi.unstubAllGlobals();
});

function Page({ children }: { children: React.ReactNode }) {
  // eslint-disable-next-line react-hooks/globals -- the test drives the context from outside
  session = useSession();
  // What AccountShell does: the page only while signed in, rebuilt per account.
  return session.status === 'signedIn' ? <div key={session.account?.id}>{children}</div> : <p>{session.status} {session.notice}</p>;
}
const mount = async (node: React.ReactNode) => {
  await act(async () => { render(<SessionProvider><Page>{node}</Page></SessionProvider>); });
  await waitFor(() => expect(session.status).toBe('signedIn'));
};
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const told = async () => {
  await act(async () => { other.postMessage('changed'); });
  await waitFor(() => expect(sent('GET /auth/me')).toBe(2));
};

describe('another window changed who is signed in', () => {
  it.each(['fails', 'is slow'])('covers the form while the check %s', async (how) => {
    await mount(<ProfileForm />);
    await screen.findByLabelText('First name');
    routes['GET /auth/me'] = how === 'fails' ? DOWN : hold().reply;
    await told();
    // Still there, so nothing typed is lost, but hidden and unusable.
    expect(screen.getByLabelText('First name').closest('[hidden][inert]')).toBeTruthy();
    expect(sent('PATCH /patients/me')).toBe(0);
  });

  it('stops a save that was already waiting for its CSRF cookie', async () => {
    await mount(<ProfileForm />);
    fireEvent.change(await screen.findByLabelText('First name'), { target: { value: 'Anna' } });
    const csrf = hold();
    routes['GET /sanctum/csrf-cookie'] = csrf.reply;
    await press('Save changes');
    routes['GET /auth/me'] = me('ben');
    await told();
    await act(async () => { csrf.answer([204, null]); });
    expect(sent('PATCH /patients/me')).toBe(0);
  });

  it('a focus check that fails still keeps the page', async () => {
    await mount(<ProfileForm />);
    await screen.findByLabelText('First name');
    routes['GET /auth/me'] = DOWN;
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(screen.getByLabelText('First name')).toBeTruthy();
    await press('Save changes');
    await screen.findByText(/could not confirm who is signed in, so nothing was sent/);
    expect(sent('PATCH /patients/me')).toBe(0);
  });

  it('stops a waiting save when a focus check finds the next person', async () => {
    await mount(<ProfileForm />);
    fireEvent.change(await screen.findByLabelText('First name'), { target: { value: 'Anna' } });
    const csrf = hold();
    routes['GET /sanctum/csrf-cookie'] = csrf.reply;
    await press('Save changes');
    routes['GET /auth/me'] = me('ben');
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await act(async () => { csrf.answer([204, null]); });
    expect(sent('PATCH /patients/me')).toBe(0);
  });
});

const focus = () => act(async () => { window.dispatchEvent(new Event('focus')); });
const type = (value: string) => fireEvent.change(screen.getByLabelText('First name'), { target: { value } });
const typed = () => (screen.getByLabelText('First name') as HTMLInputElement).value;
const covered = () => screen.getByLabelText('First name').closest('[hidden]') !== null;
const open = async () => {
  await mount(<ProfileForm />);
  await screen.findByLabelText('First name');
  type('Anna');
};

describe('the account named on every request (review-6w8 M-1)', () => {
  it('names the confirmed account on reads, writes and sign-out, never on the check or the CSRF cookie', async () => {
    await open();
    await press('Save changes');
    await act(async () => { await session.signOut(); });
    expect(named('GET /patients/me')).toBe('ana');
    expect(named('PATCH /patients/me')).toBe('ana');
    expect(named('POST /auth/logout')).toBe('ana');
    expect(named('GET /auth/me')).toBeNull();
    expect(named('GET /sanctum/csrf-cookie')).toBeNull();
  });

  it('treats 409 ACCOUNT_CHANGED as "changed": covers, checks and drops the form', async () => {
    await open();
    routes['PATCH /patients/me'] = [409, { success: false, code: 'ACCOUNT_CHANGED', message: 'Another account.' }];
    const check = hold();
    routes['GET /auth/me'] = check.reply;
    await press('Save changes');
    expect(covered()).toBe(true);
    expect(screen.queryByText(/were saved|Another account/)).toBeNull();
    await act(async () => { check.answer(me('ben')); });
    await waitFor(() => expect(typed()).toBe('Ana'));
    expect(session.account?.id).toBe('ben');
    expect(covered()).toBe(false);
  });

  it('holds a save while a focus check runs, then sends it for the same person', async () => {
    await open();
    const check = hold();
    routes['GET /auth/me'] = check.reply;
    await focus();
    await press('Save changes');
    expect(sent('PATCH /patients/me')).toBe(0);
    await act(async () => { check.answer(me('ana')); });
    await waitFor(() => expect(sent('PATCH /patients/me')).toBe(1));
  });

  it('gives the same person the half-filled form back', async () => {
    await open();
    const check = hold();
    routes['GET /auth/me'] = check.reply;
    await told();
    expect(covered()).toBe(true);
    await act(async () => { check.answer(me('ana')); });
    await waitFor(() => expect(covered()).toBe(false));
    expect(typed()).toBe('Anna');
  });

  it('keeps listening while covered, and does not echo what it was told', async () => {
    await open();
    routes['GET /auth/me'] = DOWN;
    const heard = vi.fn();
    other.addEventListener('message', heard);
    await told();
    routes['GET /auth/me'] = me('ben');
    await act(async () => { other.postMessage('changed'); });
    await waitFor(() => expect(session.account?.id).toBe('ben'));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(heard).not.toHaveBeenCalled();
  });

  it('listens while the first check is still running (n-1)', async () => {
    const first = hold();
    routes['GET /auth/me'] = first.reply;
    await act(async () => { render(<SessionProvider><Page>page</Page></SessionProvider>); });
    routes['GET /auth/me'] = me('ben');
    await told();
    await act(async () => { first.answer(me('ana')); });
    expect(session.account?.id).toBe('ben');
  });

  it('tells other windows as soon as a sign-in is accepted, even when the check then fails (fix 3)', async () => {
    routes['GET /auth/me'] = [401, { message: 'Unauthenticated.' }];
    routes['POST /auth/login'] = ok<Cookie<Data<'/auth/login', 'post'>>>({ user: anAccount(), device_id: 'd1', mfa: { setup_required: false, setup_url: null } });
    const heard = vi.fn();
    other.addEventListener('message', heard);
    await act(async () => { render(<SessionProvider><SignInForm /></SessionProvider>); });
    routes['GET /auth/me'] = DOWN;
    fireEvent.change(screen.getByLabelText('Email or mobile number'), { target: { value: 'ben@example.test' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'synthetic-pass-1' } });
    await press('Sign in');
    await waitFor(() => expect(heard).toHaveBeenCalled());
  });

  it('does not count an answer that stops half way as signed in (m-5)', async () => {
    await open();
    routes['GET /auth/me'] = [200, {}];
    await focus();
    expect(session.status).toBe('signedIn');
    expect(session.account?.id).toBe('ana');
    expect(typed()).toBe('Anna');
  });
});

const askToDelete = async () => {
  await mount(<DeleteAccount />);
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'synthetic-pass-1' } });
  await press('Delete my account');
};

describe('asking to delete the account', () => {
  it('ignores an answer that arrives for the person before (m-1)', async () => {
    const answer = hold();
    routes['POST /auth/account/deletion-request'] = answer.reply;
    await askToDelete();
    await act(async () => { await session.signOut(); });
    routes['GET /auth/me'] = me('ben');
    await act(async () => { await session.refresh(); });
    await act(async () => { answer.answer(ok<Data<'/auth/account/deletion-request', 'post'>>({ deletion_scheduled_for: '2027-01-22T00:00:00Z' })); });
    expect(session.status).toBe('signedIn');
    expect(session.account?.id).toBe('ben');
    expect(session.notice).toBeNull();
  });

  it('after a lost answer, says why the person is signed out and that signing in cancels (m-2)', async () => {
    routes['POST /auth/account/deletion-request'] = 'network';
    await mount(<DeleteAccount />);
    routes['GET /auth/me'] = [401, { message: 'Unauthenticated.' }];
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'synthetic-pass-1' } });
    await press('Delete my account');
    expect(await screen.findByText(/We could not confirm that your deletion request was received\. Check your email or messages\. If it was received, signing in cancels it\./)).toBeTruthy();
  });
});
