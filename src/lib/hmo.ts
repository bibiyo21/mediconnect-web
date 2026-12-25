/** HMO cards and coverage (7B-1). Wording never claims coverage the clinic has not recorded (CLAUDE.md §32.8). */
import type { components } from '@mediconnect/api-types';
import type { AppointmentDetail } from './appointments';

export type Membership = components['schemas']['MembershipResource'];
export type Coverage = NonNullable<AppointmentDetail['coverage']>;

export const COVERAGE_PENDING =
  'Your visit is confirmed. Your HMO coverage is not confirmed yet: the clinic checks it before or at the visit. Bring your HMO card, because the clinic sees only its last 4 characters here.';

/** Before the booking is sent: nothing is confirmed yet. */
export const COVERAGE_BEFORE_BOOKING =
  'If you book with an HMO card, your visit is confirmed at once, but your coverage is not: the clinic checks it before or at the visit. Bring your HMO card, because the clinic sees only its last 4 characters here.';

const MOVE_REOPENS = 'Moving asks the clinic to check your HMO coverage again. Your visit stays booked, but coverage for the new time is not confirmed until the clinic records it.';

/** For an HMO with `regulator_not_listed`: it stays visible, but the server refuses a new booking with it. */
export const REGULATOR_WARNING = 'The official regulator does not list this HMO at the moment, so it cannot be used for a new booking.';

/** 422 `hmo_not_on_register` on a booking. */
export const NOT_ON_REGISTER = `${REGULATOR_WARNING} Nothing was booked. Choose another card, or “I will pay myself”.`;

/** After an agreement to pay, a move skips the HMO checks and keeps the agreement. Otherwise it reopens the check. */
export const moveNote = (selfPayConsented: boolean) =>
  selfPayConsented ? 'Your agreement to pay the fee yourself stays in place. The clinic is not asked about your HMO again.' : MOVE_REOPENS;

export const COVERAGE_TEXT: Record<Coverage['status'], { label: string; text: string }> = {
  NOT_CHECKED: { label: 'Not checked yet', text: 'The clinic has not checked your coverage. Your visit is still booked.' },
  PENDING: { label: 'Not confirmed yet', text: 'The clinic checks your coverage before or at the visit. Your visit is still booked.' },
  VERIFIED: { label: 'Confirmed by the clinic', text: 'The clinic recorded that your HMO confirmed coverage for this visit. Ask the clinic whether you have anything to pay.' },
  REJECTED: { label: 'Not covered', text: 'The clinic could not confirm coverage. Your visit is still booked.' },
  UNAVAILABLE: { label: 'HMO could not be reached', text: 'The clinic could not reach your HMO, so coverage is not confirmed. Your visit is still booked.' },
  EXPIRED: { label: 'Not checked', text: 'This coverage check is closed without an answer.' },
};

/** The server takes consent until the visit ends (CoverageAppointment::isOpen). */
export const isLive = (status: AppointmentDetail['status']) => ['CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS', 'INTERRUPTED'].includes(status);

const failed = (coverage: Coverage) => coverage.status === 'REJECTED' || coverage.status === 'UNAVAILABLE';

/** Paying yourself is offered only after a failed check, on a live visit that has a fee. The server decides again. */
export const offersSelfPay = (coverage: Coverage, status: AppointmentDetail['status'], fee: number) =>
  failed(coverage) && !coverage.self_pay_consented && isLive(status) && fee > 0;

/** What the patient can do after a failed check: only what is really offered. */
export function nextSteps(coverage: Coverage, canPay: boolean, canCancel: boolean): string {
  if (!failed(coverage)) return '';
  const steps = [coverage.status === 'UNAVAILABLE' ? 'wait' : '', canPay ? 'pay the fee yourself' : '', canCancel ? 'cancel' : ''].filter(Boolean);
  if (steps.length === 0) return '';
  const list = steps.length < 3 ? steps.join(' or ') : `${steps[0]}, ${steps[1]}, or ${steps[2]}`;
  return ` You can ${list}.`;
}

/** Why a saved card cannot be chosen for a visit on `date` (YYYY-MM-DD); null when it may be. The server checks again. */
export function cardBlocked(card: Membership, date: string): string | null {
  if (!card.hmo) {
    if (card.submission?.status === 'REJECTED') return 'its HMO is not on our list';
    // Decided, yet still under the submission: the same card is already saved under the listed HMO.
    return card.submission?.pending_review === false ? 'it is already saved under the listed HMO' : 'its HMO is not on our list yet';
  }
  if (!card.hmo.listed) return 'its HMO is not listed at the moment';
  if (card.hmo.regulator_not_listed) return 'the official regulator does not list this HMO at the moment';
  if (card.valid_from && card.valid_from > date) return 'it is not valid yet on that date';
  if (card.valid_until && card.valid_until < date) return 'it has expired by that date';
  return null;
}

export const cardLabel = (card: Membership) =>
  [card.hmo?.name ?? card.submission?.submitted_name ?? 'HMO', card.plan?.name, card.membership_number_masked].filter(Boolean).join(' · ');
