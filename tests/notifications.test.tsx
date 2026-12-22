import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationList } from '@/components/patient/NotificationList';
import { UnreadContext } from '@/components/patient/unread';
import { notificationHref } from '@/lib/notifications';

const session = { account: { id: 'u1', roles: ['PATIENT'] }, refresh: vi.fn() };
vi.mock('@/lib/session', () => ({ useSession: () => session }));

const api = vi.hoisted(() => ({ getPage: vi.fn(), post: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), ...api }));

const note = (id: string, extra: object = {}) => ({ id, type: 'appointments.confirmed', title: `Title ${id}`, body: 'Open the app for details.', data: { appointment_id: `v-${id}` }, read_at: null, created_at: '2026-12-22T01:00:00Z', ...extra });
const page = (data: object[], nextCursor: string | null = null, unreadCount: number | null = 2) => ({ data, nextCursor, unreadCount });
const set = vi.fn();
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
  it('lists, pages without repeats, reports the unread count and offers no mark all', async () => {
    api.getPage.mockResolvedValueOnce(page([note('a')], 'next')).mockResolvedValueOnce(page([note('a'), note('b', { read_at: '2026-12-22T02:00:00Z', data: {} })]));
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Show more' }));
    await screen.findByText('Title b');
    expect(api.getPage).toHaveBeenLastCalledWith('/notifications', { query: { cursor: 'next' } });
    expect(screen.getAllByText('Title a')).toHaveLength(1);
    expect(set).toHaveBeenCalledWith(2);
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /mark all/i })).toBeNull();
  });

  it('marks one read and keeps focus on it', async () => {
    api.getPage.mockResolvedValue(page([note('a')]));
    api.post.mockResolvedValue({ ...note('a'), read_at: '2026-12-22T02:00:00Z' });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Mark as read: Title a' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /Mark as read/ })).toBeNull());
    expect(api.post).toHaveBeenCalledWith('/notifications/{notificationId}/read', undefined, { params: { notificationId: 'a' } });
    expect(set).toHaveBeenLastCalledWith(1);
    expect(document.activeElement).toHaveProperty('dataset.id', 'a');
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
});
