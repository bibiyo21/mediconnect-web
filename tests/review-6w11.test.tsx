import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeleteAccount } from '@/components/patient/DeleteAccount';
import { PaymentReturn } from '@/components/patient/PaymentReturn';
import { RegisterForm } from '@/components/patient/RegisterForm';
import { ResetPasswordForm } from '@/components/patient/ResetPasswordForm';
import { SignInForm } from '@/components/patient/SignInForm';
import { post } from '@/lib/api';
import { MOVED_ACCOUNT, SessionProvider, SESSION_ENDED, useSession } from '@/lib/session';
import { aProfile, anAccount, type Data } from './contract';

type SignedOut = Data<'/auth/logout', 'post'>;
type Unread = Data<'/notifications/unread-count'>;
type Status = Data<'/auth/account/deletion-status', 'post'>;

/** review-6w11. The real provider, API code and screens over a fake server. Synthetic data only. */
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

const button = () => screen.getByRole('button', { name: 'Sign out of this browser' });
const press = () => act_(() => fireEvent.click(button()));
const refusedReply = () => refuse(403, {}, SUSPENDED);

describe('"Sign out of this browser" never ends another person’s session (m-1)', () => {
  it('sends nothing when the browser is somebody else’s by now, and shows their page', async () => {
    routes['GET /auth/me'] = refusedReply();
    await mount(<SignInForm />);
    routes['GET /auth/me'] = me('ben');
    await press();
    expect(sent('POST /auth/logout')).toHaveLength(0);
    expect(session.status).toBe('signedIn');
    expect(session.account?.id).toBe('ben');
  });

  it('aborts the sign-out when somebody signs in, and ignores its late answer', async () => {
    let answer!: (reply: Reply) => void;
    routes['GET /auth/me'] = refusedReply();
    routes['POST /auth/logout'] = () => new Promise<Reply>((resolve) => { answer = resolve; });
    await mount(<SignInForm />);
    const signals: AbortSignal[] = [];
    const inner = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
      if (url.endsWith('/auth/logout') && init.signal) signals.push(init.signal);
      return inner(url, init);
    });
    await press();
    routes['GET /auth/me'] = () => new Promise<Reply>(() => {});
    await tell('changed');
    // At once, before anybody is named.
    expect(signals[0].aborted).toBe(true);
    routes['GET /auth/me'] = me('ben');
    await tell('changed');
    await act_(() => answer(ok<SignedOut>({})));
    expect(session.status).toBe('signedIn');
    expect(session.account?.id).toBe('ben');
  });

  it('says it could not confirm when the check gives no answer, and sends nothing', async () => {
    routes['GET /auth/me'] = refusedReply();
    await mount(<SignInForm />);
    routes['GET /auth/me'] = DOWN;
    await press();
    expect(sent('POST /auth/logout')).toHaveLength(0);
    expect(screen.getByText(/We could not confirm that you are signed out/)).toBeTruthy();
  });

  it('tells the other windows', async () => {
    const heard: unknown[] = [];
    const other = new BroadcastChannel('mediconnect-session');
    other.onmessage = (e) => heard.push(e.data);
    routes['GET /auth/me'] = refusedReply();
    await mount(<SignInForm />);
    await press();
    other.close();
    expect(heard).toContain('changed');
  });
});

