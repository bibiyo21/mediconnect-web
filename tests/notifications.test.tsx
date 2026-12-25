import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationList } from '@/components/patient/NotificationList';
import { UnreadContext } from '@/components/patient/unread';
import { notificationHref } from '@/lib/notifications';

const session = { account: { id: 'u1', roles: ['PATIENT'] }, refresh: vi.fn() };
vi.mock('@/lib/session', () => ({ useSession: () => session, REQUEST_TIMEOUT_MS: 10_000 }));

const api = vi.hoisted(() => ({ getPage: vi.fn(), postNotification: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), ...api }));

type Note = Schema<'NotificationResource'>;
const note = (id: string, extra: Partial<Note> = {}): Note => ({ id, type: 'appointments.confirmed', title: `Title ${id}`, body: 'Open the app for details.', data: { appointment_id: `v-${id}` }, read_at: null, created_at: '2026-12-22T01:00:00Z', ...extra });
const page = (data: Note[], nextCursor: string | null = null, unreadCount: number | null = 2) => ({ data, nextCursor, unreadCount });
const set = vi.fn();
const marked = (id: string, unreadCount: number) => ({ data: { ...note(id), read_at: '2026-12-22T02:00:00Z' }, unreadCount });
const later = <T,>() => { let resolve!: (value: T) => void; let reject!: (error: unknown) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const mark = (id: string) => screen.getByRole('button', { name: new RegExp(`^Mark as read: Title ${id},`) });
const backToTab = () => act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
import { ApiError } from '@/lib/api';
import type { Data, Schema } from './contract';
const show = () => render(<UnreadContext.Provider value={{ count: 2, set }}><NotificationList /></UnreadContext.Provider>);

beforeEach(() => vi.clearAllMocks());
afterEach(() => { session.account = { id: 'u1', roles: ['PATIENT'] }; });

describe('notificationHref', () => {
  it('links a visit for a patient, and nothing else', () => {
    expect(notificationHref({ data: { appointment_id: 'abc-1' } }, false)).toBe('/account/appointments/abc-1');
    expect(notificationHref({ data: { appointment_id: 'abc-1' } }, true)).toBeNull();
    expect(notificationHref({ data: { appointment_id: '../x' } }, false)).toBeNull();
    for (const data of [{ entry_id: 'e' }, { walkin_entry_id: 'e' }, { clinic_location_id: 'c' }, { role_grant_request_id: 'r' }, {}]) expect(notificationHref({ data } as never, false)).toBeNull();
  });
});

describe('NotificationList', () => {
  it('lists, pages without repeats, and reports the unread count', async () => {
    api.getPage.mockResolvedValueOnce(page([note('a')], 'next')).mockResolvedValueOnce(page([note('a'), note('b', { read_at: '2026-12-22T02:00:00Z', data: {} })]));
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Show more' }));
    await screen.findByText('Title b');
    expect(api.getPage).toHaveBeenLastCalledWith('/notifications', expect.objectContaining({ query: { cursor: 'next' } }));
    expect(document.activeElement).toHaveProperty('dataset.id', 'b');
    expect(screen.getAllByText('Title a')).toHaveLength(1);
    expect(set).toHaveBeenCalledWith(2);
    expect(screen.getAllByRole('link')).toHaveLength(1);
  });

  it('marks one read and keeps focus on it', async () => {
    api.getPage.mockResolvedValue(page([note('a')]));
    api.postNotification.mockResolvedValue(marked('a', 1));
    show();
    fireEvent.click(await screen.findByRole('button', { name: /^Mark as read: Title a/ }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /Mark as read/ })).toBeNull());
    expect(api.postNotification).toHaveBeenCalledWith('/notifications/{notificationId}/read', undefined, { params: { notificationId: 'a' } });
    expect(set).toHaveBeenLastCalledWith(1);
    expect(document.activeElement).toHaveProperty('dataset.id', 'a');
  });

  it('shows the server’s generic text for a finished payment check and links to the visit', async () => {
    api.getPage.mockResolvedValue(page([note('a', { type: 'payments.check_completed', title: 'Your payment check is complete', body: 'We finished checking your payment. Open the app for your booking.' })]));
    show();
    expect(await screen.findByText('Your payment check is complete')).toBeTruthy();
    expect(screen.getByRole('link', { name: /View appointment/ }).getAttribute('href')).toBe('/account/appointments/v-a');
  });

  it('says when there are none', async () => {
    api.getPage.mockResolvedValue(page([], null, 0));
    show();
    expect(await screen.findByText('You have no notifications.')).toBeTruthy();
  });

  it('says it cannot reach the service, not that there is nothing, and reloads when back online', async () => {
    api.getPage.mockRejectedValueOnce(new TypeError('offline')).mockResolvedValue(page([note('a')]));
    show();
    expect((await screen.findByRole('alert')).textContent).toContain('Check your connection');
    expect(screen.queryByText('You have no notifications.')).toBeNull();
    window.dispatchEvent(new Event('online'));
    expect(await screen.findByText('Title a')).toBeTruthy();
  });

  it('gives a doctor account no visit link', async () => {
    session.account = { id: 'u2', roles: ['DOCTOR'] };
    api.getPage.mockResolvedValue(page([note('a')]));
    show();
    await screen.findByText('Title a');
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('takes the unread count from the server, whichever of two marks is answered first', async () => {
    api.getPage.mockResolvedValue(page([note('a'), note('b')]));
    const first = later<object>();
    const second = later<object>();
    api.postNotification.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    show();
    await screen.findByText('Title a');
    fireEvent.click(mark('a'));
    fireEvent.click(mark('b'));
    expect(mark('a').getAttribute('aria-busy')).toBe('true');
    expect(mark('b').getAttribute('aria-busy')).toBe('true');
    await act(async () => { second.resolve(marked('b', 0)); });
    await act(async () => { first.resolve(marked('a', 1)); });
    expect(set).toHaveBeenLastCalledWith(0);
  });

  it('ignores a list asked for before a mark, and asks again', async () => {
    const stale = later<object>();
    api.getPage
      .mockResolvedValueOnce(page([note('a')]))
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValue(page([note('a', { read_at: '2026-12-22T02:00:00Z' })], null, 0));
    api.postNotification.mockResolvedValue(marked('a', 0));
    show();
    await screen.findByText('Title a');
    await backToTab();
    await act(async () => { fireEvent.click(mark('a')); });
    await act(async () => { stale.resolve(page([note('a')], null, 1)); });
    expect(screen.queryByRole('button', { name: /^Mark as read/ })).toBeNull();
    expect(set).toHaveBeenLastCalledWith(0);
    expect(api.getPage).toHaveBeenCalledTimes(3);
  });

  it('repeats page 1 after a failed refresh of page 1', async () => {
    api.getPage.mockResolvedValueOnce(page([note('a')], 'next')).mockRejectedValueOnce(new TypeError('offline')).mockResolvedValue(page([note('new'), note('a')], 'next'));
    show();
    await screen.findByText('Title a');
    await backToTab();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
    expect(api.getPage.mock.calls[2][1].query).toEqual({ cursor: undefined });
    expect(screen.getByText('Title new')).toBeTruthy();
  });

  it('on return puts new notices on top and keeps the pages already open', async () => {
    api.getPage.mockResolvedValueOnce(page([note('b')], 'two')).mockResolvedValueOnce(page([note('a')], 'three')).mockResolvedValueOnce(page([note('new'), note('b')], 'two'));
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Show more' }));
    await screen.findByText('Title a');
    await backToTab();
    await screen.findByText('Title new');
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Title new', 'Title b', 'Title a']);
    api.getPage.mockResolvedValueOnce(page([]));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show more' })); });
    expect(api.getPage.mock.lastCall![1].query).toEqual({ cursor: 'three' });
  });

  it('does not drop the page being loaded when the tab comes back', async () => {
    const more = later<object>();
    api.getPage.mockResolvedValueOnce(page([note('a')], 'two')).mockReturnValueOnce(more.promise);
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Show more' }));
    await backToTab();
    await act(async () => { more.resolve(page([note('b')])); });
    expect(screen.getByText('Title b')).toBeTruthy();
    expect(api.getPage).toHaveBeenCalledTimes(2);
  });

  it('checks the session on a 401 and on a notice that is not this account’s, and says the mark failed', async () => {
    api.getPage.mockResolvedValue(page([note('a')]));
    api.postNotification.mockRejectedValue(new ApiError(404, 'Not found.'));
    show();
    await screen.findByText('Title a');
    await act(async () => { fireEvent.click(mark('a')); });
    expect(screen.getByRole('alert').textContent).toBe('Not found.');
    expect(session.refresh).toHaveBeenCalledTimes(1);
    api.getPage.mockRejectedValueOnce(new ApiError(401, 'Unauthenticated.'));
    await backToTab();
    expect(session.refresh).toHaveBeenCalledTimes(2);
  });

  it('gives clinic staff no visit link', async () => {
    session.account = { id: 'u3', roles: ['CLINIC_STAFF'] };
    api.getPage.mockResolvedValue(page([note('a')]));
    show();
    await screen.findByText('Title a');
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('marks everything up to the newest seen notice, and fetches what is newer', async () => {
    api.getPage.mockResolvedValueOnce(page([note('b'), note('a')])).mockResolvedValue(page([note('new'), note('b', { read_at: 'x' }), note('a', { read_at: 'x' })], null, 1));
    api.postNotification.mockResolvedValue({ data: { unread_count: 1 } satisfies Data<'/notifications/read-all', 'post'>, unreadCount: null });
    show();
    await screen.findByText('Title a');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Mark all as read' })); });
    expect(api.postNotification).toHaveBeenCalledWith('/notifications/read-all', { up_to_id: 'b' });
    expect(set).toHaveBeenCalledWith(1);
    expect(screen.getByText('Title new')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /^Mark as read/ })).toHaveLength(1);
  });

  it('shows as read only what was on screen when the button was pressed (review-6w7 n-4)', async () => {
    api.getPage.mockResolvedValueOnce(page([note('b'), note('a')])).mockResolvedValueOnce(page([note('new'), note('b'), note('a')], null, 3)).mockRejectedValue(new TypeError('offline'));
    const answer = later<object>();
    api.postNotification.mockReturnValue(answer.promise);
    show();
    await screen.findByText('Title a');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Mark all as read' })); });
    await backToTab();
    await act(async () => { answer.resolve({ data: { unread_count: 1 } satisfies Data<'/notifications/read-all', 'post'>, unreadCount: null }); });
    expect(screen.getAllByRole('button', { name: /^Mark as read/ })).toEqual([mark('new')]);
  });
});
