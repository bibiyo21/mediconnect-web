import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppointmentView } from '@/components/patient/AppointmentView';
import { BookingFlow } from '@/components/patient/BookingFlow';
import { HmoCards } from '@/components/patient/HmoCards';
import { cardBlocked, type Membership, COVERAGE_TEXT, moveNote, offersSelfPay, type Coverage } from '@/lib/hmo';
import { afterSignIn } from '@/lib/next';
import { apiQuery, emptyFilters, filtersFromParams, pageUrl } from '@/lib/search';
import { SessionProvider } from '@/lib/session';
import { aProfile, anAccount, type Card, type Data, type Schema } from './contract';

type Detail = Data<'/appointments/{id}'>;
type Times = Data<'/doctors/{doctorId}/availability'>;
type Held = Data<'/availability/holds', 'post'>;
type Booked = Data<'/appointments', 'post'>;
type Moved = Data<'/appointments/{id}/reschedule', 'post'>;
type Agreed = Data<'/hmos/coverage-checks/{id}/self-pay-consent', 'post'>;
type Dependents = Data<'/patients/me/dependents'>;
type Saved = Card;
type Matched = Data<'/hmos/match', 'post'>;
type Submitted = Data<'/hmos/submissions', 'post'>;
type Found = Data<'/search/hmos'>;
const normalized = { name: 'new care', match_key: 'newcare' };
type Released = Data<'/availability/holds/{reservationId}', 'delete'>;

const SLOT = '01a1ed01-0000-7000-8000-0000000005a1';
const HMO = '01a1ed01-0000-7000-8000-0000000000b1';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(`slot=${SLOT}`),
}));

const candidate: Matched['candidates'][number] = { hmo_id: HMO, name: 'Test HMO', level: 1, score: 100, band: 'EXACT', reason: 'Same name', regulator_not_listed: false };

const soon = new Date(Date.now() + 2 * 86400_000).toISOString();
const slot: Schema<'AvailabilitySlotResource'> = { slot_id: SLOT, starts_at: soon, ends_at: soon, local_date: soon.slice(0, 10), timezone: 'Asia/Manila', clinic_location_id: 'l1', doctor_service_id: 'sv1', service_name: 'Consultation', consultation_type: 'IN_PERSON', doctor_service_mode_id: 'm1' };
const card: Card = { id: 'card1', patient_profile_id: 'p1', hmo: { id: HMO, name: 'Test HMO', listed: true, regulator_not_listed: false }, submission: null, plan: null, membership_number_masked: '••••4321', member_name: 'Juan Testpatient', relationship_to_principal: null, principal_member_id: null, valid_from: null, valid_until: null, expired: false, verification_status: 'UNVERIFIED', coverage_requires_manual_confirmation: true };
const coverage: Coverage = { id: 'cov1', status: 'PENDING', loa_required: false, checked_at: null, self_pay_consented: false, blocking_reason: null };
const appointment: Detail = { id: 'a1', reference_code: 'MCTEST2345', status: 'CONFIRMED', consultation_type: 'IN_PERSON', starts_at: soon, ends_at: soon, timezone: 'Asia/Manila', patient: { id: 'p1', first_name: 'Juan', last_name: 'Testpatient' }, doctor: { id: 'd1', display_name: 'Dr. Test' }, location: { id: 'l1', name: 'Branch', clinic_id: 'c1', clinic_name: 'Test Clinic' }, service: { id: 'sv1', name: 'Consultation' }, payer_type: 'HMO', fee: { amount: 70000, currency: 'PHP' }, hold_expires_at: null, cancelled_by_party: null, cancellation_reason: null, refund_eligibility: null, needs_rescheduling: false, checked_in_at: null, history: [], reschedule_proposal: null, has_open_reschedule_proposal: false, reservation_fee_waived_by_clinic: false, clinic_payment: null, allowed_actions: ['cancel'], doctor_service_mode_id: 'm1', coverage };

type Reply = [number, object];
const ok = <T = never,>(data: NoInfer<T>, status = 200): Reply => [status, { success: true, data, meta: {}, message: null }];
let routes: Record<string, Reply>;
let calls: { route: string; body: unknown }[];

