import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountShell } from '@/components/patient/AccountShell';
import { ChangePassword } from '@/components/patient/ChangePassword';
import { DeleteAccount } from '@/components/patient/DeleteAccount';
import { SignInForm } from '@/components/patient/SignInForm';
import { get, post } from '@/lib/api';
import { MOVED_ACCOUNT, REQUEST_TIMEOUT_MS, SessionProvider, SESSION_ENDED, useSession } from '@/lib/session';
import { aProfile, anAccount, type Data } from './contract';

type SignedOut = Data<'/auth/logout', 'post'>;
type Unread = Data<'/notifications/unread-count'>;
type Status = Data<'/auth/account/deletion-status', 'post'>;

/** review-6w10. The real provider, API code and screens over a fake server. Synthetic data only. */
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }), usePathname: () => '/account/delete' }));

type Reply = { status: number; body: unknown } | 'network' | 'never';
const ok = <T = never,>(data: NoInfer<T>): Reply => ({ status: 200, body: { success: true, data, meta: {} } });
const refuse = (status: number, errors: Record<string, string[]> = {}, message = 'Refused.'): Reply => ({ status, body: { success: false, message, errors } });
const SUSPENDED = 'This account is not active. Please contact support.';
const DOWN = refuse(500);
const me = (id: string) => ok<Data<'/auth/me'>>(anAccount({ id }));
const DELETE = 'POST /auth/account/deletion-request';
const STATUS = 'POST /auth/account/deletion-status';

let routes: Record<string, Reply | (() => Promise<Reply>)>;
let calls: { route: string; account: string | null }[];
let session: ReturnType<typeof useSession>;
/** What the CSRF request does. */
let csrf: () => Promise<void>;
let store: typeof import('@/lib/deletion') | null = null;

beforeEach(async () => {
  calls = [];
  csrf = async () => {};
  routes = { 'GET /auth/me': me('ana'), 'POST /auth/logout': ok<SignedOut>({}), 'PATCH /patients/me': ok<Data<'/patients/me', 'patch'>>(aProfile()), 'GET /notifications/unread-count': ok<Unread>({ unread_count: 0 }) };
  // Not there before the fix.
  store = await import('@/lib/deletion').catch(() => null);
  store?.forgetDeletion();
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname.replace('/api/v1', '');
    if (path === '/sanctum/csrf-cookie') {
      await csrf();
      return new Response(null, { status: 204 });
    }
    const route = `${init.method ?? 'GET'} ${path}`;
    calls.push({ route, account: (init.headers as Record<string, string> | undefined)?.['X-Account-Id'] ?? null });
    const found = routes[route] ?? refuse(404);
    const reply = typeof found === 'function' ? await found() : found;
    if (reply === 'network') throw new TypeError('offline');
    if (reply === 'never') return new Promise<Response>((_, reject) => init.signal?.addEventListener('abort', () => reject(init.signal?.reason)));
    return Response.json(reply.body, { status: reply.status });
  });
});
afterEach(() => vi.unstubAllGlobals());

function Probe({ children }: { children?: React.ReactNode }) {
  // eslint-disable-next-line react-hooks/globals -- the test drives the context from outside
  session = useSession();
  return <><p data-testid="notice">{session.notice}</p>{children}</>;
}

const tick = () => new Promise((r) => setTimeout(r, 30));
const act_ = async (run: () => unknown) => act(async () => { run(); await tick(); });
const mount = async (node?: React.ReactNode) => act(async () => { render(<SessionProvider><Probe>{node}</Probe></SessionProvider>); await tick(); });
const tell = async (news: string) => {
  const other = new BroadcastChannel('mediconnect-session');
  await act(async () => { other.postMessage(news); await tick(); });
  other.close();
};
const comeBack = () => act_(() => window.dispatchEvent(new Event('focus')));
const sent = (route: string) => calls.filter((c) => c.route === route);
const notice = () => screen.getByTestId('notice').textContent ?? '';
const askToDelete = async () => {
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'synthetic-pass-1' } });
  await act_(() => fireEvent.click(screen.getByRole('button', { name: 'Delete my account' })));
};
const NO_SIGN_IN_AGAIN = /please sign in again/i;

