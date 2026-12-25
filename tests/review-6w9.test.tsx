import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { get, post, SignInChanged } from '@/lib/api';
import { MOVED_ACCOUNT, SessionProvider, useSession } from '@/lib/session';

/** review-6w9. The real provider and API code over a fake server. Synthetic data only. */
type Reply = { status: number; body: unknown } | 'network' | 'never';
import { aProfile, anAccount, type Data } from './contract';

const ok = <T = never,>(data: NoInfer<T>): Reply => ({ status: 200, body: { success: true, data, meta: {} } });
const refuse = (status: number, code?: string): Reply => ({ status, body: { success: false, message: 'Refused.', errors: {}, code } });
const DOWN = refuse(500);

let routes: Record<string, Reply | (() => Promise<Reply>)>;
let calls: { route: string; account: string | null }[];
let session: ReturnType<typeof useSession>;
const me = (id: string) => ok<Data<'/auth/me'>>(anAccount({ id }));

beforeEach(() => {
  calls = [];
  routes = { 'GET /auth/me': me('ana'), 'GET /patients/me': ok<Data<'/patients/me'>>(aProfile()), 'PATCH /patients/me': ok<Data<'/patients/me'>>(aProfile()), 'POST /auth/logout': ok<Data<'/auth/logout', 'post'>>({}) };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname.replace('/api/v1', '');
    if (path === '/sanctum/csrf-cookie') return new Response(null, { status: 204 });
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

/** A page that keys nothing by account, so only the provider's own rebuild can drop its state. */
function Page() {
  // eslint-disable-next-line react-hooks/globals -- the test drives the context from outside
  session = useSession();
  const [typed, setTyped] = useState('');
  return <><p>{session.status}</p><input aria-label="Field" value={typed} onChange={(e) => setTyped(e.target.value)} /></>;
}

const tick = () => new Promise((r) => setTimeout(r, 20));
const mount = async () => {
  await act(async () => { render(<SessionProvider><Page /></SessionProvider>); await tick(); });
};
const otherWindow = async () => {
  const other = new BroadcastChannel('mediconnect-session');
  await act(async () => { other.postMessage('changed'); await tick(); });
  other.close();
};
const field = () => screen.getByLabelText('Field', { selector: 'input' }) as HTMLInputElement;
const sent = (route: string) => calls.filter((c) => c.route === route);
const settled = (promise: Promise<unknown>) => Promise.race([promise.then(() => 'sent', (e: Error) => e.name), tick().then(() => 'waiting')]);
const covered = () => screen.queryByRole('heading', { name: 'Checking your sign-in' }) !== null;

describe('an account id that must not go missing (m-2)', () => {
  it('covers when the server says the account changed before React has caught up', async () => {
    let answer!: (reply: Reply) => void;
    routes['GET /auth/me'] = () => new Promise<Reply>((resolve) => { answer = resolve; });
    routes['GET /patients/me'] = refuse(409, 'ACCOUNT_CHANGED');
    await act(async () => { render(<SessionProvider><Page /></SessionProvider>); });
    await act(async () => {
      answer(me('ana'));
      routes['GET /auth/me'] = DOWN;
      await tick();
      // Still inside the same batch: nothing has been rendered since the check answered.
      await get('/patients/me').catch(() => {});
      await tick();
    });
    expect(covered()).toBe(true);
  });

  it('holds a write until the check when the page is signed in but the account is not known', async () => {
    await mount();
    calls = [];
    await act(async () => { session.announce(); await post('/auth/logout'); });
    routes['PATCH /patients/me'] = ok<Data<'/patients/me'>>(aProfile());
    calls = [];
    await act(async () => { await settled(post('/auth/change-password', { current_password: 'a', password: 'b', password_confirmation: 'b' })); });
    expect(calls[0]?.route).toBe('GET /auth/me');
  });
});

describe('waiting behind the cover (m-3, m-7)', () => {
  it('ends a read at its own time limit', async () => {
    await mount();
    routes['GET /auth/me'] = DOWN;
    await otherWindow();
    const controller = new AbortController();
    const read = get('/patients/me', { signal: controller.signal });
    const result = settled(read);
    controller.abort(new DOMException('too slow', 'TimeoutError'));
    expect(await result).toBe('TimeoutError');
    expect(sent('GET /patients/me')).toHaveLength(0);
  });

  it('sends a read only once the same person is confirmed, and drops it for another', async () => {
    await mount();
    routes['GET /auth/me'] = DOWN;
    await otherWindow();
    const read = get('/patients/me');
    expect(await settled(read)).toBe('waiting');
    expect(sent('GET /patients/me')).toHaveLength(0);
    routes['GET /auth/me'] = me('ben');
    const dropped = read.catch((e: unknown) => e);
    await act(async () => { await session.refresh(); });
    expect(await dropped).toBeInstanceOf(SignInChanged);
    expect(sent('GET /patients/me')).toHaveLength(0);
  });

  it('builds the covered page again for another account, and keeps it for the same one', async () => {
    await mount();
    fireEvent.change(field(), { target: { value: 'typed by Ana' } });
    await otherWindow();
    expect(field().value).toBe('typed by Ana');
    routes['GET /auth/me'] = me('ben');
    await otherWindow();
    expect(field().value).toBe('');
  });

  it('does not hold a sign-out, and tries the check once more before a write', async () => {
    await mount();
    routes['GET /auth/me'] = DOWN;
    await act(async () => { await session.refresh(); });
    routes['GET /auth/me'] = me('ana');
    calls = [];
    await act(async () => { await post('/auth/logout'); });
    expect(calls.map((c) => c.route)).toEqual(['POST /auth/logout']);
    routes['GET /auth/me'] = DOWN;
    await act(async () => { await session.refresh(); });
    routes['GET /auth/me'] = me('ana');
    calls = [];
    await act(async () => { await post('/auth/change-password', { current_password: 'a', password: 'b', password_confirmation: 'b' }).catch(() => {}); });
    expect(calls.map((c) => c.route)).toEqual(['GET /auth/me', 'POST /auth/change-password']);
  });

  it('does not take an answer cut off half way for an empty one', async () => {
    await mount();
    const controller = new AbortController();
    vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, headers: new Headers(), json: () => { controller.abort(); return Promise.reject(new DOMException('cut', 'AbortError')); } }));
    await expect(get('/patients/me', { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('a save turned away because somebody else is signed in (m-4)', () => {
  const save = () => act(async () => { await post('/auth/logout').catch(() => {}); await tick(); });

  it('says once that it was not carried out, naming nobody', async () => {
    await mount();
    routes['POST /auth/logout'] = refuse(409, 'ACCOUNT_CHANGED');
    routes['GET /auth/me'] = me('ben');
    await save();
    expect(screen.getByRole('alert').textContent).toBe(MOVED_ACCOUNT);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(MOVED_ACCOUNT)).toBeNull();
  });

  it('says nothing when no save was turned away', async () => {
    await mount();
    routes['GET /auth/me'] = me('ben');
    await otherWindow();
    expect(screen.queryByText(MOVED_ACCOUNT)).toBeNull();
  });
});

describe('the keyboard and the cover (n-1, n-2)', () => {
  it('moves to the cover, stays there when "Try again" goes, and returns to the field', async () => {
    await mount();
    field().focus();
    routes['GET /auth/me'] = DOWN;
    await otherWindow();
    const box = screen.getByRole('heading', { name: 'Checking your sign-in' }).closest('[tabindex="-1"]');
    expect(document.activeElement).toBe(box);
    routes['GET /auth/me'] = 'never';
    screen.getByRole('button', { name: 'Try again' }).focus();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
    expect(document.activeElement).toBe(box);
    routes['GET /auth/me'] = me('ana');
    await act(async () => { await session.refresh(); });
    expect(document.activeElement).toBe(field());
  });
});
