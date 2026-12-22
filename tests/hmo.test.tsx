import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppointmentView } from '@/components/patient/AppointmentView';
import { BookingFlow } from '@/components/patient/BookingFlow';
import { HmoCards } from '@/components/patient/HmoCards';
import { COVERAGE_TEXT, offersSelfPay, type Coverage } from '@/lib/hmo';
import { afterSignIn } from '@/lib/next';
import { apiQuery, emptyFilters, filtersFromParams, pageUrl } from '@/lib/search';
import { SessionProvider } from '@/lib/session';

const SLOT = '01a1ed01-0000-7000-8000-0000000005a1';
const HMO = '01a1ed01-0000-7000-8000-0000000000b1';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(`slot=${SLOT}`),
}));

const soon = new Date(Date.now() + 2 * 86400_000).toISOString();
const slot = { slot_id: SLOT, starts_at: soon, ends_at: soon, local_date: soon.slice(0, 10), timezone: 'Asia/Manila', clinic_location_id: 'l1', doctor_service_id: 'sv1', service_name: 'Consultation', consultation_type: 'IN_PERSON', doctor_service_mode_id: 'm1' };
const card = { id: 'card1', patient_profile_id: 'p1', hmo: { id: HMO, name: 'Test HMO', listed: true }, submission: null, plan: null, membership_number_masked: '••••4321', member_name: 'Juan Testpatient', relationship_to_principal: null, principal_member_id: null, valid_from: null, valid_until: null as string | null, expired: false, verification_status: 'UNVERIFIED', coverage_requires_manual_confirmation: true };
const coverage: Coverage = { id: 'cov1', status: 'PENDING', loa_required: false, checked_at: null, self_pay_consented: false };
const appointment = { id: 'a1', reference_code: 'MCTEST2345', status: 'CONFIRMED', consultation_type: 'IN_PERSON', starts_at: soon, ends_at: soon, timezone: 'Asia/Manila', patient: { id: 'p1', first_name: 'Juan', last_name: 'Testpatient' }, doctor: { id: 'd1', display_name: 'Dr. Test' }, location: { id: 'l1', name: 'Branch', clinic_id: 'c1', clinic_name: 'Test Clinic' }, service: { id: 'sv1', name: 'Consultation' }, payer_type: 'HMO', fee: { amount: 70000, currency: 'PHP' }, hold_expires_at: null, cancelled_by_party: null, cancellation_reason: null, refund_eligibility: null, needs_rescheduling: false, checked_in_at: null, history: [], reschedule_proposal: null, allowed_actions: ['cancel'], doctor_service_mode_id: 'm1', coverage };

type Reply = [number, object];
const ok = (data: unknown, status = 200): Reply => [status, { success: true, data, meta: {}, message: null }];
let routes: Record<string, Reply>;
let calls: { route: string; body: unknown }[];