describe('a received deletion never ends in "please sign in again" (m-1)', () => {
  const endWhileOpen = async (status: Reply) => {
    routes[DELETE] = 'never';
    routes[STATUS] = status;
    await mount(<DeleteAccount />);
    await askToDelete();
    routes['GET /auth/me'] = refuse(401);
    await comeBack();
  };

  it('asks once about the open request and says the date', async () => {
    await endWhileOpen(ok<Status>({ received: true, deletion_scheduled_for: '2027-01-22T00:00:00Z' }));
    await comeBack();
    expect(sent(STATUS)).toHaveLength(1);
    expect(notice()).toContain('Jan 22, 2027');
    expect(notice()).not.toMatch(NO_SIGN_IN_AGAIN);
  });

  it('without a yes says it could not confirm, on every later check too', async () => {
    await endWhileOpen(ok<Status>({ received: false, deletion_scheduled_for: null }));
    await act_(() => document.dispatchEvent(new Event('visibilitychange')));
    expect(sent(STATUS)).toHaveLength(1);
    expect(notice()).toContain('We could not confirm that your deletion request was received.');
    expect(notice()).not.toMatch(NO_SIGN_IN_AGAIN);
  });

  it('keeps the warning when the answers and the check were lost and the end is found later', async () => {
    routes[DELETE] = 'network';
    routes[STATUS] = 'network';
    await mount(<DeleteAccount />);
    routes['GET /auth/me'] = DOWN;
    await askToDelete();
    routes['GET /auth/me'] = refuse(401);
    await act_(() => document.dispatchEvent(new Event('visibilitychange')));
    expect(notice()).toContain('We could not confirm that your deletion request was received.');
    expect(notice()).not.toMatch(NO_SIGN_IN_AGAIN);
  });

  it('says the usual words once the server has refused the request, or after somebody signs in', async () => {
    routes[DELETE] = refuse(422, { current_password: ['The password is incorrect.'] });
    await mount(<DeleteAccount />);
    await askToDelete();
    routes['GET /auth/me'] = refuse(401);
    await comeBack();
    expect(notice()).toBe(SESSION_ENDED);
    expect(sent(STATUS)).toHaveLength(0);
    store!.openDeletion('00000000-0000-4000-8000-000000000001');
    await act_(() => session.announce());
    expect(store!.deletion.receipt).toBeNull();
  });

  it('holds nothing when the request never left', async () => {
    await mount(<DeleteAccount />);
    csrf = () => Promise.reject(new TypeError('offline'));
    await askToDelete();
    expect(store?.deletion.receipt ?? null).toBeNull();
    expect(sent(STATUS)).toHaveLength(0);
    expect(screen.getByRole('alert').textContent).not.toContain('deletion request was received');
  });

  it('warns another window of this browser, and takes the warning back after a refusal', async () => {
    await mount();
    await tell('deleting');
    routes['GET /auth/me'] = refuse(401);
    await tell('changed');
    expect(notice()).toContain('An account deletion was asked for in this browser.');
    expect(notice()).not.toMatch(NO_SIGN_IN_AGAIN);
  });

  it('forgets the other window’s warning when told it was refused', async () => {
    await mount();
    await tell('deleting');
    await tell('kept');
    routes['GET /auth/me'] = refuse(401);
    await tell('changed');
    expect(notice()).toBe(SESSION_ENDED);
  });

  it('tells the other windows, without naming anyone', async () => {
    const heard: unknown[] = [];
    const other = new BroadcastChannel('mediconnect-session');
    other.onmessage = (e) => heard.push(e.data);
    routes[DELETE] = refuse(422);
    await mount(<DeleteAccount />);
    await askToDelete();
    other.close();
    expect(heard).toEqual(['deleting', 'kept']);
  });
});

