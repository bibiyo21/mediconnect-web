import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountShell } from '@/components/patient/AccountShell';
import { ProfileSummary } from '@/components/patient/ProfileSummary';
import { RegisterForm } from '@/components/patient/RegisterForm';
import { SignInForm } from '@/components/patient/SignInForm';
import { SessionProvider, SESSION_ENDED } from '@/lib/session';
import { birthDateError, contactBody, contactError, detailsErrors, passwordError } from '@/lib/validation';
import { anAccount, type Cookie, type Data } from './contract';

type Me = Data<'/auth/me'>;
type SignedIn = Cookie<Data<'/auth/login', 'post'>>;
type SignedOut = Data<'/auth/logout', 'post'>;
type Unread = Data<'/notifications/unread-count'>;
const challenge: SignedIn = { mfa_required: true, mfa_challenge_id: 'c1', mfa_challenge_expires_at: '2026-12-08T00:05:00Z' };
/** A sign-in that needs no code: the account, the device and whether two-step sign-in still has to be set up. */
const signedInAs = (mfa: { setup_required: boolean; setup_url?: string | null }): SignedIn => ({ user: anAccount(), device_id: 'd1', mfa: { setup_url: null, ...mfa } });

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/account' }));

/** The API client keeps the fetch it was created with, so the stub is installed before any import. */
const server = vi.hoisted(() => {
  const state = { routes: {} as Record<string, () => Response | Promise<Response>>, calls: [] as { key: string; body: string }[] };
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

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ok = <T = never,>(data: NoInfer<T>, status = 200) => () => json(status, { success: true, data, meta: {}, message: null });
const fail = (status: number, message: string, errors: Record<string, string[]> = {}, code = 'ERROR') => () => json(status, { success: false, message, errors, code });

const account = anAccount();

const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = async (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const mount = (node: React.ReactNode) => act(async () => { render(<SessionProvider>{node}</SessionProvider>); });
const called = (key: string) => server.calls.filter((c) => c.key === key);

beforeEach(() => {
  server.routes = { 'GET /auth/me': fail(401, 'Unauthenticated.') };
  server.calls = [];
  router.replace.mockClear();
});

describe('validation', () => {
  it('sends one contact field and accepts Philippine mobiles', () => {
    expect(contactBody(' juan@example.test ')).toEqual({ email: 'juan@example.test' });
    expect(contactBody('0917 123-4567')).toEqual({ mobile: '09171234567' });
    expect(contactError('0917 123 4567')).toBeUndefined();
    expect(contactError('12345')).toBeDefined();
  });

  it('mirrors the password and adult birth date rules on the Manila calendar', () => {
    expect(passwordError('short1')).toBeDefined();
    expect(passwordError('lettersonlyhere')).toBeDefined();
    expect(passwordError('synthetic-pass-1')).toBeUndefined();
    const now = new Date('2026-12-07T17:00:00Z'); // already 8 December in Manila
    expect(birthDateError('2008-12-08', now)).toBeUndefined();
    expect(birthDateError('2008-12-09', now)).toContain('18 or older');
    expect(birthDateError('2000-02-30', now)).toBe('Enter a real date.');
    const leapDay = new Date('2028-02-29T00:00:00Z');
    expect(birthDateError('2010-03-01', leapDay)).toBeUndefined();
    expect(birthDateError('2010-03-02', leapDay)).toContain('18 or older');
    expect(Object.keys(detailsErrors({ first_name: ' ', middle_name: '', last_name: '', date_of_birth: '', password: '', password_confirmation: 'x', accept: false }))).toHaveLength(6);
  });
});

describe('sign in', () => {
  it('names the empty fields and sends nothing', async () => {
    await mount(<SignInForm />);
    await click('Sign in');
    expect(screen.getByText('Enter your password.')).toBeTruthy();
    expect(screen.getByLabelText('Email or mobile number')).toBe(document.activeElement);
    expect(called('POST /auth/login')).toHaveLength(0);
  });

  it('shows wrong credentials', async () => {
    server.routes['POST /auth/login'] = fail(401, 'The credentials are incorrect.');
    await mount(<SignInForm />);
    type('Email or mobile number', 'juan@example.test');
    type('Password', 'synthetic-pass-1');
    await click('Sign in');
    expect(screen.getByRole('alert').textContent).toBe('The credentials are incorrect.');
  });

  it('asks for the second step and sends a recovery code as one', async () => {
    server.routes['POST /auth/login'] = ok<SignedIn>(challenge);
    server.routes['POST /auth/mfa/verify'] = fail(422, 'The code is incorrect or has expired.', { code: ['The code is incorrect or has expired.'] });
    await mount(<SignInForm />);
    type('Email or mobile number', 'juan@example.test');
    type('Password', 'synthetic-pass-1');
    await click('Sign in');
    type('Code', 'ABCDE-12345');
    await click('Verify');
    expect(JSON.parse(called('POST /auth/mfa/verify')[0].body)).toEqual({ mfa_challenge_id: 'c1', recovery_code: 'ABCDE-12345' });
    expect(screen.getByText('The code is incorrect or has expired.')).toBeTruthy();
  });

  const signIn = async () => {
    type('Email or mobile number', 'juan@example.test');
    type('Password', 'synthetic-pass-1');
    await click('Sign in');
  };

  it('closes the session of an account that still owes two-step setup', async () => {
    server.routes['POST /auth/login'] = ok<SignedIn>(signedInAs({ setup_required: true, setup_url: null }));
    server.routes['POST /auth/logout'] = ok<SignedOut>({});
    await mount(<SignInForm />);
    await signIn();
    expect(called('POST /auth/logout')).toHaveLength(1);
    expect(screen.getByRole('alert').textContent).toContain('two-step sign-in set up first');
    expect(screen.queryByRole('button', { name: 'Try signing out again' })).toBeNull();
  });

  it.each([
    ['https://console.example.test/mfa/setup', 'https://console.example.test/mfa/setup'],
    ['javascript:alert(1)', null],
    ['not an address', null],
    [null, null],
  ])('says where two-step sign-in is set up (%s)', async (setup_url, href) => {
    server.routes['POST /auth/login'] = ok<SignedIn>(signedInAs({ setup_required: true, setup_url }));
    server.routes['POST /auth/logout'] = ok<SignedOut>({});
    await mount(<SignInForm />);
    await signIn();
    const text = screen.getByRole('alert').textContent;
    if (href) expect(screen.getByRole('link', { name: href }).getAttribute('href')).toBe(href);
    else {
      expect(text).toContain('the clinic console; ask your administrator');
      expect(screen.getByRole('alert').querySelector('a')).toBeNull();
    }
  });

  it('says the session may still be open when that sign-out fails, and retries it', async () => {
    server.routes['POST /auth/login'] = ok<SignedIn>(signedInAs({ setup_required: true }));
    server.routes['POST /auth/logout'] = fail(500, 'boom');
    await mount(<SignInForm />);
    await signIn();
    expect(screen.getByText(/two-step sign-in set up first/)).toBeTruthy();
    expect(screen.getByText(/could not finish signing you out/)).toBeTruthy();
    server.routes['POST /auth/logout'] = ok<SignedOut>({});
    await click('Try signing out again');
    expect(called('POST /auth/logout')).toHaveLength(2);
    expect(screen.queryByText(/could not finish signing you out/)).toBeNull();
  });

  it('sends an authenticator code typed with a space as a code', async () => {
    server.routes['POST /auth/login'] = ok<SignedIn>(challenge);
    server.routes['POST /auth/mfa/verify'] = fail(419, 'CSRF token mismatch.');
    await mount(<SignInForm />);
    await signIn();
    type('Code', '123 456');
    await click('Verify');
    expect(JSON.parse(called('POST /auth/mfa/verify')[0].body)).toEqual({ mfa_challenge_id: 'c1', code: '123456' });
    expect(screen.getByRole('alert').textContent).toContain('security check did not pass');
  });

  it('says so when the browser does not keep the session', async () => {
    server.routes['POST /auth/login'] = ok<SignedIn>(signedInAs({ setup_required: false }));
    await mount(<SignInForm />);
    type('Email or mobile number', 'juan@example.test');
    type('Password', 'synthetic-pass-1');
    await click('Sign in');
    expect(screen.getByRole('alert').textContent).toContain('did not keep you signed in');
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('offers a retry when the API cannot be reached, then moves a signed-in visitor on', async () => {
    delete server.routes['GET /auth/me'];
    await mount(<SignInForm />);
    expect(screen.getByRole('alert').textContent).toContain('could not reach');
    server.routes['GET /auth/me'] = ok<Me>(account);
    await click('Try again');
    expect(router.replace).toHaveBeenCalledWith('/account');
  });
});

describe('registration', () => {
  it('keeps the form when a background session check cannot reach the API', async () => {
    await mount(<RegisterForm />);
    type('Email or mobile number', 'juan@example.test');
    delete server.routes['GET /auth/me'];
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect((screen.getByLabelText('Email or mobile number') as HTMLInputElement).value).toBe('juan@example.test');
  });

  it('returns to the first step when the verification has expired', async () => {
    server.routes['POST /auth/otp'] = ok<Data<'/auth/otp', 'post'>>({ challenge_id: 'c1', channel: 'EMAIL', destination_masked: 'j***@example.test', expires_at: '2026-12-08T00:05:00Z' }, 202);
    server.routes['POST /auth/otp/verify'] = ok<Data<'/auth/otp/verify', 'post'>>({ verification_token: 'v'.repeat(64), expires_in_minutes: 10 });
    server.routes['POST /auth/register'] = fail(422, 'This verification has expired. Please request a new code.', { verification_token: ['This verification has expired. Please request a new code.'] });
    await mount(<RegisterForm />);
    type('Email or mobile number', 'juan@example.test');
    await click('Send code');
    type('6-digit code', '123456');
    await click('Verify');
    type('First name', 'Juan');
    type('Last name', 'Testpatient');
    type('Date of birth', '1990-05-17');
    type('Password', 'synthetic-pass-1');
    type('Confirm password', 'synthetic-pass-1');
    fireEvent.click(screen.getByRole('checkbox'));
    await click('Create account');
    const body = JSON.parse(called('POST /auth/register')[0].body);
    expect(body).toMatchObject({ email: 'juan@example.test', middle_name: null, accept_terms_version: 'draft-2026-11', verification_token: 'v'.repeat(64) });
    expect(body).not.toHaveProperty('accept');
    expect(body).not.toHaveProperty('device');
    expect(screen.getByRole('heading', { level: 2 }).textContent).toContain('Step 1 of 3');
    expect(screen.getByRole('alert').textContent).toContain('request a new code');
  });
});

describe('account shell', () => {
  const shell = <AccountShell><ProfileSummary /></AccountShell>;

  it('sends a signed-out visitor to sign in and shows no account data', async () => {
    await mount(shell);
    expect(router.replace).toHaveBeenCalledWith('/sign-in');
    expect(screen.queryByText('Juan Testpatient')).toBeNull();
  });

  it('stays signed in, and says so, when sign-out fails', async () => {
    server.routes['GET /auth/me'] = ok<Me>(account);
    server.routes['POST /auth/logout'] = fail(500, 'boom', {}, 'SERVER_ERROR');
    await mount(shell);
    await click('Sign out');
    expect(screen.getByRole('alert').textContent).toContain('You are still signed in.');
    expect(screen.getByText('Juan Testpatient')).toBeTruthy();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('signs out when the server confirms', async () => {
    server.routes['GET /auth/me'] = ok<Me>(account);
    server.routes['POST /auth/logout'] = ok<SignedOut>({});
    await mount(shell);
    await click('Sign out');
    expect(router.replace).toHaveBeenCalledWith('/sign-in');
    expect(screen.queryByText('Juan Testpatient')).toBeNull();
  });

  it('keeps the page on a passing error but drops it when the session has ended', async () => {
    server.routes['GET /auth/me'] = ok<Me>(account);
    await mount(<><SignInForm />{shell}</>);
    delete server.routes['GET /auth/me'];
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(screen.getByText('Juan Testpatient')).toBeTruthy();
    server.routes['GET /auth/me'] = fail(401, 'Unauthenticated.');
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(screen.queryByText('Juan Testpatient')).toBeNull();
    expect(screen.getByText(SESSION_ENDED)).toBeTruthy();
  });
});

describe('two windows and the unread count', () => {
  const inbox = () => ({ 'GET /notifications/unread-count': ok<Unread>({ unread_count: 2 }) });

  it('drops what it shows when another window signs in as someone else', async () => {
    server.routes = { 'GET /auth/me': ok<Me>(account) };
    await mount(<AccountShell><ProfileSummary /></AccountShell>);
    expect(screen.getByText('Juan Testpatient')).toBeTruthy();
    server.routes = { 'GET /auth/me': ok<Me>({ ...account, id: 'u2', profile: { first_name: 'Maria', middle_name: null, last_name: 'Testpatient' } }) };
    const other = new BroadcastChannel('mediconnect-session');
    await act(async () => { other.postMessage('changed'); await new Promise((r) => setTimeout(r, 50)); });
    other.close();
    expect(screen.queryByText('Juan Testpatient')).toBeNull();
    expect(screen.getByText('Maria Testpatient')).toBeTruthy();
  });

  it('tells other windows when it signs out, and checks again when its window gets focus', async () => {
    server.routes = { 'GET /auth/me': ok<Me>(account), 'POST /auth/logout': ok<SignedOut>({}) };
    const heard: unknown[] = [];
    const other = new BroadcastChannel('mediconnect-session');
    other.onmessage = (e) => heard.push(e.data);
    await mount(<AccountShell><ProfileSummary /></AccountShell>);
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(called('GET /auth/me')).toHaveLength(2);
    expect(heard).toEqual([]);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sign out' })); });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    other.close();
    expect(heard).toEqual(['changed']);
  });

  it('checks the session when the count is refused', async () => {
    let signedIn = true;
    server.routes = {
      'GET /auth/me': () => (signedIn ? ok<Me>(account) : fail(401, 'Unauthenticated.'))(),
      'GET /notifications/unread-count': () => { signedIn = false; return fail(401, 'Unauthenticated.')(); },
    };
    await mount(<AccountShell><ProfileSummary /></AccountShell>);
    await act(async () => {});
    expect(screen.queryByText('Juan Testpatient')).toBeNull();
  });

  it('shows the count in the navigation', async () => {
    server.routes = { 'GET /auth/me': ok<Me>(account), ...inbox() };
    await mount(<AccountShell><ProfileSummary /></AccountShell>);
    expect(await screen.findByRole('link', { name: 'Notifications (2 unread)' })).toBeTruthy();
  });
});
