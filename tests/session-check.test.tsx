import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RegisterForm } from '@/components/patient/RegisterForm';
import { SignInForm } from '@/components/patient/SignInForm';
import { REQUEST_TIMEOUT_MS, SessionProvider, useSession } from '@/lib/session';
import { anAccount } from './contract';

/** Every request hangs until the test answers it or its signal aborts it. */
let requests: { url: string; signal: AbortSignal | null | undefined; answer: (status: number) => void }[];
let session: ReturnType<typeof useSession>;

function Probe() {
  // eslint-disable-next-line react-hooks/globals -- the test drives the context from outside
  session = useSession();
  return <p>{session.status}</p>;
}

const mount = () => act(async () => { render(<SessionProvider><Probe /></SessionProvider>); });

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));

beforeEach(() => {
  requests = [];
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => new Promise((resolve, reject) => {
    requests.push({ url, signal: init?.signal, answer: (status) => resolve(new Response(JSON.stringify({ data: anAccount() }), { status })) });
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('session checks (review-signout m-6)', () => {
  it('gives up on a check that hangs', async () => {
    vi.useFakeTimers();
    await mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS); });
    expect(screen.getByText('unavailable')).toBeTruthy();
  });

  it('works where AbortSignal.any does not exist (review-7c4 M-1)', async () => {
    const { any } = AbortSignal;
    Reflect.deleteProperty(AbortSignal, 'any');
    try {
      await mount();
      await act(async () => requests[0].answer(200));
      expect(screen.getByText('signedIn')).toBeTruthy();
    } finally {
      AbortSignal.any = any;
    }
  });

  it('aborts the older check when a new one starts, and gives its caller the newer answer', async () => {
    await mount();
    let first!: Promise<string>;
    await act(async () => { first = session.refresh(); });
    let second!: Promise<string>;
    await act(async () => { second = session.refresh(); });
    expect(requests.map((r) => r.signal?.aborted)).toEqual([true, true, false]);
    await act(async () => requests[2].answer(200));
    await expect(first).resolves.toBe('signedIn');
    await expect(second).resolves.toBe('signedIn');
  });

  it('can be cancelled before a sign-in is sent', async () => {
    await mount();
    await act(async () => session.cancelCheck());
    expect(requests[0].signal?.aborted).toBe(true);
  });

  it.each([
    ['sign-in', SignInForm, ['Email or mobile number', 'Password'], 'Sign in'],
    ['registration', RegisterForm, ['Email or mobile number'], 'Send code'],
  ])('the %s form drops a check in flight before it sends (review-7c4 m-6)', async (_name, Form, fields, button) => {
    await act(async () => { render(<SessionProvider><Probe /><Form /></SessionProvider>); });
    await act(async () => requests[0].answer(401));
    await act(async () => { void session.refresh(); });
    for (const field of fields) fireEvent.change(screen.getByLabelText(field), { target: { value: 'someone@example.test' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: button })); });
    expect(requests[1].signal?.aborted).toBe(true);
  });

  it('gives up on a sign-out that never answers', async () => {
    await mount();
    await act(async () => requests[0].answer(200));
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort(new DOMException('timed out', 'TimeoutError')));
    vi.stubGlobal('fetch', (_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      if (init?.signal?.aborted) reject(init.signal.reason);
    }));
    await expect(session.signOut()).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(screen.getByText('signedIn')).toBeTruthy();
  }, 2_000);
});
