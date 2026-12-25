/**
 * The generated API contract (shared/, never hand-written), for made-up answers in unit and browser tests
 * (technical debt row 12, T3). Every `ok` helper takes its type as `ok<Data<'/path'>>(...)`; with none it
 * accepts nothing. A fixture kept in a variable is annotated too, so that an extra field is refused as well.
 * Checked by `pnpm typecheck` only: the tests themselves do not read the types.
 */
import type { components, paths } from '@mediconnect/api-types';

export type Schema<N extends keyof components['schemas']> = components['schemas'][N];

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

/** The envelope inside a documented response. Some are listed as "envelope or string": only the envelope counts. */
type Envelope<R> = R extends { content: { 'application/json': infer B } } ? Extract<B, { data: unknown }> : never;

/** The envelope's `data` on success. */
export type Data<P extends keyof paths, M extends Method = 'get'> = paths[P][M] extends { responses: infer R }
  ? NothingIfString<Envelope<R[keyof R & (200 | 201 | 202)]>['data']>
  : never;

/**
 * An answer with no data is sent as `data: {}` (backend ApiResponse::success), which the contract calls a string.
 * No endpoint answers with a bare string, so a plain `string` here means "no data".
 */
type NothingIfString<D> = string extends D ? Record<string, never> : D;

/**
 * A sign-in answer as a browser gets it. The contract lists `tokens` as always there, but the backend only adds
 * them for clients without a cookie session (IssuedSession::toArray), so these apps never receive them.
 */
export type Cookie<T> = T extends { tokens: unknown } ? Omit<T, 'tokens'> : T;

/** A synthetic signed-in person. */
export const anAccount = (over: Partial<Schema<'AccountResource'>> = {}): Schema<'AccountResource'> => ({
  id: 'u1', email: 'juan@example.test', mobile_masked: null, email_verified: true, mobile_verified: false, status: 'ACTIVE',
  locale: 'en', roles: ['PATIENT'], profile: { first_name: 'Juan', middle_name: null, last_name: 'Testpatient' }, ...over,
});

/** A synthetic patient profile. */
export const aProfile = (over: Partial<Schema<'MyPatientProfileResource'>> = {}): Schema<'MyPatientProfileResource'> => ({
  id: 'p1', first_name: 'Juan', middle_name: null, last_name: 'Testpatient', date_of_birth: null, sex: null, preferred_language: 'en',
  emergency_contact: null, address: null, ...over,
});

/** One appointment as `GET /appointments/{id}` answers it. */
export const anAppointment = (over: Partial<Data<'/appointments/{id}'>> = {}): Data<'/appointments/{id}'> => ({
  id: 'a1', reference_code: 'MCTEST2345', status: 'PENDING_PAYMENT', consultation_type: 'IN_PERSON', starts_at: '2027-01-05T01:00:00Z', ends_at: '2027-01-05T01:20:00Z', timezone: 'Asia/Manila',
  patient: { id: 'p1', first_name: 'Juan', last_name: 'Testpatient' }, doctor: { id: 'd1', display_name: 'Dr. Test' }, location: null, service: { id: 's1', name: 'Consultation' }, payer_type: 'SELF_PAY',
  fee: { amount: 65000, currency: 'PHP' }, hold_expires_at: null, cancelled_by_party: null, cancellation_reason: null, refund_eligibility: null, needs_rescheduling: false, checked_in_at: null,
  has_open_reschedule_proposal: false, reservation_fee_waived_by_clinic: false, history: [], allowed_actions: [], reschedule_proposal: null, coverage: null, clinic_payment: null, doctor_service_mode_id: 'm1', ...over,
});

/**
 * A card as the API really sends it. The contract calls these two plain strings, but the columns are nullable
 * and MembershipResource passes them through (backend/, 2026-12-25). Drop this once the contract says so.
 */
export type Card = Omit<Schema<'MembershipResource'>, 'relationship_to_principal' | 'principal_member_id'> & {
  relationship_to_principal: string | null;
  principal_member_id: string | null;
};
