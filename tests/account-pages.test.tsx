import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeleteAccount } from '@/components/patient/DeleteAccount';
import { DeviceList } from '@/components/patient/DeviceList';
import { FamilyMembers } from '@/components/patient/FamilyMembers';
import { PhoneAlerts } from '@/components/patient/PhoneAlerts';
import { ProfileForm } from '@/components/patient/ProfileForm';
import { afterSignIn } from '@/lib/next';
import { aProfile, type Data, type Schema } from './contract';

type Profile = Data<'/patients/me'>;
type Devices = Data<'/auth/devices'>;
type Preferences = Data<'/notifications/preferences'>;
type Dependent = Schema<'DependentResource'>;
type Removed = Data<'/patients/me/dependents/{dependentId}', 'delete'>;

const session = vi.hoisted(() => ({ account: { id: 'u1', roles: ['PATIENT'] }, refresh: vi.fn(), endSession: vi.fn() }));
vi.mock('@/lib/session', () => ({ useSession: () => session, REQUEST_TIMEOUT_MS: 10_000 }));

type Reply = [number, object] | 'network';
const ok = <T = never,>(data: NoInfer<T>, status = 200): Reply => [status, { success: true, data, meta: {}, message: null }];
const refuse = (status: number, message: string, errors: Record<string, string[]> = {}): Reply => [status, { success: false, code: 'ERROR', message, errors }];

let routes: Record<string, Reply[]>;
let calls: { route: string; key: string | undefined; body: unknown }[];

