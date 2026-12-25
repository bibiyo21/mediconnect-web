import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HmoPicker } from '@/components/HmoPicker';
import { BROWSER_SEARCH_LIMIT_MS, suggestSpecialties } from '@/lib/search';
import { REQUEST_TIMEOUT_MS } from '@/lib/session';
import type { Data } from './contract';

/** A server that never answers: each request stays open until the test answers it or its signal ends it. */
let requests: { url: URL; signal: AbortSignal; answer: (data: Data<'/search/hmos'>) => void }[];

beforeEach(() => {
  vi.useFakeTimers();
  requests = [];
  vi.stubGlobal('fetch', (url: URL, init: RequestInit) => new Promise((resolve, reject) => {
    const signal = init.signal as AbortSignal;
    requests.push({ url, signal, answer: (data) => resolve(new Response(JSON.stringify({ data }), { status: 200 })) });
    signal.addEventListener('abort', () => reject(signal.reason));
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const hmo = (id: string, name: string) => ({ id, name, organization_type: 'HMO', regulator_not_listed: false });
const picker = <HmoPicker apiUrl="https://api.test/api/v1" value="" onChange={() => {}} emptyLabel="Any HMO" />;
const options = () => screen.getAllByRole('option').map((o) => o.textContent);

it('uses the same limit as the other requests a person waits on', () => {
  expect(BROWSER_SEARCH_LIMIT_MS).toBe(REQUEST_TIMEOUT_MS);
});

describe('HMO suggestions', () => {
  it('give up on a server that never answers, say so, and can be tried again', async () => {
    render(picker);
    expect(options()).toEqual(['Loading HMOs…']);
    await wait(REQUEST_TIMEOUT_MS);
    expect(screen.getByRole('alert').textContent).toContain('We could not load the HMO list.');
    expect(options()).toEqual(['Any HMO']);

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await wait(0);
    expect(screen.getByRole('button', { name: 'Trying again…' }).getAttribute('aria-busy')).toBe('true');
    await act(async () => requests[1].answer([hmo('h1', 'Sample Health HMO')]));
    await wait(0);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(options()).toEqual(['Any HMO', 'Sample Health HMO']);
  });

  it('never let an older answer replace a newer one', async () => {
    render(picker);
    fireEvent.change(screen.getByLabelText('Find an HMO'), { target: { value: 'new' } });
    await wait(400);
    expect(requests.map((r) => r.url.searchParams.get('q'))).toEqual([null, 'new']);
    expect(requests[0].signal.aborted).toBe(true);
    await act(async () => requests[1].answer([hmo('h2', 'Newer HMO')]));
    await act(async () => requests[0].answer([hmo('h1', 'Older HMO')]));
    await wait(REQUEST_TIMEOUT_MS);
    expect(options()).toEqual(['Any HMO', 'Newer HMO']);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

it('specialty suggestions end a request the server never answers', async () => {
  const failed = vi.fn();
  void suggestSpecialties('https://api.test/api/v1', 'pedia', new AbortController().signal).catch(failed);
  await wait(REQUEST_TIMEOUT_MS);
  expect(requests[0].signal.aborted).toBe(true);
  expect(failed).toHaveBeenCalledTimes(1);
});