describe('a save dropped by the session check says so (m-3)', () => {
  const dropped = () => screen.queryByText(MOVED_ACCOUNT) !== null;
  const save = () => post('/auth/change-password', { current_password: 'a', password: 'b', password_confirmation: 'b' }).catch(() => {});

  it('when the save waited for a focus check that finds somebody else, and only then', async () => {
    let answer!: (reply: Reply) => void;
    await mount();
    routes['GET /auth/me'] = () => new Promise<Reply>((resolve) => { answer = resolve; });
    await comeBack();
    await act_(() => void save());
    await act_(() => answer(me('ben')));
    expect(sent('POST /auth/change-password')).toHaveLength(0);
    expect(dropped()).toBe(true);
    // Somebody else again, with no action of theirs: nothing to say.
    routes['GET /auth/me'] = me('cora');
    await comeBack();
    expect(dropped()).toBe(false);
  });

  it('when the check answers while the save is still asking for its cookie', async () => {
    let answer!: (reply: Reply) => void;
    let cookie!: () => void;
    await mount();
    routes['GET /auth/me'] = () => new Promise<Reply>((resolve) => { answer = resolve; });
    csrf = () => new Promise<void>((resolve) => { cookie = resolve; });
    await comeBack();
    await act_(() => void save());
    await act_(() => answer(me('ben')));
    await act_(() => cookie());
    expect(sent('POST /auth/change-password')).toHaveLength(0);
    expect(dropped()).toBe(true);
  });

  it('not for a read, and not for the same person', async () => {
    let answer!: (reply: Reply) => void;
    await mount();
    routes['GET /auth/me'] = () => new Promise<Reply>((resolve) => { answer = resolve; });
    await comeBack();
    await act_(() => void save());
    await act_(() => answer(me('ana')));
    routes['GET /auth/me'] = () => new Promise<Reply>((resolve) => { answer = resolve; });
    await comeBack();
    await act_(() => void get('/patients/me').catch(() => {}));
    await act_(() => answer(me('ben')));
    expect(dropped()).toBe(false);
  });

  it('takes the notice away when that session ends by itself (n-1)', async () => {
    routes['PATCH /patients/me'] = { status: 409, body: { success: false, code: 'ACCOUNT_CHANGED', message: 'Changed.' } };
    await mount();
    routes['GET /auth/me'] = me('ben');
    await act_(() => void save());
    routes['POST /auth/change-password'] = { status: 409, body: { success: false, code: 'ACCOUNT_CHANGED', message: 'Changed.' } };
    routes['GET /auth/me'] = me('cora');
    await act_(() => void save());
    expect(dropped()).toBe(true);
    routes['GET /auth/me'] = refuse(401);
    await comeBack();
    expect(dropped()).toBe(false);
  });
});

