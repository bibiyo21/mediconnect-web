/**
 * The terms of a held time (booking fees). Every amount and rule comes from the server; nothing here adds, subtracts or
 * works out money.
 */
import type { components } from '@mediconnect/api-types';
import { get, isNotFound, serverNow } from './api';
import { formatFee, formatWhen } from './appointments';
import { REQUEST_TIMEOUT_MS } from './session';

export type Terms = components['schemas']['HoldTermsResource'];
export type PaymentOption = Terms['payment_options'][number];
export type PaymentChoice = PaymentOption['choice'];

/**
 * Null: the server has no terms (clinic booking settings are not switched on), so booking is as before. Only the API's own
 * "not found" means that; any other failure is thrown and must never fall back to booking without terms.
 */
export async function readTerms(reservationId: string, payer: 'SELF_PAY' | 'HMO'): Promise<Terms | null> {
  try {
    return await get('/availability/holds/{reservationId}/terms', { params: { reservationId }, query: { payer_type: payer }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

export const needsApproval = (terms: Terms, option: PaymentOption | undefined) => (option?.approval_mode ?? terms.approval_mode) === 'MANUAL';

/** The chosen way to pay, or before a choice every offered way, is paid online. */
function online(terms: Terms, option: PaymentOption | undefined): PaymentOption[] | null {
  const offered = option ? [option] : terms.payment_options;
  return offered.length > 0 && offered.every((o) => o.choice !== 'CLINIC') ? offered : null;
}

/** Paid online first, then the clinic approves. Before a choice: only where that is true of every way. */
export const paidThenApproved = (terms: Terms, option: PaymentOption | undefined) => !!online(terms, option)?.every((o) => needsApproval(terms, o));

export function bookLabel(terms: Terms, option: PaymentOption | undefined): string {
  // Paid online reserves the time, also where the clinic approves by hand.
  if (online(terms, option)) return 'Reserve this time';
  return needsApproval(terms, option) ? 'Send booking request' : 'Book this time';
}

export const PAID_THEN_APPROVED = 'First you pay online. Then the clinic must approve your request before your visit is confirmed. If the clinic declines or does not answer in time, all the money you paid is returned. If you do not pay in time, the time is released and you do not have a visit. Online payment is still being set up and may not work yet.';

/** Said wherever a visit waits for an online payment, also without terms. The last sentence stays until a payment provider is connected. */
export const PAYMENT_CONFIRMS = 'Your visit is confirmed only after you pay online. If you do not pay in time, the time is released and you do not have a visit. Online payment is still being set up and may not work yet.';

export function optionLabel(option: PaymentOption): string {
  if (option.choice === 'CLINIC') return `Pay at the clinic: nothing now, ${formatFee(option.at_clinic_due)} at the clinic`;
  if (option.choice === 'RESERVATION_FEE') return `Pay the reservation fee: ${formatFee(option.online_due)} online now, ${formatFee(option.at_clinic_due)} at the clinic`;
  return `Pay everything online: ${formatFee(option.online_due)} now, nothing at the clinic`;
}

/** What cancelling returns where money is paid online. No money is worked out: the time and what is kept are the server's. */
export function freeCancelText({ free_cancel_until: until, kept_after_deadline: kept }: Terms['cancellation'], timeZone: string, now: Date = serverNow()): string {
  if (kept.amount === 0) return 'If you cancel before your visit starts, nothing is kept. If you paid online, cancelling sends a refund request for all the money you paid, which staff must approve.';
  const k = formatFee(kept);
  const text = until === null
    ? `The reservation fee is not refundable. If you paid online and cancel, ${k} is not returned. If you paid more, cancelling sends a refund request for the rest, which staff must approve.`
    : Date.parse(until) > now.getTime()
      ? `You can cancel for free until ${formatWhen(until, timeZone)}. If you paid online, cancelling before then sends a refund request for all the money you paid. If you cancel later, ${k} of it is not returned, and the refund request is for the rest, if you paid more. Staff must approve a refund request.`
      : `Free cancellation for this time ended on ${formatWhen(until, timeZone)}. If you paid online and cancel, ${k} is not returned. If you paid more, cancelling sends a refund request for the rest, which staff must approve.`;
  return `${text} If the clinic or doctor cancels, nothing is kept.`;
}

/** What a missed visit keeps of the money paid online, or null where it keeps nothing. */
export function missedVisitText({ late_grace_minutes: minutes, kept }: Terms['no_show']): string | null {
  return kept.amount === 0 ? null : `If you do not come, the clinic can record a missed visit from ${minutes} minutes after the start. Then ${formatFee(kept)} of the money you paid online is not returned.`;
}

/** Where nothing is paid online. An HMO visit keeps its own sentence. */
export const nothingOnlineText = (payer: Terms['payer_type']) => payer === 'HMO'
  ? 'You do not pay anything online, so there is nothing to refund if you cancel.'
  : 'You can cancel until your visit starts. You pay nothing online, so there is nothing to refund.';

/** The cancellation rule where the payment comes before the clinic's approval. */
export function cancelBeforeAndAfterApproval(cancellation: Terms['cancellation'], timeZone: string): string {
  const after = freeCancelText(cancellation, timeZone);
  return `If you cancel before the clinic answers, all the money you paid is returned. After the clinic approves: ${after.charAt(0).toLowerCase()}${after.slice(1)}`;
}

const WAYS: Record<PaymentChoice, string> = { CLINIC: 'Paying at the clinic', RESERVATION_FEE: 'Paying the reservation fee online', FULL_ONLINE: 'Paying all online' };
/** The name of each amount of a way to pay: what is paid online, then at the clinic. Null: that way has no such amount. */
const AMOUNTS: Record<PaymentChoice, [string | null, string | null]> = {
  CLINIC: [null, 'Pay at the clinic'],
  RESERVATION_FEE: ['Pay the reservation fee, online', 'Pay the reservation fee, at the clinic'],
  FULL_ONLINE: ['Pay everything online', null],
};

/** What a patient would notice between two readings, for "the terms changed". */
export function termsChanges(before: Terms, after: Terms, timeZone: string): string[] {
  const out: string[] = [];
  // An amount of nothing is "none": "Free" would read as the visit being free.
  const say = (amount: Terms['total_due']) => (amount.amount === 0 ? 'none' : formatFee(amount));
  const money = (name: string | null, was: Terms['total_due'], now: Terms['total_due']) => {
    if (name && was.amount !== now.amount) out.push(`${name}: was ${say(was)}, now ${say(now)}`);
  };
  money('Consultation fee', before.consultation_fee, after.consultation_fee);
  // An HMO visit shows no amounts beyond the listed fee; its rules can change all the same.
  if (after.payer_type !== 'HMO') {
    money('Reservation fee', before.reservation_fee, after.reservation_fee);
    money('Follow-up reduction', before.follow_up_reduction, after.follow_up_reduction);
    money('Total for this visit', before.total_due, after.total_due);
  }
  const approvalChange = (now: boolean) => `${now ? 'now needs' : 'no longer needs'} the clinic’s approval.`;
  for (const option of after.payment_options) {
    const name = WAYS[option.choice];
    const was = before.payment_options.find((o) => o.choice === option.choice);
    if (!was) out.push(`${name} is now offered.`);
    else {
      const [online, atClinic] = AMOUNTS[option.choice];
      money(online, was.online_due, option.online_due);
      money(atClinic, was.at_clinic_due, option.at_clinic_due);
      if (needsApproval(before, was) !== needsApproval(after, option)) out.push(`${name} ${approvalChange(needsApproval(after, option))}`);
    }
  }
  for (const was of before.payment_options) {
    if (!after.payment_options.some((o) => o.choice === was.choice)) out.push(`${WAYS[was.choice]} is no longer offered.`);
  }
  if (after.payment_options.length === 0 && needsApproval(before, undefined) !== needsApproval(after, undefined)) out.push(`This visit ${approvalChange(needsApproval(after, undefined))}`);
  // Refund rules matter only where a way to pay online is offered: nothing is kept of money paid at the clinic.
  if (after.payment_options.some((o) => o.choice !== 'CLINIC')) {
    const { rule, free_cancel_until: until, kept_after_deadline: kept } = after.cancellation;
    if (before.cancellation.free_cancel_until !== until) {
      if (until === null) out.push('The reservation fee is now not refundable if you cancel.');
      // Under a deadline with nothing kept, an end of free cancellation would be untrue.
      else if (kept.amount > 0 || rule === 'FREE') out.push(`Free cancellation now ends ${formatWhen(until, timeZone)}`);
    }
    money(rule === 'NON_REFUNDABLE' ? 'Not returned if you cancel' : 'Not returned if you cancel late', before.cancellation.kept_after_deadline, kept);
    money('Not returned if you do not come', before.no_show.kept, after.no_show.kept);
  }
  const minutes = after.no_show.late_grace_minutes;
  if (before.no_show.late_grace_minutes !== minutes) out.push(`The clinic can now record a missed visit from ${minutes} minutes after the start.`);
  // Never ask the patient to check changes and then list none.
  return out.length > 0 ? out : ['The clinic’s booking rules changed.'];
}
