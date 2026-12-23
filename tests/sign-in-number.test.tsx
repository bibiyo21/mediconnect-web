import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeleteAccount } from '@/components/patient/DeleteAccount';
import { ProfileForm } from '@/components/patient/ProfileForm';
import { SessionProvider, useSession } from '@/lib/session';

/** One person's form never reaches the next person's account (review-6w7 M-1, m-1, m-2). */
type Reply = [number, unknown] | 'network' | Promise<[number, unknown]>;
let routes: Record<string, Reply>;
let calls: string[];
let session: ReturnType<typeof useSession>;
let other: BroadcastChannel;

const ok = (data: unknown): [number, unknown] => [200, { success: true, data }];
const me = (id: string) => ok({ id });
const DOWN: [number, unknown] = [503, { success: false, message: 'down' }];
const profile = { id: 'p1', first_name: 'Ana', middle_name: null, last_name: 'Testpatient', date_of_birth: '1990-05-17', sex: null, preferred_language: 'en', emergency_contact: null, address: null };
const hold = () => { let answer!: (r: [number, unknown]) => void; const reply = new Promise<[number, unknown]>((r) => { answer = r; }); return { reply, answer }; };
const sent = (route: string) => calls.filter((c) => c === route).length;

beforeEach(() => {
  calls = [];
  routes = { 'GET /auth/me': me('ana'), 'GET /patients/me': ok(profile), 'GET /sanctum/csrf-cookie': [204, null], 'PATCH /patients/me': ok(profile), 'POST /auth/logout': ok(null) };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const route = `${init.method ?? 'GET'} ${new URL(url).pathname.replace('/api/v1', '')}`;
    calls.push(route);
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
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull());
    expect(screen.queryByLabelText('First name')).toBeNull();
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
    await act(async () => { answer.answer(ok({ deletion_scheduled_for: '2027-01-22T00:00:00Z' })); });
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
    expect(await screen.findByText(/Your deletion request was probably received\. Check your email or messages\. Signing in cancels it\./)).toBeTruthy();
  });
});
