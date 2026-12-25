import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ClinicInvitations } from '@/components/patient/ClinicInvitations';
import { ApiError } from '@/lib/api';
import { afterSignIn } from '@/lib/next';
import { notificationHref } from '@/lib/notifications';

const session = { account: { id: 'u1', roles: ['PATIENT'] }, refresh: vi.fn() };
vi.mock('@/lib/session', () => ({ useSession: () => session, REQUEST_TIMEOUT_MS: 10_000 }));

import type { Schema } from './contract';
const api = vi.hoisted(() => ({ getPage: vi.fn(), post: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), ...api }));

type Invitation = Schema<'MyClinicInvitationResource'>;
const invitation = (id: string, extra: Partial<Invitation> = {}): Invitation => ({
  id, clinic: { id: `c-${id}`, name: `Santos Clinic ${id}` }, location: { id: 'l1', name: 'Makati branch' }, member_role: 'CLINIC_STAFF', status: 'PENDING',
  invited_at: '2026-12-20T02:00:00Z', expires_at: '2027-01-03T02:00:00Z', ...extra,
});
const page = (data: Invitation[], lastPage = 1) => ({ data, nextCursor: null, lastPage, unreadCount: null });
const later = <T,>() => { let resolve!: (value: T) => void; let reject!: (error: unknown) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const accept = (n: string) => screen.getByRole('button', { name: new RegExp(`^(Accept invitation|Accepting…)\\s?: Santos Clinic ${n}$`) });

beforeEach(() => vi.resetAllMocks());

describe('the notice', () => {
  it('leads to the invitations, without an id in the address, for every kind of account', () => {
    for (const other of [false, true]) expect(notificationHref({ type: 'clinics.member_invited', data: { invitation_id: 'i1' } } satisfies Pick<Schema<'NotificationResource'>, 'type' | 'data'> as never, other)).toBe('/account/clinic-invitations');
  });
});

it('is a page to come back to after signing in', () => {
  expect(afterSignIn('?next=%2Faccount%2Fclinic-invitations')).toBe('/account/clinic-invitations');
});

describe('ClinicInvitations', () => {
  it('shows where, which role and until when, and warns a manager about two-step sign-in', async () => {
    api.getPage.mockResolvedValue(page([invitation('1'), invitation('2', { member_role: 'CLINIC_MANAGER', location: null })]));
    render(<ClinicInvitations />);
    expect(screen.getByRole('status').textContent).toBe('Loading your invitations…');
    expect(await screen.findByText('Where: Makati branch')).toBeTruthy();
    expect(screen.getByText('Where: every location of this clinic')).toBeTruthy();
    expect(screen.getByText('Role: Clinic staff (front desk)')).toBeTruthy();
    expect(screen.getAllByText('Open until Sun, Jan 3, 2027')).toHaveLength(2);
    expect(screen.getAllByText(/Managers must use two-step sign-in/)).toHaveLength(1);
  });

  it('shows pending on the pressed button, blocks the others, and says accepted only after the answer', async () => {
    api.getPage.mockResolvedValueOnce(page([invitation('1'), invitation('2')])).mockResolvedValue(page([invitation('2')]));
    const answer = later<object>();
    api.post.mockReturnValue(answer.promise);
    render(<ClinicInvitations />);
    await screen.findByText('Santos Clinic 1');
    fireEvent.click(accept('1'));
    fireEvent.click(accept('1'));
    expect(accept('1').getAttribute('aria-busy')).toBe('true');
    expect(accept('2').hasAttribute('disabled')).toBe(true);
    expect(accept('2').getAttribute('aria-busy')).toBeNull();
    expect(screen.queryByText(/You accepted/)).toBeNull();
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith('/me/clinic-invitations/{invitationId}/accept', undefined, expect.objectContaining({ params: { invitationId: '1' } }));
    await act(async () => answer.resolve(invitation('1', { status: 'ACCEPTED' })));
    expect(await screen.findByText(/You accepted\. You are now clinic staff at Santos Clinic 1\./)).toBeTruthy();
    expect(screen.queryByText('Santos Clinic 1')).toBeNull();
    expect(session.refresh).toHaveBeenCalledTimes(1);
    expect(document.activeElement?.textContent).toBe('Clinic invitations');
    await waitFor(() => expect(accept('2').hasAttribute('disabled')).toBe(false));
    expect(screen.queryByText(/If this account does not have two-step/)).toBeNull();
  });

  it('tells a new manager what happens at the next sign-in', async () => {
    api.getPage.mockResolvedValueOnce(page([invitation('1', { member_role: 'CLINIC_MANAGER' })])).mockResolvedValue(page([]));
    api.post.mockResolvedValue(invitation('1', { member_role: 'CLINIC_MANAGER', status: 'ACCEPTED' }));
    render(<ClinicInvitations />);
    await screen.findByText('Santos Clinic 1');
    fireEvent.click(accept('1'));
    expect(await screen.findByText(/You are now a clinic manager at Santos Clinic 1\..*set it up there now/)).toBeTruthy();
  });

  it('takes the role and the two-step warning from the accept answer, not from the list (B-1)', async () => {
    api.getPage.mockResolvedValueOnce(page([invitation('1', { member_role: 'CLINIC_MANAGER' })])).mockResolvedValue(page([]));
    api.post.mockResolvedValue(invitation('1', { member_role: 'CLINIC_STAFF', status: 'ACCEPTED' }));
    render(<ClinicInvitations />);
    await screen.findByText('Santos Clinic 1');
    fireEvent.click(accept('1'));
    expect(await screen.findByText(/You accepted\. You are now clinic staff at Santos Clinic 1\./)).toBeTruthy();
    expect(screen.queryByText(/You are now a clinic manager/)).toBeNull();
    expect(screen.queryByText(/If this account does not have two-step/)).toBeNull();
  });

  it('says for each role only the work the person can do (B-2)', async () => {
    api.getPage.mockResolvedValue(page([invitation('1'), invitation('2', { member_role: 'CLINIC_MANAGER' })]));
    render(<ClinicInvitations />);
    expect(await screen.findByText('You can see the clinic’s appointments, check patients in, propose a new time, mark visits completed or missed, check HMO coverage and record HMO payments.')).toBeTruthy();
    expect(screen.getByText('You can manage the clinic’s team, opening hours, doctors and schedules, its HMO accreditation and appointments, and see its reports and payments.')).toBeTruthy();
  });

  it('asks a second time before declining', async () => {
    api.getPage.mockResolvedValueOnce(page([invitation('1')])).mockResolvedValue(page([]));
    api.post.mockResolvedValue(invitation('1', { status: 'DECLINED' }));
    render(<ClinicInvitations />);
    fireEvent.click(await screen.findByRole('button', { name: /^Decline\s?: Santos Clinic 1$/ }));
    expect(api.post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /^Keep invitation\s?: Santos Clinic 1$/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Decline\s?: Santos Clinic 1$/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Yes, decline\s?: Santos Clinic 1$/ }));
    expect(await screen.findByText('You declined the invitation from Santos Clinic 1.')).toBeTruthy();
    expect(api.post).toHaveBeenCalledWith('/me/clinic-invitations/{invitationId}/decline', undefined, expect.anything());
    expect(await screen.findByText(/You have no open invitations/)).toBeTruthy();
  });

  it.each([
    [409, 'INVALID_STATE_TRANSITION', 'The invitation from Santos Clinic 1 is no longer open. If you accepted it earlier, you are already on the team.'],
    [404, 'NOT_FOUND', 'We could not find the invitation from Santos Clinic 1. It may have been withdrawn.'],
  ])('%i: says so and takes it off the list, even when the reload fails', async (status, code, text) => {
    api.getPage.mockResolvedValueOnce(page([invitation('1')])).mockRejectedValue(new TypeError('offline'));
    api.post.mockRejectedValue(new ApiError(status, 'x', {}, code));
    render(<ClinicInvitations />);
    await screen.findByText('Santos Clinic 1');
    fireEvent.click(accept('1'));
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.queryByText('Santos Clinic 1')).toBeNull();
    expect(screen.queryByText(/You accepted/)).toBeNull();
  });

  it('a lost answer claims nothing, reloads, and stays pending until the list has answered', async () => {
    const reread = later<object>();
    api.getPage.mockResolvedValueOnce(page([invitation('1')])).mockReturnValueOnce(reread.promise);
    api.post.mockRejectedValue(new TypeError('lost'));
    render(<ClinicInvitations />);
    await screen.findByText('Santos Clinic 1');
    fireEvent.click(accept('1'));
    expect(await screen.findByText(/We did not get an answer, so we do not know whether the invitation from Santos Clinic 1 was accepted\./)).toBeTruthy();
    expect(accept('1').getAttribute('aria-busy')).toBe('true');
    expect(api.getPage).toHaveBeenCalledTimes(2);
    await act(async () => reread.resolve(page([invitation('1')])));
    expect(accept('1').hasAttribute('disabled')).toBe(false);
    expect(screen.queryByText(/You accepted/)).toBeNull();
  });

  it('shows a failed read with a retry, not an empty list', async () => {
    api.getPage.mockRejectedValueOnce(new ApiError(500, 'x')).mockResolvedValue(page([]));
    render(<ClinicInvitations />);
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(screen.queryByText('Something went wrong on our side. Please try again.')).toBeNull();
    expect(await screen.findByText('You have no open invitations. An invitation can end, or the clinic can withdraw it.')).toBeTruthy();
  });

  it('has a session check run when the server refuses the read', async () => {
    api.getPage.mockRejectedValue(new ApiError(401, 'Set up multi-factor authentication to continue.', {}, 'MFA_REQUIRED'));
    render(<ClinicInvitations />);
    await waitFor(() => expect(session.refresh).toHaveBeenCalled());
  });

  it('offline: says so, blocks answers, and reads again when back online', async () => {
    const online = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(true);
    api.getPage.mockResolvedValue(page([invitation('1')]));
    render(<ClinicInvitations />);
    await screen.findByText('Santos Clinic 1');
    online.mockReturnValue(false);
    act(() => { window.dispatchEvent(new Event('offline')); });
    expect(screen.getByText('You are offline. This may be out of date.')).toBeTruthy();
    expect(accept('1').hasAttribute('disabled')).toBe(true);
    online.mockReturnValue(true);
    await act(async () => { window.dispatchEvent(new Event('online')); });
    expect(accept('1').hasAttribute('disabled')).toBe(false);
    expect(api.getPage).toHaveBeenCalledTimes(2);
    online.mockRestore();
  });

  it('shows more pages, and reads all open ones again after an answer', async () => {
    api.getPage.mockImplementation((_path: string, options: { query: { page: string } }) => Promise.resolve(page([invitation(options.query.page === '2' ? '2' : '1')], 2)));
    api.post.mockRejectedValue(new TypeError('lost'));
    render(<ClinicInvitations />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show more' }));
    await screen.findByText('Santos Clinic 2');
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
    fireEvent.click(accept('2'));
    await waitFor(() => expect(accept('2').hasAttribute('disabled')).toBe(false));
    expect(screen.getByText('Santos Clinic 1')).toBeTruthy();
    expect(screen.getByText('Santos Clinic 2')).toBeTruthy();
    expect(api.getPage).toHaveBeenCalledTimes(5); // one, then both for "Show more", then both after the answer
  });
});
