import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider, useSession } from '@/lib/session';

/** Every request hangs until the test answers it or its signal aborts it. */
let requests: { url: string; signal: AbortSignal | null | undefined; answer: (status: number) => void }[];
let session: ReturnType<typeof useSession>;

function Probe() {
  // eslint-disable-next-line react-hooks/globals -- the test drives the context from outside
  session = useSession();
  return <p>{session.status}</p>;
}

const mount = () => act(async () => { render(<SessionProvider><Probe /></SessionProvider>); });

beforeEach(() => {
  requests = [];
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => new Promise((resolve, reject) => {
    requests.push({ url, signal: init?.signal, answer: (status) => resolve(new Response(JSON.stringify({ data: { id: 'u1' } }), { status })) });
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
  }));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('session checks (review-signout m-6)', () => {
  it('gives up on a check that hangs', async () => {
    const limit = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal);
    await mount();
    await act(async () => limit.abort(new DOMException('timed out', 'TimeoutError')));
    expect(screen.getByText('unavailable')).toBeTruthy();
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
