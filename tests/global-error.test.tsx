// The error page replaces the root layout, the session with it (review-sentry H1, on the website): nothing
// that was on its way for the earlier account may be sent once nobody is watching who is signed in.
import { act, render, screen } from '@testing-library/react';
import { Component, useState, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import GlobalError from '@/app/global-error';
import { patch } from '@/lib/api';
import { SessionProvider, useSession } from '@/lib/session';
import { anAccount } from './contract';

class Boundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    return this.state.error ? <GlobalError error={this.state.error} /> : this.props.children;
  }
}

let breakPage: () => void;
let status: string;

function Page() {
  const [broken, setBroken] = useState(false);
  // eslint-disable-next-line react-hooks/globals -- the test drives the page from outside
  breakPage = () => setBroken(true);
  // eslint-disable-next-line react-hooks/globals
  status = useSession().status;
  if (broken) throw new Error('the page broke');
  return <p>Ana’s page</p>;
}

/** Every request waits until the test answers it or its signal aborts it. */
let requests: { url: string; method: string; answer: () => void }[];

const mount = async () => {
  await act(async () => { render(<Boundary><SessionProvider><Page /></SessionProvider></Boundary>); });
  await act(async () => requests[0].answer());
  expect(status).toBe('signedIn');
};

const save = () => {
  const result = { error: null as Error | null };
  void patch('/patients/me', { first_name: 'Ana' } as never).catch((error: Error) => { result.error = error; });
  return result;
};

beforeEach(() => {
  requests = [];
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => new Promise((resolve, reject) => {
    requests.push({ url, method: init?.method ?? 'GET', answer: () => resolve(new Response(JSON.stringify({ data: anAccount({ id: 'ana' }) }))) });
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
  }));
  // React reports the caught error and the page's own <html> inside the test's container.
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the error page and the session it replaces', () => {
  it('drops a write that was waiting to leave', async () => {
    await mount();
    let result!: ReturnType<typeof save>;
    await act(async () => { result = save(); });
    expect(requests.at(-1)!.url).toMatch(/csrf-cookie$/);

    await act(async () => breakPage());
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeTruthy();
    // Another tab may have signed somebody else in by now; the answer arrives after that.
    await act(async () => requests.at(-1)!.answer());

    expect(requests.map((r) => r.method)).not.toContain('PATCH');
    expect(result.error?.name).toBe('SignInChanged');
  });

  it('sends no write that is started afterwards', async () => {
    await mount();
    await act(async () => breakPage());
    let result!: ReturnType<typeof save>;
    await act(async () => { result = save(); });
    await act(async () => requests.at(-1)!.answer());

    expect(requests.map((r) => r.method)).not.toContain('PATCH');
    expect(result.error).not.toBeNull();
  });
});