beforeEach(() => {
  calls = [];
  routes = {
    'GET /auth/me': ok<Data<'/auth/me'>>(anAccount()),
    'GET /patients/me': ok<Data<'/patients/me'>>(aProfile()),
    'GET /patients/me/dependents': ok<Dependents>([]),
    'GET /patients/me/hmo-memberships': ok<Card[]>([card, { ...card, id: 'card2', membership_number_masked: '••••9999', valid_until: '2020-01-01' }]),
    'GET /doctors/d1/availability': ok<Times>([slot]),
    'GET /search/hmos': ok<Found>([{ id: HMO, name: 'Test HMO', organization_type: 'HMO', regulator_not_listed: false }]),
    [`GET /hmos/${HMO}/plans`]: ok<Data<'/hmos/{id}/plans'>>([]),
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

  it('says a move keeps an agreement to pay, and reopens the check without one (gate M-2)', () => {
    expect(moveNote(true)).toBe('Your agreement to pay the fee yourself stays in place. The clinic is not asked about your HMO again.');
    expect(moveNote(false)).toContain('check your HMO coverage again');
    expect(moveNote(false)).not.toContain('agreement');
  });

  it('calls only a rejected name "not on our list" (gate m-11)', () => {
    const unlisted = (status: string, pending_review: boolean) => cardBlocked({ ...card, hmo: null, submission: { id: 's', submitted_name: 'New Care', status, pending_review } } satisfies Card as Membership, '2027-01-01');
    expect(unlisted('PENDING_REVIEW', true)).toBe('its HMO is not on our list yet');
    expect(unlisted('REJECTED', false)).toBe('its HMO is not on our list');
    expect(unlisted('RESOLVED_TO_EXISTING', false)).toBe('it is already saved under the listed HMO');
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
    routes['POST /availability/holds'] = ok<Held>({ reservation_id: 'r1', slot_id: SLOT, starts_at: soon, ends_at: soon, expires_at: soon }, 201);
    routes['POST /appointments'] = ok<Booked>(appointment, 201);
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
    const reschedule_proposal: NonNullable<Detail['reschedule_proposal']> = { id: 'rp1', proposed_by: 'CLINIC', starts_at: soon, ends_at: soon, expires_at: soon, free_cancel_until_if_accepted: null };
    routes['GET /appointments/a1'] = ok<Detail>({ ...appointment, reschedule_proposal, allowed_actions: ['accept_reschedule', 'decline_reschedule'] });
    inSession(<AppointmentView id="a1" />);
    await screen.findByRole('heading', { name: 'The clinic proposed a new time' });
    expect(screen.getByText(/check your HMO coverage again/)).toBeTruthy();
    expect(document.body.textContent).not.toContain('no fee');
  });

  it('drops the old agreement and tick once a move reopens the check (M-3)', async () => {
    const rejected = { ...coverage, status: 'REJECTED' as const };
    routes['GET /appointments/a1'] = ok<Detail>({ ...appointment, coverage: rejected });
    routes['POST /hmos/coverage-checks/cov1/self-pay-consent'] = ok<Agreed>({ appointment_id: 'a1' });
    inSession(<AppointmentView id="a1" />);
    fireEvent.click(await screen.findByRole('checkbox', { name: /I agree to pay/ }));
    routes['GET /appointments/a1'] = ok<Detail>({ ...appointment, coverage: { ...rejected, self_pay_consented: true } });
    await press('Pay the fee myself');
    await screen.findByText('You agreed to pay the fee yourself.');
    // The visit moves: the consent is cleared, then the clinic rejects again. Opening Cancel rereads the visit.
    routes['GET /appointments/a1'] = ok<Detail>({ ...appointment, starts_at: new Date(Date.parse(soon) + 3600_000).toISOString(), coverage: rejected });
    await press('Cancel appointment');
    expect(await screen.findByRole('checkbox', { name: /I agree to pay/ })).toHaveProperty('checked', false);
    expect(screen.queryByText('You agreed to pay the fee yourself.')).toBeNull();
  });

  it('shows what the clinic recorded as paid, as its record and not a receipt', async () => {
    const paid = (amount_collected: number) => ok<Detail>({ ...appointment, status: 'COMPLETED', allowed_actions: [], coverage: { ...coverage, status: 'REJECTED', self_pay_consented: true }, clinic_payment: { amount_collected, currency: 'PHP', recorded_at: '2026-12-22T03:00:00Z' } });
    routes['GET /appointments/a1'] = paid(52000);
    inSession(<AppointmentView id="a1" />);
    await screen.findByText('The clinic recorded on Tue, Dec 22, 2026 that you paid ₱520.00. Not right? Contact the clinic or support. This is not an official receipt.');
    cleanup();
    routes['GET /appointments/a1'] = paid(0);
    inSession(<AppointmentView id="a1" />);
    await screen.findByText(/collected no payment from you/);
    expect(screen.queryByText(/you paid Free/)).toBeNull();
  });

  it('keeps the agreement on a completed visit, and rewords a refused consent', async () => {
    routes['GET /appointments/a1'] = ok<Detail>({ ...appointment, status: 'COMPLETED', allowed_actions: [], coverage: { ...coverage, status: 'REJECTED', self_pay_consented: true } });
    inSession(<AppointmentView id="a1" />);
    await screen.findByText(/This visit is over. You agreed to pay ₱700.00 yourself./);
    cleanup();
    routes['GET /appointments/a1'] = ok<Detail>({ ...appointment, coverage: { ...coverage, status: 'REJECTED' } });
    routes['POST /hmos/coverage-checks/cov1/self-pay-consent'] = [409, { success: false, code: 'INVALID_STATE_TRANSITION', message: 'Please book again.', reason_code: 'coverage_closed', errors: {} }];
    inSession(<AppointmentView id="a1" />);
    fireEvent.click(await screen.findByRole('checkbox', { name: /I agree to pay/ }));
    await press('Pay the fee myself');
    await screen.findByText(/can no longer be changed here/);
    expect(document.body.textContent).not.toContain('book again');
  });

  it('asks for consent before the patient takes on the fee', async () => {
    routes['GET /appointments/a1'] = ok<Detail>({ ...appointment, coverage: { ...coverage, status: 'REJECTED' } });
    routes['POST /hmos/coverage-checks/cov1/self-pay-consent'] = ok<Agreed>({ appointment_id: 'a1' });
    inSession(<AppointmentView id="a1" />);
    await screen.findByRole('heading', { name: 'HMO coverage: Not covered' });
    await press('Pay the fee myself');
    expect(sent('POST /hmos/coverage-checks/cov1/self-pay-consent')).toHaveLength(0);
    fireEvent.click(screen.getByRole('checkbox', { name: /I agree to pay ₱700.00/ }));
    await press('Pay the fee myself');
    await waitFor(() => expect(sent('POST /hmos/coverage-checks/cov1/self-pay-consent')[0]?.body).toEqual({ consent: true, accepted_fee_amount: 70000 }));
  });

  it('does not call a cancelled visit booked', async () => {
    routes['GET /appointments/a1'] = ok<Detail>({ ...appointment, status: 'CANCELLED', allowed_actions: [], coverage: { ...coverage, status: 'REJECTED' } });
    inSession(<AppointmentView id="a1" />);
    await screen.findByText(/not booked any more/);
    expect(screen.queryByText(/still booked/)).toBeNull();
  });

  it('offers no consent while the clinic has not answered', async () => {
    routes['GET /appointments/a1'] = ok<Detail>(appointment);
    inSession(<AppointmentView id="a1" />);
    await screen.findByRole('heading', { name: 'HMO coverage: Not confirmed yet' });
    expect(screen.queryByRole('button', { name: 'Pay the fee myself' })).toBeNull();
  });
});

describe('HMO cards', () => {
  beforeEach(() => {
    routes['GET /patients/me/hmo-memberships'] = ok<Card[]>([card]);
  });

  it('saves a new card', async () => {
    routes['POST /patients/me/hmo-memberships'] = ok<Saved>(card, 201);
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
    routes['PATCH /patients/me/hmo-memberships/card1'] = ok<Card>(card);
    routes['DELETE /patients/me/hmo-memberships/card1'] = ok<Data<'/patients/me/hmo-memberships/{id}', 'delete'>>({});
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

describe('HMO cards: unlisted HMO and principal member', () => {
  const create = 'POST /patients/me/hmo-memberships';
  const submit = 'POST /hmos/submissions';
  const match = 'POST /hmos/match';
  const fill = () => {
    fireEvent.change(screen.getByLabelText('Card number'), { target: { value: 'AB12-4321' } });
    fireEvent.change(screen.getByLabelText('Name on the card'), { target: { value: 'Juan Testpatient' } });
  };
  const sendName = async (name: string) => {
    await press('Add a card');
    await press('My HMO is not listed');
    fireEvent.change(screen.getByLabelText('HMO name, as written on your card'), { target: { value: name } });
    await press('Send for review');
  };

  it('sends an unlisted name for review and saves the card against it, never as accredited', async () => {
    const submission: Schema<'HmoSubmissionResource'> = { id: 'sub1', name: 'New Care', status: 'PENDING_REVIEW', resolved_hmo: null, created_at: soon };
    routes[match] = ok<Matched>({ normalized, outcome: 'NO_MATCH', candidates: [] });
    routes[submit] = ok<Submitted>({ outcome: 'SUBMITTED', created: true, hmo: null, submission, candidates: [] }, 201);
    routes[create] = ok<Saved>(card, 201);
    inSession(<HmoCards />);
    await sendName('New Care');
    await screen.findByText(/We sent “New Care” for review. It is not a listed or accredited HMO./);
    fill();
    await press('Save card');
    await screen.findByText('The card was saved.');
    expect(sent(submit)[0].body).toEqual({ input: 'New Care' });
    expect(sent(create)[0].body).toMatchObject({ hmo_submission_id: 'sub1' });
    expect(sent(create)[0].body).not.toHaveProperty('hmo_id');
  });

  it('chooses the listed HMO when the server matches the name', async () => {
    routes['GET /search/hmos'] = ok<Found>([]);
    routes[match] = ok<Matched>({ normalized, outcome: 'EXACT', candidates: [candidate] });
    routes[create] = ok<Saved>(card, 201);
    inSession(<HmoCards />);
    await sendName('Test HMO');
    await screen.findByText('Test HMO is on our list, so we chose it for you.');
    expect(screen.getByRole('option', { name: 'Test HMO' })).toBeTruthy();
    fill();
    await press('Save card');
    await screen.findByText('The card was saved.');
    expect(sent(create)[0].body).toMatchObject({ hmo_id: HMO });
    expect(sent(submit)).toHaveLength(0);
  });

  it('asks about a similar listed name before sending anything (gate m-10, n-2)', async () => {
    routes[match] = ok<Matched>({ normalized, outcome: 'CANDIDATES', candidates: [{ ...candidate, level: 3, band: 'STRONG' }] });
    routes[submit] = ok<Submitted>({ outcome: 'SUBMITTED', created: true, hmo: null, submission: { id: 'sub1', name: 'New Care', status: 'PENDING_REVIEW', resolved_hmo: null, created_at: soon }, candidates: [] }, 201);
    inSession(<HmoCards />);
    await sendName('Tset HMO');
    await screen.findByText('Did you mean one of these listed HMOs?');
    expect(sent(submit)).toHaveLength(0);
    await press('Use Test HMO');
    await screen.findByText('Test HMO is on our list, so we chose it for you.');
    expect(sent(submit)).toHaveLength(0);
    fireEvent.change(screen.getByRole('combobox', { name: 'HMO' }), { target: { value: '' } });
    expect(screen.queryByText(/so we chose it for you/)).toBeNull();
    await press('My HMO is not listed');
    await press('Send for review');
    await press('None of these, send for review');
    await screen.findByText(/for review. It is not a listed or accredited HMO./);
    expect(sent(submit)).toHaveLength(1);
  });

  it('shows a pending or rejected name as unusable', async () => {
    const submission: NonNullable<Card['submission']> = { id: 'sub1', submitted_name: 'New Care', status: 'PENDING_REVIEW', pending_review: true };
    routes['GET /patients/me/hmo-memberships'] = ok<Card[]>([
      { ...card, hmo: null, submission },
      { ...card, id: 'card3', hmo: null, submission: { ...submission, id: 'sub2', status: 'REJECTED', pending_review: false } },
    ]);
    inSession(<HmoCards />);
    await screen.findByText(/being reviewed. It is not a listed or accredited HMO/);
    expect(screen.getByText(/This HMO name is not on our list/)).toBeTruthy();
  });

  it('saves a dependent’s card with the relationship and the principal member’s card', async () => {
    routes['GET /patients/me/dependents'] = ok<Dependents>([{ id: 'dep1', first_name: 'Ana', middle_name: null, last_name: 'Testpatient', date_of_birth: null, sex: null, relationship: 'CHILD', authorized_at: null }]);
    routes['GET /patients/me/hmo-memberships'] = ok<Card[]>([card, { ...card, id: 'card5', patient_profile_id: 'dep1', membership_number_masked: '••••5555' }]);
    routes[create] = ok<Saved>(card, 201);
    inSession(<HmoCards />);
    await screen.findByText('(for Ana Testpatient)');
    await press('Add a card');
    fireEvent.change(screen.getByRole('combobox', { name: 'Whose card is it?' }), { target: { value: 'dep1' } });
    await screen.findByRole('option', { name: 'Test HMO' });
    fireEvent.change(screen.getByRole('combobox', { name: 'HMO' }), { target: { value: HMO } });
    expect(screen.queryByRole('combobox', { name: /Principal member/ })).toBeNull();
    fireEvent.change(screen.getByRole('combobox', { name: /Relationship/ }), { target: { value: 'CHILD' } });
    fireEvent.change(screen.getByRole('combobox', { name: /Principal member/ }), { target: { value: 'card1' } });
    fill();
    await press('Save card');
    await screen.findByText('The card was saved.');
    expect(sent(create)[0].body).toMatchObject({ patient_profile_id: 'dep1', relationship_to_principal: 'CHILD', principal_member_id: 'card1' });
  });

  it('clears the principal card when the relationship becomes "principal member"', async () => {
    const other = { ...card, id: 'card2', membership_number_masked: '••••9999' };
    routes['GET /patients/me/hmo-memberships'] = ok<Card[]>([{ ...card, relationship_to_principal: 'SPOUSE', principal_member_id: 'card2' }, other]);
    routes['PATCH /patients/me/hmo-memberships/card1'] = ok<Card>(card);
    inSession(<HmoCards />);
    fireEvent.click((await screen.findAllByRole('button', { name: /^Edit/ }))[0]);
    fireEvent.change(screen.getByRole('combobox', { name: /Relationship/ }), { target: { value: 'SELF' } });
    await press('Save card');
    await screen.findByText('The card was saved.');
    expect(sent('PATCH /patients/me/hmo-memberships/card1')[0].body).toEqual({ relationship_to_principal: 'SELF', principal_member_id: null });
  });
});

describe('HMO booking edge cases', () => {
  const flow = () => inSession(<BookingFlow doctorId="d1" doctorName="Dr. Test" services={[{ id: 'sv1', name: 'Consultation', minutes: 20, fee: '₱700.00' }]} locations={[{ id: 'l1', label: 'Test Clinic' }]} />);
  const hold = () => ok<Held>({ reservation_id: 'r1', slot_id: SLOT, starts_at: soon, ends_at: soon, expires_at: soon }, 201);

  it('shows why an HMO booking is refused and books nothing', async () => {
    routes['POST /availability/holds'] = hold();
    routes['POST /appointments'] = [422, { success: false, code: 'VALIDATION_ERROR', message: 'This clinic cannot take that HMO.', errors: {} }];
    flow();
    await press('Hold this time');
    fireEvent.click(await screen.findByRole('radio', { name: 'Use an HMO card' }));
    fireEvent.change(await screen.findByRole('combobox', { name: 'HMO card' }), { target: { value: 'card1' } });
    await press('Book this time');
    await screen.findByText('This clinic cannot take that HMO.');
    expect(screen.queryByRole('heading', { name: 'Appointment confirmed' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Book this time' })).toHaveProperty('disabled', false);
  });

  it('asks for the dependent’s cards when the time is for a dependent', async () => {
    routes['GET /patients/me/dependents'] = ok<Dependents>([{ id: 'dep1', first_name: 'Ana', middle_name: null, last_name: 'Testpatient', date_of_birth: null, sex: null, relationship: 'CHILD', authorized_at: null }]);
    routes['POST /availability/holds'] = hold();
    const seen: string[] = [];
    const inner = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn((url: string | URL, init?: RequestInit) => { seen.push(String(url)); return inner(url, init); }));
    flow();
    await screen.findByRole('option', { name: /Ana/ });
    fireEvent.change(screen.getByRole('combobox', { name: /patient|Who/i }), { target: { value: 'dep1' } });
    await press('Hold this time');
    fireEvent.click(await screen.findByRole('radio', { name: 'Use an HMO card' }));
    await screen.findByRole('combobox', { name: 'HMO card' });
    expect(seen.find((u) => u.includes('hmo-memberships'))).toContain('patient_profile_id=dep1');
  });

  it('shows why coverage cannot be confirmed on the appointment (gate m-3)', async () => {
    routes['GET /appointments/a1'] = ok<Detail>({ ...appointment, coverage: { ...coverage, blocking_reason: { code: 'membership_not_valid_on_date', message: 'The HMO card is not valid on the date of the visit.' } } });
    inSession(<AppointmentView id="a1" />);
    expect(await screen.findByText(/The HMO card is not valid on the date of the visit\. Contact the clinic/)).toBeTruthy();
  });

  it('reads the cards again for a refused card only once, not on every later hold (gate n-2)', async () => {
    routes['POST /availability/holds'] = hold();
    routes['POST /appointments'] = [422, { success: false, code: 'VALIDATION_ERROR', message: 'x', errors: {}, reason_code: 'hmo_not_on_register' }];
    routes['DELETE /availability/holds/r1'] = ok<Released>({ reservation_id: 'r1', status: 'RELEASED' });
    flow();
    await press('Hold this time');
    fireEvent.click(await screen.findByRole('radio', { name: 'Use an HMO card' }));
    fireEvent.change(await screen.findByRole('combobox', { name: 'HMO card' }), { target: { value: 'card1' } });
    await press('Book this time');
    await waitFor(() => expect(sent('GET /patients/me/hmo-memberships')).toHaveLength(2));
    await screen.findByRole('combobox', { name: 'HMO card' });
    await press('Choose another time');
    await screen.findByText('The time was released.');
    fireEvent.click((await screen.findAllByRole('button', { name: /^\d{1,2}:\d{2}/ }))[0]);
    await press('Hold this time');
    await screen.findByRole('radio', { name: 'Use an HMO card' });
    await new Promise((r) => setTimeout(r, 20));
    expect(sent('GET /patients/me/hmo-memberships')).toHaveLength(2);
  });

  it('warns that moving an HMO visit reopens the check, then shows it as not confirmed', async () => {
    const later = new Date(Date.parse(soon) + 3600_000).toISOString();
    const verified: Detail = { ...appointment, allowed_actions: ['reschedule'], coverage: { ...coverage, status: 'VERIFIED' } };
    routes['GET /appointments/a1'] = ok<Detail>(verified);
    routes['GET /doctors/d1/availability'] = ok<Times>([{ ...slot, starts_at: later, ends_at: later, local_date: later.slice(0, 10) }]);
    routes['POST /availability/holds'] = ok<Held>({ reservation_id: 'r1', slot_id: SLOT, starts_at: later, ends_at: later, expires_at: soon }, 201);
    routes['POST /appointments/a1/reschedule'] = ok<Moved>({ ...verified, starts_at: later });
    inSession(<AppointmentView id="a1" />);
    await press('Move appointment');
    await screen.findByText(/check your HMO coverage again/);
    fireEvent.click(await screen.findByRole('button', { name: /^\d{1,2}:\d{2}/ }));
    await press('Hold this time');
    routes['GET /appointments/a1'] = ok<Detail>({ ...verified, starts_at: later, coverage });
    await press('Confirm new time');
    await screen.findByRole('heading', { name: 'HMO coverage: Not confirmed yet' });
  });
});

it('blocks a card whose HMO the regulator does not list', () => {
  const card: Membership = {
    id: 'card1', patient_profile_id: 'p1', hmo: { id: 'h', name: 'x', listed: true, regulator_not_listed: true }, submission: null, plan: null, membership_number_masked: '••••4321', member_name: 'Juan Testpatient',
    relationship_to_principal: 'SELF', principal_member_id: '', valid_from: null, valid_until: null, expired: false, verification_status: 'UNVERIFIED', coverage_requires_manual_confirmation: true,
  };
  expect(cardBlocked(card, '2026-12-22')).toMatch(/regulator does not list/);
});