describe('a refused account (m-4)', () => {
  const button = () => screen.getByRole('button', { name: 'Sign out of this browser' });
  const leaves = async () => {
    expect(screen.getByRole('alert').textContent).toContain(SUSPENDED);
    calls = [];
    await act_(() => fireEvent.click(button()));
    expect(calls.map((c) => [c.route, c.account])).toEqual([['GET /auth/me', null], ['POST /auth/logout', null]]);
  };

  it('is told why on the sign-in page, and can sign this browser out', async () => {
    routes['GET /auth/me'] = refuse(403, {}, SUSPENDED);
    await mount(<SignInForm />);
    await leaves();
    expect(screen.getByLabelText('Password')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('You are signed out of this browser.');
  });

  it('after a check behind the cover: the page is gone, nothing is written, the sign-out is sent', async () => {
    await mount(<AccountShell><ChangePassword /></AccountShell>);
    routes['GET /auth/me'] = refuse(403, {}, SUSPENDED);
    await tell('changed');
    expect(screen.queryByLabelText('Current password')).toBeNull();
    calls = [];
    await act(async () => { await post('/auth/change-password', { current_password: 'a', password: 'b', password_confirmation: 'b' }).catch(() => {}); });
    expect(calls).toEqual([]);
    await leaves();
  });

  it('says when the sign-out could not be confirmed', async () => {
    routes['GET /auth/me'] = refuse(403, {}, SUSPENDED);
    routes['POST /auth/logout'] = 'network';
    await mount(<SignInForm />);
    await act_(() => fireEvent.click(button()));
    expect(screen.getByText(/We could not confirm that you are signed out/)).toBeTruthy();
  });
});

describe('rules that had no test (m-5, n-2)', () => {
  const change = async () => {
    fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'synthetic-pass-1' } });
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'synthetic-pass-2' } });
    fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'synthetic-pass-2' } });
    await act_(() => fireEvent.click(screen.getByRole('button', { name: 'Change password' })));
  };

  it('says nothing was sent when the CSRF request fails, and keeps the form (n-2)', async () => {
    await mount(<ChangePassword />);
    csrf = () => Promise.reject(new TypeError('offline'));
    await change();
    expect(screen.getByRole('alert').textContent).toContain('nothing was sent');
    expect((screen.getByLabelText('Current password') as HTMLInputElement).value).toBe('synthetic-pass-1');
    expect(sent('POST /auth/change-password')).toHaveLength(0);
  });

  it('asks who is signed in after a 401, and gives the request a time limit', async () => {
    routes['POST /auth/change-password'] = refuse(401);
    await mount(<ChangePassword />);
    const limit = vi.spyOn(AbortSignal, 'timeout');
    calls = [];
    await change();
    expect(sent('GET /auth/me')).toHaveLength(1);
    expect(limit).toHaveBeenCalledWith(REQUEST_TIMEOUT_MS);
    limit.mockRestore();
  });

  it('requires the current password, and shows nothing of an answer for an earlier person', async () => {
    let answer!: (reply: Reply) => void;
    routes['POST /auth/change-password'] = () => new Promise<Reply>((resolve) => { answer = resolve; });
    await mount(<ChangePassword />);
    await act_(() => fireEvent.click(screen.getByRole('button', { name: 'Change password' })));
    expect(screen.getByText('Enter your current password.')).toBeTruthy();
    await change();
    routes['GET /auth/me'] = me('ben');
    await comeBack();
    await act_(() => answer(refuse(422, { current_password: ['The password is incorrect.'] })));
    expect(screen.queryByText('The password is incorrect.')).toBeNull();
  });

  it('does not read a late deletion lookup for the next person', async () => {
    let answer!: (reply: Reply) => void;
    routes[DELETE] = 'network';
    routes[STATUS] = () => new Promise<Reply>((resolve) => { answer = resolve; });
    await mount(<DeleteAccount />);
    await askToDelete();
    routes['GET /auth/me'] = me('ben');
    await comeBack();
    await act_(() => answer(ok<Status>({ received: true, deletion_scheduled_for: '2027-01-22T00:00:00Z' })));
    expect(session.status).toBe('signedIn');
    expect(notice()).toBe('');
  });

  it('clears the notice at sign-out', async () => {
    routes['POST /auth/logout'] = ok<SignedOut>({});
    await mount();
    routes['GET /auth/me'] = me('ben');
    routes['PATCH /patients/me'] = { status: 409, body: { success: false, code: 'ACCOUNT_CHANGED', message: 'Changed.' } };
    await act_(() => void post('/auth/change-password', { current_password: 'a', password: 'b', password_confirmation: 'b' }).catch(() => {}));
    routes['POST /auth/change-password'] = { status: 409, body: { success: false, code: 'ACCOUNT_CHANGED', message: 'Changed.' } };
    routes['GET /auth/me'] = me('cora');
    await act_(() => void post('/auth/change-password', { current_password: 'a', password: 'b', password_confirmation: 'b' }).catch(() => {}));
    await act(async () => { await session.signOut(); });
    expect(screen.queryByText(MOVED_ACCOUNT)).toBeNull();
  });

  it('takes the unread number away when it can no longer be read', async () => {
    routes['GET /notifications/unread-count'] = ok<Unread>({ unread_count: 4 });
    await mount(<AccountShell><p>page</p></AccountShell>);
    expect(screen.getByRole('link', { name: 'Notifications (4 unread)' })).toBeTruthy();
    routes['GET /notifications/unread-count'] = DOWN;
    await act_(() => document.dispatchEvent(new Event('visibilitychange')));
    expect(screen.getByRole('link', { name: 'Notifications' })).toBeTruthy();
  });
});