describe('the refused screen (n-1, n-2, n-6)', () => {
  it('is not shown for a 403 that is not the API’s own answer', async () => {
    routes['GET /auth/me'] = { status: 403, body: '<html>blocked</html>' };
    await mount(<SignInForm />);
    expect(session.status).toBe('unavailable');
    expect(screen.queryByRole('button', { name: 'Sign out of this browser' })).toBeNull();
  });

  it('takes the keyboard, and can ask again', async () => {
    routes['GET /auth/me'] = refusedReply();
    await mount(<SignInForm />);
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Sign in' }));
    routes['GET /auth/me'] = me('ana');
    await act_(() => fireEvent.click(screen.getByRole('button', { name: 'Try again' })));
    expect(session.status).toBe('signedIn');
  });

  it('lets only the sign-out go without naming the account', async () => {
    await mount();
    calls = [];
    await act(async () => { await post('/auth/change-password', { current_password: 'a', password: 'b', password_confirmation: 'b' }, { anySession: true }).catch(() => {}); });
    expect(calls[0].account).toBe('ana');
  });

  it.each([
    ['registration', <RegisterForm key="r" />],
    ['password reset', <ResetPasswordForm key="p" />],
    ['payment return', <PaymentReturn key="v" />],
  ])('is shown on %s (m-5)', async (_name, node) => {
    routes['GET /auth/me'] = refusedReply();
    await mount(node);
    expect(button()).toBeTruthy();
  });
});

describe('rules that had no test (m-5)', () => {
  const save = () => post('/auth/change-password', { current_password: 'a', password: 'b', password_confirmation: 'b' }).catch(() => {});

  it('does not call a save that had left "not carried out"', async () => {
    routes['POST /auth/change-password'] = 'never';
    await mount();
    await act_(() => void save());
    routes['GET /auth/me'] = me('ben');
    await comeBack();
    expect(screen.queryByText(MOVED_ACCOUNT)).toBeNull();
  });

  it('forgets the receipt when a check finds somebody else', async () => {
    routes[DELETE] = 'never';
    await mount(<DeleteAccount />);
    await askToDelete();
    expect(store!.deletion.receipt).not.toBeNull();
    routes['GET /auth/me'] = me('ben');
    await comeBack();
    expect(store!.deletion.receipt).toBeNull();
  });

  it('ignores the late answer of its own deletion question after somebody signs in', async () => {
    let answer!: (reply: Reply) => void;
    routes[DELETE] = 'never';
    routes[STATUS] = () => new Promise<Reply>((resolve) => { answer = resolve; });
    await mount(<DeleteAccount />);
    await askToDelete();
    routes['GET /auth/me'] = refuse(401);
    await comeBack();
    await act_(() => session.announce());
    await act_(() => answer(ok<Status>({ received: true, deletion_scheduled_for: '2027-01-22T00:00:00Z' })));
    expect(notice()).not.toContain('Jan 22, 2027');
  });

  it('forgets another window’s warning at the next sign-in', async () => {
    await mount();
    await tell('deleting');
    await act_(() => session.announce());
    routes['GET /auth/me'] = refuse(401);
    await tell('changed');
    expect(notice()).toBe(SESSION_ENDED);
  });

  it('keeps the warning after a sign-out while a deletion is open', async () => {
    routes[DELETE] = 'never';
    await mount(<DeleteAccount />);
    await askToDelete();
    await act(async () => { await session.signOut(); });
    expect(notice()).toContain('We could not confirm that your deletion request was received.');
  });

  it('keeps the receipt when the repeated request is answered 401', async () => {
    routes[DELETE] = 'network';
    routes[STATUS] = 'network';
    await mount(<DeleteAccount />);
    await askToDelete();
    const receipt = store!.deletion.receipt;
    routes[DELETE] = refuse(401);
    await act_(() => fireEvent.click(screen.getByRole('button', { name: 'Delete my account' })));
    expect(receipt).not.toBeNull();
    expect(store!.deletion.receipt).toBe(receipt);
  });

  it('forgets the receipt once the date is shown', async () => {
    routes[DELETE] = 'never';
    routes[STATUS] = ok<Status>({ received: true, deletion_scheduled_for: '2027-01-22T00:00:00Z' });
    await mount(<DeleteAccount />);
    await askToDelete();
    routes['GET /auth/me'] = refuse(401);
    await comeBack();
    expect(notice()).toContain('Jan 22, 2027');
    expect(store!.deletion.receipt).toBeNull();
  });
});
