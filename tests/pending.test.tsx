import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getClinic, getDoctor, DirectoryUnavailable } from '@/lib/directory';
import { BROWSER_SEARCH_LIMIT_MS, emptyFilters, SERVER_READ_LIMIT_MS, searchDoctors, SearchFailed } from '@/lib/search';
import { DirectoryUnavailableNotice } from '@/components/Directory';
import { LinkPending } from '@/components/LinkPending';
import DoctorPage from '@/app/doctors/[id]/page';
import ClinicPage from '@/app/clinics/[id]/page';

const nav = vi.hoisted(() => ({ refresh: vi.fn(), push: vi.fn(), pending: false }));
vi.mock('next/navigation', async (original) => ({ ...(await original<typeof import('next/navigation')>()), useRouter: () => ({ refresh: nav.refresh, push: nav.push }) }));
vi.mock('next/link', async (original) => ({ ...(await original<typeof import('next/link')>()), useLinkStatus: () => ({ pending: nav.pending }) }));

const ID = '01a1ed01-0000-7000-8000-000000000001';
/** A request that only ends when its signal aborts it, as a hung API would. */
const hung = (_: unknown, init?: RequestInit) =>
  new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)));
const expired = () => AbortSignal.abort(new DOMException('Timed out', 'TimeoutError'));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  nav.pending = false;
});

describe('time limit on directory reads', () => {
  it('gives up on a hung read as "unavailable", never "not found"', async () => {
    const limit = vi.spyOn(AbortSignal, 'timeout').mockImplementation(expired);
    vi.stubGlobal('fetch', vi.fn((_: unknown, init?: RequestInit) => (init?.signal?.aborted ? Promise.reject(init.signal.reason) : hung(_, init))));
    await expect(getDoctor(ID)).rejects.toBeInstanceOf(DirectoryUnavailable);
    await expect(getClinic(ID)).rejects.toBeInstanceOf(DirectoryUnavailable);
    expect(limit).toHaveBeenCalledWith(SERVER_READ_LIMIT_MS);
  });

  it('treats a body that never finishes the same way', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: () => Promise.reject(new DOMException('Timed out', 'TimeoutError')) })));
    await expect(getDoctor(ID)).rejects.toBeInstanceOf(DirectoryUnavailable);
  });

  it('limits the server search read', async () => {
    const limit = vi.spyOn(AbortSignal, 'timeout').mockImplementation(expired);
    vi.stubGlobal('fetch', vi.fn((_: unknown, init?: RequestInit) => (init?.signal?.aborted ? Promise.reject(init.signal.reason) : hung(_, init))));
    await expect(searchDoctors('http://api.test/api/v1', emptyFilters, { server: true })).rejects.toMatchObject({ status: 0 });
    expect(limit).toHaveBeenCalledWith(SERVER_READ_LIMIT_MS);
  });

  it('limits the browser search, and still lets a newer search cancel an older one', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(hung));
    const timedOut = expect(searchDoctors('http://api.test/api/v1', emptyFilters)).rejects.toBeInstanceOf(SearchFailed);
    await vi.advanceTimersByTimeAsync(BROWSER_SEARCH_LIMIT_MS);
    await timedOut;

    const caller = new AbortController();
    const cancelled = expect(searchDoctors('http://api.test/api/v1', emptyFilters, { signal: caller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    caller.abort();
    await cancelled;
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('a missing doctor or clinic', () => {
  /** The record itself answers 404 while every other read hangs: the page must not wait for them. */
  const missing = () =>
    vi.stubGlobal('fetch', vi.fn(async (url: URL | string, init?: RequestInit) => (new URL(url).pathname.endsWith(ID) ? new Response('{}', { status: 404 }) : hung(url, init))));

  it.each([
    ['doctor', DoctorPage],
    ['clinic', ClinicPage],
  ])('is not found at once (%s)', async (_, Page) => {
    missing();
    await expect(Page({ params: Promise.resolve({ id: ID }) })).rejects.toMatchObject({ digest: expect.stringContaining('404') });
  });
});

describe('pending state', () => {
  it('offers to try again when the directory is unreachable', () => {
    render(<DirectoryUnavailableNotice />);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(nav.refresh).toHaveBeenCalledTimes(1);
  });

  it('marks a link only while it is loading', () => {
    const { container, rerender } = render(<LinkPending />);
    expect(container.querySelector('[data-pending]')).toBeNull();
    expect(container.textContent).toBe('');
    nav.pending = true;
    rerender(<LinkPending />);
    expect(container.querySelector('[data-pending]')).not.toBeNull();
    expect(container.textContent).toContain('Loading');
  });
});