beforeEach(() => {
  calls = [];
  routes = {};
  vi.clearAllMocks();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname.replace('/api/v1', '');
    if (path === '/sanctum/csrf-cookie') return new Response(null, { status: 204 });
    const route = `${init.method ?? 'GET'} ${path}`;
    calls.push({ route, key: (init.headers as Record<string, string>)?.['Idempotency-Key'], body: init.body ? JSON.parse(String(init.body)) : undefined });
    const queue = routes[route] ?? [refuse(404, 'Not found.')];
    const reply = queue.length > 1 ? queue.shift()! : queue[0];
    if (reply === 'network') throw new TypeError('offline');
    return Response.json(reply[1], { status: reply[0] });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const sent = (route: string) => calls.filter((c) => c.route === route);
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = async (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const show = async (node: React.ReactNode) => act(async () => { render(node); });

const profile = aProfile({ date_of_birth: '1990-05-17', sex: 'UNKNOWN' });

describe('edit profile', () => {
  it('sends the changed details and leaves what the form cannot show', async () => {
    routes['GET /patients/me'] = [ok<Profile>(profile)];
    routes['PATCH /patients/me'] = [ok<Profile>({ ...profile, first_name: 'Juanito' })];
    await show(<ProfileForm />);
    type('First name', 'Juanito');
    await press('Save changes');
    // Only what was changed, so an edit made on the phone meanwhile is not overwritten.
    expect(sent('PATCH /patients/me')[0].body).toEqual({ first_name: 'Juanito' });
    expect(screen.getByText('Your details were saved.')).toBeTruthy();
    expect(session.refresh).toHaveBeenCalled();
  });

  it('asks for the rest of a half-filled contact or address before sending', async () => {
    routes['GET /patients/me'] = [ok<Profile>(profile)];
    await show(<ProfileForm />);
    type('Contact name', 'Maria');
    type('City or municipality', 'Makati');
    await press('Save changes');
    expect(screen.getByText('Enter a valid Philippine mobile number (09XX XXX XXXX).')).toBeTruthy();
    expect(screen.getByText('Enter the house number and street, or clear the whole address.')).toBeTruthy();
    expect(sent('PATCH /patients/me')).toHaveLength(0);
  });

  it('shows the server’s field message, and says when the account has no profile', async () => {
    routes['GET /patients/me'] = [ok<Profile>(profile)];
    routes['PATCH /patients/me'] = [refuse(422, 'Validation failed', { 'address.postal_code': ['Enter a 4-digit postal code.'] })];
    await show(<ProfileForm />);
    await press('Save changes');
    expect(screen.getByLabelText('Postal code (optional)').getAttribute('aria-invalid')).toBe('true');
    cleanup();
    routes = {};
    await show(<ProfileForm />);
    expect(screen.getByRole('alert').textContent).toContain('no patient profile');
  });
});

const device = (id: string, extra: Partial<Schema<'DeviceResource'>> = {}): Schema<'DeviceResource'> => ({ id, platform: 'ANDROID', device_name: `Phone ${id}`, app_version: null, last_seen_at: '2026-12-20T01:00:00Z', created_at: null, current: false, ...extra });

describe('signed-in devices', () => {
  it('signs a device out only after a confirmation, and never offers it for this one', async () => {
    routes['GET /auth/devices'] = [ok<Devices>([device('d1'), device('d2', { current: true, platform: 'WEB', device_name: null })]), ok<Devices>([])];
    routes['DELETE /auth/devices/d1'] = [ok<Data<'/auth/devices/{deviceId}', 'delete'>>({})];
    await show(<DeviceList />);
    expect(screen.getByText('This browser')).toBeTruthy();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    await press(/^Sign out this device/);
    expect(sent('DELETE /auth/devices/d1')).toHaveLength(0);
    await press('Yes, sign it out');
    expect(sent('DELETE /auth/devices/d1')).toHaveLength(1);
    expect(screen.getByText('That device was signed out.')).toBeTruthy();
    expect(screen.getByText('No signed-in devices are listed.')).toBeTruthy();
  });

  it('checks the session when refused, and offers a retry', async () => {
    routes['GET /auth/devices'] = [refuse(401, 'Unauthenticated.'), ok<Devices>([device('d1')])];
    await show(<DeviceList />);
    expect(session.refresh).toHaveBeenCalled();
    await press('Try again');
    expect(screen.getByText('Phone d1')).toBeTruthy();
  });
});

describe('phone alerts', () => {
  const push: Preferences['push'] = { walk_in_doctor_checked_out: true, walk_in_cancelled: true, walk_in_transferred: true };

  it('sends every group, and says it saved', async () => {
    routes['GET /notifications/preferences'] = [ok<Preferences>({ push })];
    routes['PUT /notifications/preferences'] = [ok<Preferences>({ push: { ...push, walk_in_cancelled: false } })];
    await show(<PhoneAlerts />);
    await act(async () => { fireEvent.click(screen.getByLabelText('Your walk-in place was cancelled')); });
    await press('Save settings');
    expect(sent('PUT /notifications/preferences')[0].body).toEqual({ push: { ...push, walk_in_cancelled: false } });
    expect(screen.getByText('Your settings were saved.')).toBeTruthy();
  });
});

describe('delete account', () => {
  const PATH = 'POST /auth/account/deletion-request';
  const submit = async () => {
    fireEvent.click(screen.getByLabelText(/I understand/));
    type('Password', 'synthetic-pass-1');
    await press('Delete my account');
  };

  it('sends nothing without the confirmation and the password', async () => {
    await show(<DeleteAccount />);
    await press('Delete my account');
    expect(screen.getByText('Enter your password.')).toBeTruthy();
    expect(calls).toHaveLength(0);
  });

  it('ends the session with the date once the server accepts', async () => {
    routes[PATH] = [ok<Data<'/auth/account/deletion-request', 'post'>>({ deletion_scheduled_for: '2027-01-22T00:00:00Z' }, 202)];
    await show(<DeleteAccount />);
    await submit();
    expect(sent(PATH)[0].body).toEqual({ current_password: 'synthetic-pass-1', receipt: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    expect(session.endSession).toHaveBeenCalledWith(expect.stringContaining('Jan 22, 2027'));
  });

  it('shows a wrong password and a staff refusal without signing out', async () => {
    routes[PATH] = [refuse(422, 'x', { current_password: ['The password is incorrect.'] }), refuse(422, 'x', { account: ['Ask an administrator to close it.'] })];
    await show(<DeleteAccount />);
    await submit();
    expect(screen.getByText('The password is incorrect.')).toBeTruthy();
    await press('Delete my account');
    expect(screen.getByRole('alert').textContent).toBe('Ask an administrator to close it.');
    expect(session.endSession).not.toHaveBeenCalled();
  });

  it('does not claim either way after a lost answer, and checks the session', async () => {
    routes[PATH] = ['network'];
    await show(<DeleteAccount />);
    await submit();
    expect(screen.getByRole('alert').textContent).toContain('could not confirm');
    expect(session.refresh).toHaveBeenCalled();
  });
});

const child: Dependent = { id: 'k1', first_name: 'Ana', middle_name: null, last_name: 'Testpatient', date_of_birth: '2018-05-17', sex: null, relationship: 'CHILD', authorized_at: null };
const LIST = 'GET /patients/me/dependents';
const ADD = 'POST /patients/me/dependents';

const fill = () => {
  type('First name', 'Ana');
  type('Last name', 'Testpatient');
  type('Date of birth', '2018-05-17');
  type('Relationship to you', 'CHILD');
};

describe('family members', () => {
  it('will not add without the guardian confirmation', async () => {
    routes[LIST] = [ok<Dependent[]>([])];
    await show(<FamilyMembers />);
    expect(screen.getByText('You have not added any family members yet.')).toBeTruthy();
    await press('Add a family member');
    fill();
    await press('Add family member');
    expect(screen.getByText('Confirm that you are authorised to manage this person’s health information.')).toBeTruthy();
    expect(sent(ADD)).toHaveLength(0);
  });

  it('retries a lost add with the same key and the same values', async () => {
    routes[LIST] = [ok<Dependent[]>([]), ok<Dependent[]>([]), ok<Dependent[]>([child])];
    routes[ADD] = ['network', ok<Dependent>(child, 201)];
    await show(<FamilyMembers />);
    await press('Add a family member');
    fill();
    fireEvent.click(screen.getByLabelText(/I am this person/));
    await press('Add family member');
    expect(screen.getByRole('alert').textContent).toContain('will not add them twice');
    expect((screen.getByLabelText('First name') as HTMLInputElement).disabled).toBe(true);
    await press('Try again');
    const [first, second] = sent(ADD);
    expect(second.key).toBe(first.key);
    expect(second.body).toEqual(first.body);
    expect(first.body).toMatchObject({ guardian_attestation: true, guardian_attestation_version: 'draft-2026-11' });
    expect(screen.getByText('Ana Testpatient was added.')).toBeTruthy();
  });

  it('edits and removes, each only on request', async () => {
    routes[LIST] = [ok<Dependent[]>([child])];
    routes['PATCH /patients/me/dependents/k1'] = [ok<Dependent>(child)];
    routes['DELETE /patients/me/dependents/k1'] = [ok<Removed>({})];
    await show(<FamilyMembers />);
    await press(/^Edit ?Ana Testpatient$/);
    type('First name', 'Anna');
    await press('Save changes');
    expect(sent('PATCH /patients/me/dependents/k1')[0].body).toEqual({ first_name: 'Anna', middle_name: null, last_name: 'Testpatient', date_of_birth: '2018-05-17', relationship: 'CHILD' });
    await press(/^Remove ?Ana Testpatient$/);
    expect(sent('DELETE /patients/me/dependents/k1')).toHaveLength(0);
    await press('Yes, remove');
    expect(sent('DELETE /patients/me/dependents/k1')).toHaveLength(1);
  });
});

describe('return after sign-in', () => {
  it('goes back to each account page, and nowhere else', () => {
    for (const page of ['family', 'profile', 'devices', 'phone-alerts', 'delete', 'notifications', 'hmo-cards', 'appointments']) expect(afterSignIn(`?next=/account/${page}`)).toBe(`/account/${page}`);
    expect(afterSignIn('?next=//evil.example.test')).toBe('/account');
    expect(afterSignIn('?next=/account/deletex')).toBe('/account');
  });
});

const bea: Dependent = { id: 'k1', first_name: 'Ana', middle_name: null, last_name: 'Testpatient', date_of_birth: '2018-05-17', sex: null, relationship: 'CHILD', authorized_at: '2026-12-01T00:00:00Z' };
const fillBea = () => {
  type('First name', 'Bea');
  type('Last name', 'Testpatient');
  type('Date of birth', '2019-01-01');
  type('Relationship to you', 'CHILD');
  fireEvent.click(screen.getByRole('checkbox'));
};

describe('review-6w7', () => {
  it('keeps the family form and its retry key when the add and the list both fail (m-3)', async () => {
    routes['GET /patients/me/dependents'] = [ok<Dependent[]>([]), 'network'];
    routes['POST /patients/me/dependents'] = ['network', ok<Dependent>(bea, 201)];
    await show(<FamilyMembers />);
    await press('Add a family member');
    fillBea();
    await press('Add family member');
    expect((screen.getByLabelText('First name') as HTMLInputElement).value).toBe('Bea');
    await press('Try again');
    const [first, second] = sent('POST /patients/me/dependents');
    expect(second.key).toBe(first.key);
  });

  it('refuses a birth date in the future without sending (m-5)', async () => {
    routes['GET /patients/me/dependents'] = [ok<Dependent[]>([])];
    await show(<FamilyMembers />);
    await press('Add a family member');
    fillBea();
    type('Date of birth', '2999-01-01');
    await press('Add family member');
    expect(screen.getByText('The date of birth cannot be in the future.')).toBeTruthy();
    expect(sent('POST /patients/me/dependents')).toHaveLength(0);
  });

  it('says when removing a family member fails, and returns the keyboard to the page (m-5, n-3)', async () => {
    routes['GET /patients/me/dependents'] = [ok<Dependent[]>([bea])];
    routes['DELETE /patients/me/dependents/k1'] = [refuse(422, 'They cannot be removed yet.')];
    await show(<FamilyMembers />);
    await press(/^Remove/);
    await press('Yes, remove');
    expect(screen.getByRole('alert').textContent).toContain('They cannot be removed yet.');
    await press('Keep');
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
  });

  it('does not send a deletion without the tick, even with the password (m-5)', async () => {
    await show(<DeleteAccount />);
    type('Password', 'synthetic-pass-1');
    await press('Delete my account');
    expect(sent('POST /auth/account/deletion-request')).toHaveLength(0);
    expect(screen.getByRole('link', { name: 'Cancel upcoming visits' })).toBeTruthy();
  });

  it('asks for the birth date instead of saying a cleared one was saved (n-1)', async () => {
    routes['GET /patients/me'] = [ok<Profile>(profile)];
    await show(<ProfileForm />);
    type('Date of birth', '');
    await press('Save changes');
    expect(screen.getByText('Enter your date of birth.')).toBeTruthy();
    expect(sent('PATCH /patients/me')).toHaveLength(0);
  });
});
