/** HMO cards and coverage (7B-1). Wording never claims coverage the clinic has not recorded (CLAUDE.md §32.8). */
import type { components } from '@mediconnect/api-types';
import type { AppointmentDetail } from './appointments';

export type Membership = components['schemas']['MembershipResource'];
export type Coverage = NonNullable<AppointmentDetail['coverage']>;

export const COVERAGE_PENDING =
  'Your visit is confirmed. Your HMO coverage is not confirmed yet: the clinic checks it before or at the visit. Bring your HMO card, because the clinic sees only its last 4 characters here.';

export const MOVE_REOPENS = 'Moving asks the clinic to check your HMO coverage again. A new time is refused if your card or the doctor’s HMO acceptance does not apply on that date.';

export const COVERAGE_TEXT: Record<Coverage['status'], { label: string; text: string }> = {
  NOT_CHECKED: { label: 'Not checked yet', text: 'The clinic has not checked your coverage. Your visit is still booked.' },
  PENDING: { label: 'Not confirmed yet', text: 'The clinic checks your coverage before or at the visit. Your visit is still booked.' },
  VERIFIED: { label: 'Confirmed by the clinic', text: 'The clinic recorded that your HMO confirmed coverage for this visit. Ask the clinic whether you have anything to pay.' },
  REJECTED: { label: 'Not covered', text: 'The clinic could not confirm coverage. Your visit is still booked. You can pay the fee yourself, or cancel.' },
  UNAVAILABLE: { label: 'HMO could not be reached', text: 'The clinic could not reach your HMO, so coverage is not confirmed. Your visit is still booked. You can wait, pay the fee yourself, or cancel.' },
  EXPIRED: { label: 'Not checked', text: 'This coverage check is closed without an answer.' },
};

/** Paying yourself is offered only after a failed check, on a visit that has not ended. The server decides again. */
export const offersSelfPay = (coverage: Coverage, status: AppointmentDetail['status']) =>
  (coverage.status === 'REJECTED' || coverage.status === 'UNAVAILABLE') && !coverage.self_pay_consented && (status === 'CONFIRMED' || status === 'CHECKED_IN');

/** Why a saved card cannot be chosen for a visit on `date` (YYYY-MM-DD); null when it may be. The server checks again. */
export function cardBlocked(card: Membership, date: string): string | null {
  if (!card.hmo) return 'its HMO is still being reviewed';
  if (!card.hmo.listed) return 'its HMO is not listed at the moment';
  if (card.valid_from && card.valid_from > date) return 'it is not valid yet on that date';
  if (card.valid_until && card.valid_until < date) return 'it has expired by that date';
  return null;
}

export const cardLabel = (card: Membership) =>
  [card.hmo?.name ?? card.submission?.submitted_name ?? 'HMO', card.plan?.name, card.membership_number_masked].filter(Boolean).join(' · ');
