/**
 * The terms of a held time (booking fees). Every amount and rule comes from the server; nothing here adds, subtracts or
 * works out money.
 */
import type { components } from '@mediconnect/api-types';
import { ApiError, get } from './api';
import { formatFee, formatWhen } from './appointments';
import { REQUEST_TIMEOUT_MS } from './session';

export type Terms = components['schemas']['HoldTermsResource'];
export type PaymentOption = Terms['payment_options'][number];
export type PaymentChoice = PaymentOption['choice'];

/**
 * Null: the server has no terms (clinic booking settings are not switched on), so booking is as before. Only the API's own
 * 404 means that; any other failure is thrown and must never fall back to booking without terms.
 */
export async function readTerms(reservationId: string, payer: 'SELF_PAY' | 'HMO'): Promise<Terms | null> {
  try {
    return await get('/availability/holds/{reservationId}/terms', { params: { reservationId }, query: { payer_type: payer }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404 && error.fromApi) return null;
    throw error;
  }
}

export const needsApproval = (terms: Terms, option: PaymentOption | undefined) => (option?.approval_mode ?? terms.approval_mode) === 'MANUAL';

export function bookLabel(terms: Terms, option: PaymentOption | undefined): string {
  if (needsApproval(terms, option)) return 'Send booking request';
  // Before a choice: it reserves only when no offered way is at the clinic.
  const offered = option ? [option] : terms.payment_options;
  return offered.length > 0 && offered.every((o) => o.choice !== 'CLINIC') ? 'Reserve this time' : 'Book this time';
}

export function optionLabel(option: PaymentOption): string {
  if (option.choice === 'CLINIC') return `Pay at the clinic: nothing now, ${formatFee(option.at_clinic_due)} at the clinic`;
  if (option.choice === 'RESERVATION_FEE') return `Pay the reservation fee online: ${formatFee(option.online_due)} now, ${formatFee(option.at_clinic_due)} at the clinic`;
  return `Pay everything online: ${formatFee(option.online_due)} now`;
}

/** The cancellation rule in plain words. No money is worked out: the time and the hours are the server's. */
export function freeCancelText({ free_cancel_until: until, free_cancellation_hours: hours }: Terms['cancellation'], timeZone: string, now: Date = new Date()): string {
  return Date.parse(until) > now.getTime()
    ? `Cancel free until ${formatWhen(until, timeZone)} (${hours} hours before the visit). After that, cancelling does not open a refund. A refund is a request that staff approve.`
    : 'The free cancellation time for this visit has already passed, so cancelling will not open a refund.';
}

/** What a patient would notice between two readings, for "the terms changed". */
export function termsChanges(before: Terms, after: Terms, timeZone: string): string[] {
  const out: string[] = [];
  const money = (name: string, was: Terms['total_due'], now: Terms['total_due'], text = formatFee) => {
    if (was.amount !== now.amount) out.push(`${name}: was ${text(was)}, now ${text(now)}`);
  };
  money('Consultation fee', before.consultation_fee, after.consultation_fee);
  // An HMO visit shows no amounts beyond the listed fee; its rules can change all the same.
  if (after.payer_type !== 'HMO') {
    // No reservation fee is "none": "Free" would read as the visit being free.
    money('Reservation fee', before.reservation_fee, after.reservation_fee, (fee) => (fee.amount === 0 ? 'none' : formatFee(fee)));
    money('Total for this visit', before.total_due, after.total_due);
  }
  const ways = (t: Terms) => t.payment_options.map((o) => `${optionLabel(o)}${o.approval_mode === 'MANUAL' ? ', after the clinic approves' : ''}`).join('; ');
  if (ways(before) !== ways(after) && after.payment_options.length > 0) out.push(`Ways to pay now: ${ways(after)}`);
  if (before.approval_mode !== after.approval_mode) out.push(after.approval_mode === 'MANUAL' ? 'The clinic now has to approve the booking' : 'The clinic no longer has to approve the booking');
  const until = after.cancellation.free_cancel_until;
  if (before.cancellation.free_cancel_until !== until) out.push(`Free cancellation now ends ${formatWhen(until, timeZone)}`);
  return out;
}