beforeEach(() => {
  calls = [];
  routes = {
    'GET /auth/me': ok({ id: 'u1' }),
    'GET /patients/me': ok({ id: 'p1' }),
    'GET /patients/me/dependents': ok([]),
    'GET /patients/me/hmo-memberships': ok([card, { ...card, id: 'card2', membership_number_masked: '••••9999', valid_until: '2020-01-01' }]),
    'GET /doctors/d1/availability': ok([slot]),
    'GET /search/hmos': ok([{ id: HMO, name: 'Test HMO', organization_type: 'HMO' }]),
    [`GET /hmos/${HMO}/plans`]: ok([]),
  };
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init: RequestInit = {}) => {
    const path = new URL(url).pathname.replace('/api/v1', '');
    if (path === '/sanctum/csrf-cookie') return new Response(null, { status: 204 });
    const route = `${init.method ?? 'GET'} ${path}`;
    calls.push({ route, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const [status, body] = routes[route] ?? [404, { success: false, code: 'NOT_FOUND', message: 'Not found.', errors: {} }];
    return Response.json(body, { status });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const press = async (name: string | RegExp) => fireEvent.click(await screen.findByRole('button', { name }));
const sent = (route: string) => calls.filter((c) => c.route === route);
const inSession = (node: React.ReactNode) => render(<SessionProvider>{node}</SessionProvider>);

describe('HMO helpers', () => {
  it('offers paying yourself only after a failed check on a visit that is still on', () => {
    expect(offersSelfPay({ ...coverage, status: 'REJECTED' }, 'CONFIRMED', 70000)).toBe(true);
    expect(offersSelfPay({ ...coverage, status: 'UNAVAILABLE' }, 'CHECKED_IN', 70000)).toBe(true);
    expect(offersSelfPay(coverage, 'CONFIRMED', 70000)).toBe(false);
    expect(offersSelfPay({ ...coverage, status: 'REJECTED' }, 'CANCELLED', 70000)).toBe(false);
    expect(offersSelfPay({ ...coverage, status: 'REJECTED', self_pay_consented: true }, 'CONFIRMED', 70000)).toBe(false);
    expect(offersSelfPay({ ...coverage, status: 'REJECTED' }, 'IN_PROGRESS', 70000)).toBe(true);
    expect(offersSelfPay({ ...coverage, status: 'REJECTED' }, 'INTERRUPTED', 70000)).toBe(true);
    expect(offersSelfPay({ ...coverage, status: 'REJECTED' }, 'CONFIRMED', 0)).toBe(false);
  });

  it('never words an unanswered or failed check as confirmed', () => {
    for (const status of ['NOT_CHECKED', 'PENDING', 'REJECTED', 'UNAVAILABLE', 'EXPIRED'] as const) {
      expect(COVERAGE_TEXT[status].label).not.toMatch(/^confirmed/i);
    }
  });

  it('keeps the HMO filter in the URL and the query, and drops anything that is not an id', () => {
    const filters = filtersFromParams({ hmo: HMO });
    expect(pageUrl(filters)).toBe(`/search?hmo=${HMO}`);
    expect(apiQuery(filters).hmo_id).toBe(HMO);
    expect(filtersFromParams({ hmo: 'x' }).hmo).toBe('');
    expect(apiQuery(emptyFilters).hmo_id).toBeUndefined();
    expect(afterSignIn('?next=/account/hmo-cards')).toBe('/account/hmo-cards');
  });
});

describe('booking with an HMO', () => {
  it('sends the chosen usable card and says coverage is not confirmed', async () => {
    routes['POST /availability/holds'] = ok({ reservation_id: 'r1', slot_id: SLOT, starts_at: soon, ends_at: soon, expires_at: soon }, 201);
    routes['POST /appointments'] = ok(appointment, 201);
    inSession(<BookingFlow doctorId="d1" doctorName="Dr. Test" services={[{ id: 'sv1', name: 'Consultation', minutes: 20, fee: '₱700.00' }]} locations={[{ id: 'l1', label: 'Test Clinic' }]} />);
    await press('Hold this time');
    fireEvent.click(await screen.findByRole('radio', { name: 'Use an HMO card' }));
    const select = await screen.findByRole('combobox', { name: 'HMO card' });
    expect(screen.getByRole('button', { name: 'Book this time' })).toHaveProperty('disabled', true);
    expect(screen.queryByRole('option', { name: /9999/ })).toBeNull();
    // M-1: nothing is booked yet, so nothing may say it is.
    expect(document.body.textContent).not.toContain('Your visit is confirmed');
    expect(screen.getByText(/9999 cannot be used: it has expired/)).toBeTruthy();
    fireEvent.change(select, { target: { value: 'card1' } });
    await press('Book this time');
    await screen.findByRole('heading', { name: 'Appointment confirmed' });
    expect(sent('POST /appointments')[0].body).toEqual({ reservation_id: 'r1', payer_type: 'HMO', hmo_membership_id: 'card1' });
    expect(screen.getByText(/coverage is not confirmed yet/)).toBeTruthy();
  });
});

describe('coverage on the appointment', () => {
  it('words a proposed time on an HMO visit with a fee without calling it free (M-2)', async () => {
    const reschedule_proposal = { id: 'rp1', proposed_by: 'CLINIC', starts_at: soon, ends_at: soon, expires_at: soon, free_cancel_until_if_accepted: null };
    routes['GET /appointments/a1'] = ok({ ...appointment, reschedule_proposal, allowed_actions: ['accept_reschedule', 'decline_reschedule'] });
    inSession(<AppointmentView id="a1" />);
    await screen.findByRole('heading', { name: 'The clinic proposed a new time' });
    expect(screen.getByText(/check your HMO coverage again/)).toBeTruthy();
    expect(document.body.textContent).not.toContain('no fee');
  });

  it('drops the old agreement and tick once a move reopens the check (M-3)', async () => {
    const rejected = { ...coverage, status: 'REJECTED' as const };
    routes['GET /appointments/a1'] = ok({ ...appointment, coverage: rejected });
    routes['POST /hmos/coverage-checks/cov1/self-pay-consent'] = ok({ appointment_id: 'a1' });
    inSession(<AppointmentView id="a1" />);
    fireEvent.click(await screen.findByRole('checkbox', { name: /I agree to pay/ }));
    routes['GET /appointments/a1'] = ok({ ...appointment, coverage: { ...rejected, self_pay_consented: true } });
    await press('Pay the fee myself');
    await screen.findByText('You agreed to pay the fee yourself.');
    // The visit moves: the consent is cleared, then the clinic rejects again. Opening Cancel rereads the visit.
    routes['GET /appointments/a1'] = ok({ ...appointment, starts_at: new Date(Date.parse(soon) + 3600_000).toISOString(), coverage: rejected });
    await press('Cancel appointment');
    expect(await screen.findByRole('checkbox', { name: /I agree to pay/ })).toHaveProperty('checked', false);
    expect(screen.queryByText('You agreed to pay the fee yourself.')).toBeNull();
  });

  it('keeps the agreement on a completed visit, and rewords a refused consent', async () => {
    routes['GET /appointments/a1'] = ok({ ...appointment, status: 'COMPLETED', allowed_actions: [], coverage: { ...coverage, status: 'REJECTED', self_pay_consented: true } });
    inSession(<AppointmentView id="a1" />);
    await screen.findByText(/This visit is over. You agreed to pay ₱700.00 yourself./);
    cleanup();
    routes['GET /appointments/a1'] = ok({ ...appointment, coverage: { ...coverage, status: 'REJECTED' } });
    routes['POST /hmos/coverage-checks/cov1/self-pay-consent'] = [409, { success: false, code: 'INVALID_STATE_TRANSITION', message: 'Please book again.', reason_code: 'coverage_closed', errors: {} }];
    inSession(<AppointmentView id="a1" />);
    fireEvent.click(await screen.findByRole('checkbox', { name: /I agree to pay/ }));
    await press('Pay the fee myself');
    await screen.findByText(/can no longer be changed here/);
    expect(document.body.textContent).not.toContain('book again');
  });

  it('asks for consent before the patient takes on the fee', async () => {
    routes['GET /appointments/a1'] = ok({ ...appointment, coverage: { ...coverage, status: 'REJECTED' } });
    routes['POST /hmos/coverage-checks/cov1/self-pay-consent'] = ok({ appointment_id: 'a1' });
    inSession(<AppointmentView id="a1" />);
    await screen.findByRole('heading', { name: 'HMO coverage: Not covered' });
    await press('Pay the fee myself');
    expect(sent('POST /hmos/coverage-checks/cov1/self-pay-consent')).toHaveLength(0);
    fireEvent.click(screen.getByRole('checkbox', { name: /I agree to pay ₱700.00/ }));
    await press('Pay the fee myself');
    await waitFor(() => expect(sent('POST /hmos/coverage-checks/cov1/self-pay-consent')[0]?.body).toEqual({ consent: true, accepted_fee_amount: 70000 }));
  });

  it('does not call a cancelled visit booked', async () => {
    routes['GET /appointments/a1'] = ok({ ...appointment, status: 'CANCELLED', allowed_actions: [], coverage: { ...coverage, status: 'REJECTED' } });
    inSession(<AppointmentView id="a1" />);
    await screen.findByText(/not booked any more/);
    expect(screen.queryByText(/still booked/)).toBeNull();
  });

  it('offers no consent while the clinic has not answered', async () => {
    routes['GET /appointments/a1'] = ok(appointment);
    inSession(<AppointmentView id="a1" />);
    await screen.findByRole('heading', { name: 'HMO coverage: Not confirmed yet' });
    expect(screen.queryByRole('button', { name: 'Pay the fee myself' })).toBeNull();
  });
});

describe('HMO cards', () => {
  beforeEach(() => {
    routes['GET /patients/me/hmo-memberships'] = ok([card]);
  });

  it('saves a new card', async () => {
    routes['POST /patients/me/hmo-memberships'] = ok(card, 201);
    inSession(<HmoCards />);
    await press('Add a card');
    await press('Save card');
    expect(screen.getByText('Enter the card number.')).toBeTruthy();
    await screen.findByRole('option', { name: 'Test HMO' });
    fireEvent.change(screen.getByRole('combobox', { name: 'HMO' }), { target: { value: HMO } });
    fireEvent.change(screen.getByLabelText('Card number'), { target: { value: 'AB12-4321' } });
    fireEvent.change(screen.getByLabelText('Name on the card'), { target: { value: 'Juan Testpatient' } });
    await press('Save card');
    await screen.findByText('The card was saved.');
    expect(sent('POST /patients/me/hmo-memberships')[0].body).toMatchObject({ patient_profile_id: 'p1', hmo_id: HMO, membership_number: 'AB12-4321', member_name: 'Juan Testpatient' });
  });

  it('puts no card name or number in attributes, which error reports copy from clicks', async () => {
    inSession(<HmoCards />);
    await press(/^Remove/);
    const attributes = [...document.querySelectorAll('*')].flatMap((el) => ['aria-label', 'title', 'name', 'alt'].map((n) => el.getAttribute(n) ?? ''));
    expect(attributes.filter((v) => /4321|Test HMO/.test(v))).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Remove/ }));
  });

  it('sends only what changed, and removes after a second press', async () => {
    routes['PATCH /patients/me/hmo-memberships/card1'] = ok(card);
    routes['DELETE /patients/me/hmo-memberships/card1'] = ok('');
    inSession(<HmoCards />);
    await press(/^Edit/);
    fireEvent.change(screen.getByLabelText('Name on the card'), { target: { value: 'Juan P Testpatient' } });
    await press('Save card');
    await screen.findByText('The card was saved.');
    expect(sent('PATCH /patients/me/hmo-memberships/card1')[0].body).toEqual({ member_name: 'Juan P Testpatient' });
    await press(/^Remove/);
    expect(sent('DELETE /patients/me/hmo-memberships/card1')).toHaveLength(0);
    await press('Yes, remove it');
    await screen.findByText('The card was removed.');
  });
});
