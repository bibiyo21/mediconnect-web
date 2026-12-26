/** Booking and appointment helpers (W2, backend 6.1). The server decides fees, states and allowed actions. */
import type { components } from '@mediconnect/api-types';
import { useState } from 'react';
import { ApiError, post, serverNow, type PostData } from './api';

export type Appointment = components['schemas']['AppointmentResource'];
export type AppointmentDetail = components['schemas']['AppointmentDetailResource'];
export type Dependent = components['schemas']['DependentResource'];
export type Payment = components['schemas']['PaymentResource'];

export const STATUS_LABELS: Record<Appointment['status'], string> = {
  PENDING_PAYMENT: 'Waiting for payment (not confirmed)',
  PENDING_CONFIRMATION: 'Waiting for the clinic (not confirmed)',
  CONFIRMED: 'Confirmed',
  CHECKED_IN: 'Checked in',
  IN_PROGRESS: 'In progress',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
  EXPIRED: 'Expired',
  NO_SHOW: 'Marked as no-show',
  INTERRUPTED: 'Interrupted',
};

/** The server's fee (integer minor units) as text. Integer arithmetic only; nothing is added or worked out here. */
export function formatFee(money: { amount: number; currency: string }): string {
  return money.amount === 0 ? 'Free' : formatAmount(money);
}

/** The same, for a sum of money already paid or given back: nothing is "₱0.00", not "Free". */
export function formatAmount({ amount, currency }: { amount: number; currency: string }): string {
  const minor = Math.abs(amount);
  const whole = String(Math.trunc(minor / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${amount < 0 ? '-' : ''}${currency === 'PHP' ? '₱' : `${currency} `}${whole}.${String(minor % 100).padStart(2, '0')}`;
}

function inZone(iso: string, timeZone: string, options: Intl.DateTimeFormatOptions): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? iso : new Intl.DateTimeFormat('en-US', { ...options, timeZone }).format(at);
}

const zoneName = (timeZone: string) => (timeZone === 'Asia/Manila' ? 'Philippine time' : timeZone);

export const formatTime = (iso: string, timeZone = 'Asia/Manila') => inZone(iso, timeZone, { hour: 'numeric', minute: '2-digit' });

export const formatDate = (iso: string, timeZone = 'Asia/Manila') => inZone(iso, timeZone, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

/** "Tue, Nov 24, 2026, 9:00 AM (Philippine time)". */
export const formatWhen = (iso: string, timeZone = 'Asia/Manila') => `${formatDate(iso, timeZone)}, ${formatTime(iso, timeZone)} (${zoneName(timeZone)})`;

export type PayBlocked = NonNullable<AppointmentDetail['pay_blocked_reason']>;

export const TOO_LATE = 'It is too late for the clinic to answer before this visit, so it can no longer be paid for. Book another time.';
export const PAY_UNAVAILABLE = 'Online payment is not available right now. Your appointment is not confirmed. Try again later, or contact the clinic.';
export const UNDER_REVIEW = 'We received a payment that does not match the amount. Our finance team is checking it. Do not pay again.';
const NOT_THE_PAYER = 'Only the patient, or the person who manages their care here, can pay for this visit.';

/**
 * Why an unpaid visit cannot be paid online, from the server's `pay_blocked_reason`. Null for an ended reservation: the
 * unpaid notice says that. No reason (an older server) and `not_awaiting_payment` get the general text.
 */
export function payBlockedText(reason: PayBlocked | undefined): string | null {
  if (reason === 'hold_expired') return null;
  if (reason === 'approval_time_passed') return TOO_LATE;
  if (reason === 'not_the_payer') return NOT_THE_PAYER;
  return reason === 'payment_under_review' ? UNDER_REVIEW : PAY_UNAVAILABLE;
}

/**
 * What an unpaid booking really is. Shown after booking and on the appointment page. Never promise that paying will work: no real provider is live yet (D-05).
 * `blocked`: the server says why it cannot be paid. That is said next to this text, so nothing here tells how to pay.
 */
export function unpaidMessage(holdExpiresAt: string | null, timeZone?: string, now: Date = serverNow(), thenApproval = false, blocked?: PayBlocked): string {
  const base = 'You do not have a visit yet: this is not confirmed until your payment is.';
  const told = !!blocked && blocked !== 'not_awaiting_payment';
  const next = told ? '' : ' If you cannot pay online, contact the clinic.';
  // While finance checks a payment, nobody is told to book again.
  if (!holdExpiresAt || blocked === 'payment_under_review') return `${base}${next}`;
  const at = formatWhen(holdExpiresAt, timeZone);
  return blocked !== 'hold_expired' && Date.parse(holdExpiresAt) > now.getTime()
    ? `${base} The time is reserved until ${at}, then it is released.${next}${thenApproval && !told ? ' After you pay, the clinic must still approve your request.' : ''}`
    : `${base} The reservation ended at ${at}, so the time is being released. Book again, or contact the clinic.`;
}

/** The free-cancel rule that would apply after accepting a proposed time (D-22b). Says nothing about money returned. */
export function freeCancelAfterAccept(until: string, timeZone?: string, now: Date = serverNow()): string {
  const at = formatWhen(until, timeZone);
  return Date.parse(until) > now.getTime()
    ? `If you accept, free cancellation applies until ${at}.`
    : `If you accept, you cannot cancel for free: free cancellation for the new time ended on ${at}.`;
}

/**
 * What accepting a proposed time means for a later cancel, one sentence each. `kept_if_accepted` is the server's; where it is
 * not sent, only the free-cancel time is said. No line for an HMO visit with a fee: the server sends no time, and it is not "free".
 */
export function acceptCancelRules(a: AppointmentDetail, now: Date = serverNow()): string[] {
  const proposal = a.reschedule_proposal;
  if (!proposal) return [];
  if (a.fee.amount === 0) return ['This appointment has no fee.'];
  if (a.payer_type === 'HMO') return [];
  const until = proposal.free_cancel_until_if_accepted;
  const kept = proposal.kept_if_accepted;
  // Alone: a free-cancel time that has passed must not be said next to it.
  if (kept?.amount === 0) return ['You can still cancel for free until the visit starts.'];
  const rules = until ? [freeCancelAfterAccept(until, a.timezone, now)] : [];
  if (kept && kept.amount > 0 && (!until || Date.parse(until) <= now.getTime())) {
    rules.push(`If you accept and cancel later, ${formatFee(kept)} of the money you paid online is not returned.`);
    if (a.needs_rescheduling && a.allowed_actions.includes('cancel')) rules.push('Now you can still cancel and get everything back.');
  }
  return rules;
}

export type CancellationPreview = NonNullable<AppointmentDetail['cancellation_preview']>;

type Money = Pick<Appointment, 'due_at_clinic' | 'paid_online' | 'due_online' | 'paid_at_clinic' | 'discounted_at_clinic' | 'returned_at_clinic'>;

/**
 * The money lines of a visit, from the server's figures only. An amount that is not sent, or is null (not this caller's to
 * see), has no line: it is never shown as zero.
 */
export function moneyLines(a: Money & Pick<Appointment, 'status'>): [string, string][] {
  const lines: [string, string][] = [];
  const off = a.status === 'CANCELLED' || a.status === 'EXPIRED' || a.status === 'NO_SHOW';
  if (a.paid_online && a.paid_online.amount > 0) lines.push([off ? 'Paid online, not returned so far' : 'Paid online', formatFee(a.paid_online)]);
  if (a.due_online && a.due_online.amount > 0) lines.push(['Still to pay online', formatFee(a.due_online)]);
  if (a.paid_at_clinic && a.paid_at_clinic.amount > 0) lines.push(['Paid at the clinic', formatFee(a.paid_at_clinic)]);
  if (a.discounted_at_clinic && a.discounted_at_clinic.amount > 0) lines.push(['Discount at the clinic', formatFee(a.discounted_at_clinic)]);
  if (a.returned_at_clinic && a.returned_at_clinic.amount > 0) lines.push(['Given back at the clinic', formatFee(a.returned_at_clinic)]);
  // What is left, as the server counts it: the clinic's records are already taken off.
  if (a.due_at_clinic && a.due_at_clinic.amount > 0) lines.push([a.status === 'COMPLETED' ? 'Still to pay at the clinic' : 'To pay at the clinic', formatFee(a.due_at_clinic)]);
  return lines;
}

/** To be paid at the clinic only: nothing is, or was, paid online. */
export const paysAtClinic = (a: Money) => a.due_at_clinic !== undefined && a.paid_online === undefined;

/** The wait for the clinic's answer, or null when the visit is not waiting. */
export function waitingNote(a: Pick<Appointment, 'status' | 'confirm_by' | 'timezone' | 'paid_online'>, now: Date = serverNow()): string | null {
  if (a.status !== 'PENDING_CONFIRMATION') return null;
  const base = 'Your visit is not confirmed yet.';
  if (!a.confirm_by) return `${base} The clinic has not answered.`;
  const at = formatWhen(a.confirm_by, a.timezone);
  const paid = !!a.paid_online && a.paid_online.amount > 0;
  if (Date.parse(a.confirm_by) <= now.getTime()) {
    return `The clinic had until ${at} to answer. This request is ending. You do not have a visit.${paid ? ' All the money you paid is returned.' : ''}`;
  }
  return paid
    ? `We received your payment. ${base} The clinic has until ${at} to answer. If it does not, the request ends and all the money you paid is returned.`
    : `${base} The clinic has until ${at} to answer. If it does not, the request ends.`;
}

/** Why a request ended without a visit: the clinic turned it down, never answered, or could no longer answer. */
const ENDED = {
  BOOKING_DECLINED: { label: 'Declined by the clinic', text: 'The clinic declined this request.' },
  CLINIC_DID_NOT_ANSWER: { label: 'Not answered in time', text: 'The clinic did not answer in time, so this request ended.' },
  PAYMENT_TOO_LATE_FOR_CLINIC: { label: 'Paid too late', text: 'Your payment came too late for the clinic to answer before the visit, so this request ended.' },
};

type Ending = {
  status: Appointment['status'];
  cancellation_reason?: string | null;
  expiry_reason?: Appointment['expiry_reason'];
  history?: { to_status: string; reason: string | null }[];
};

function ending(a: Ending): (typeof ENDED)[keyof typeof ENDED] | null {
  if (a.status === 'CANCELLED') return a.cancellation_reason === 'BOOKING_DECLINED' ? ENDED.BOOKING_DECLINED : null;
  if (a.status !== 'EXPIRED') return null;
  if (a.expiry_reason) return ENDED[a.expiry_reason];
  // Without the server's reason, the history of the single read says that the clinic never answered.
  return a.history?.some((h) => h.to_status === 'EXPIRED' && h.reason === 'APPROVAL_EXPIRED') ? ENDED.CLINIC_DID_NOT_ANSWER : null;
}

export const statusLabel = (a: Ending) => ending(a)?.label ?? STATUS_LABELS[a.status];

/** Something was paid for this visit, by the visit's own figures or its payment record: there is something to acknowledge. */
export function somethingPaid(a: AppointmentDetail, payment: Payment | null): boolean {
  const paid = [a.paid_online, a.paid_at_clinic, a.returned_at_clinic].some((m) => m && m.amount > 0);
  return paid || !!a.desk_payments?.length || (a.clinic_payment?.amount_collected ?? 0) > 0 || !!payment?.paid_at;
}

/**
 * Visits for which the server answered that there is no acknowledgement (the clinic settings are off): their button is
 * hidden for as long as this page is open. Holds ids only.
 */
export const noAcknowledgement = new Set<string>();

export const PAYMENT_METHODS = { GCASH: 'GCash', MAYA: 'Maya', CARD_VISA: 'Visa card', CARD_MASTERCARD: 'Mastercard' };
export const DESK_METHODS = { CASH: 'Cash', CARD: 'Card', BANK_TRANSFER: 'Bank transfer', OTHER: 'Other' };

/** What the refund record shows about the money, and nothing where it shows no return under way or done. */
function returned(refund: Payment['refund']): string {
  if (refund?.status === 'SUCCEEDED') return ' The money you paid was returned.';
  return refund?.status === 'APPROVED' || refund?.status === 'PROCESSING' ? ' The money you paid is being returned.' : '';
}

/** The whole sentence for a request that ended, or null. `refund` is the payment's: without it nothing is said about money. */
export function endedText(a: Ending, refund: Payment['refund'] = null): string | null {
  const why = ending(a);
  return why ? `${why.text} You do not have a visit.${returned(refund)}` : null;
}

/** For a visit whose fee the clinic's staff waived. Not for one that waits or will not take place: nothing is to be paid then. */
export function waivedNote(a: Pick<Appointment, 'status' | 'reservation_fee_waived_by_clinic'>): string | null {
  const waived = 'The clinic waived the reservation fee.';
  const toPay: Appointment['status'][] = ['CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS', 'INTERRUPTED'];
  if (!a.reservation_fee_waived_by_clinic) return null;
  if (a.status === 'COMPLETED') return waived;
  return toPay.includes(a.status) ? `${waived} You pay at the clinic.` : null;
}

/** True where the visit's own figures would let a screen say that nothing was paid online. A waived fee paid late looks like this too. */
export const showsNothingPaid = (a: Money) => paysAtClinic(a) || a.paid_online?.amount === 0;

/** The money goes back without anyone deciding: only where the server says so, and names the amount. */
export const returnsByItself = (preview: CancellationPreview) => preview.refund_by_itself === true && !!preview.refund_request_amount;

/**
 * What cancelling would do about money. Worded only from `refund_request_amount`: a request staff decide, unless the server says
 * that the money returns by itself.
 * `maybePaid`: the payment shows money received, or could not be read, so it is not said that nothing was paid.
 * `refunded`: the payment has a refund, so the patient is not sent to the clinic about that money.
 */
export function cancellationOutcome(preview: CancellationPreview, fee: { amount: number }, visit: Money = {}, maybePaid = false, refunded = false): string {
  if (preview.refund_request_amount) {
    if (returnsByItself(preview)) return `Cancelling returns all the money you paid: ${formatFee(preview.refund_request_amount)}.`;
    const kept = preview.refund_eligibility === 'PARTIAL' ? 'The reservation fee is not returned. ' : '';
    return `${kept}Cancelling will open a refund request for ${formatFee(preview.refund_request_amount)}. Staff must approve it before any money is returned.`;
  }
  if (fee.amount === 0) return 'This appointment has no fee.';
  if (!maybePaid && paysAtClinic(visit)) return 'You did not pay anything online, so there is nothing to refund.';
  if (!maybePaid && visit.paid_online?.amount === 0) return 'We have not received an online payment for this visit. If you have paid, contact the clinic.';
  // No free-cancel time: the reservation fee was never to be returned, so no period "ended".
  const why = preview.free_cancel_until === null ? 'The reservation fee is not returned. ' : 'The free cancellation period has ended. ';
  const ended = preview.refund_eligibility === 'NONE' ? why : '';
  return `${ended}Cancelling will not open a refund request.${refunded ? '' : ' If you have paid, contact the clinic.'}`;
}

/**
 * Whether a retry must reuse the Idempotency-Key: the outcome is unknown (network, 5xx), the server
 * released the key (busy), or it answered before looking at the key (401, 419, 429), which says nothing
 * about an earlier request. Any other answer is replayed for 48 hours, so it needs a new key.
 */
export function keepsKey(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  return error.status >= 500 || [401, 419, 429].includes(error.status) || error.code === 'CONCURRENT_MODIFICATION' || error.code === 'IDEMPOTENCY_IN_PROGRESS' || error.code === 'SESSION_UNCONFIRMED';
}

/** True when we cannot know if the server did the work. */
export const outcomeUnknown = (error: unknown) => !(error instanceof ApiError) || error.status >= 500;

export function useIdempotencyKey() {
  const [store] = useState(() => {
    let held: { request: string; key: string } | null = null;
    return {
      /** The key for this request: stable while the request is the same and unsettled. */
      keyFor(request: string): string {
        if (held?.request !== request) held = { request, key: crypto.randomUUID() };
        return held.key;
      },
      /** Call after every answer; no argument means it succeeded. */
      settle(error?: unknown) {
        if (error === undefined || !keepsKey(error)) held = null;
      },
    };
  });
  return store;
}

/** The request may still have done its work, or be doing it now. */
export const inDoubt = (error: unknown) => outcomeUnknown(error) || (error instanceof ApiError && error.code === 'IDEMPOTENCY_IN_PROGRESS');

export type Hold = PostData<'/availability/holds'>;
export const HOLD_ENDED = 'Your hold on this time has ended. Please choose a time again.';
export const UNKNOWN_HOLD = 'We do not know whether the time was held. Press "Try again"; it will not hold it twice.';

/** Asks for a temporary hold. An unanswered one locks the choice, so the same request is the only one that can be resent. */
export function useHoldRequest() {
  const [holdUnknown, setHoldUnknown] = useState(false);
  const key = useIdempotencyKey();
  const requestHold = async (body: { slot_id: string; patient_profile_id?: string }): Promise<Hold> => {
    try {
      const data = await post('/availability/holds', body, { idempotencyKey: key.keyFor(JSON.stringify(body)) });
      key.settle();
      setHoldUnknown(false);
      return data;
    } catch (error) {
      key.settle(error);
      // A taken time or a validation refusal is final; any other (429, 419) says nothing about the earlier request.
      if (error instanceof ApiError && (error.code === 'SLOT_UNAVAILABLE' || error.status === 422)) setHoldUnknown(false);
      else if (inDoubt(error)) setHoldUnknown(true);
      throw error;
    }
  };
  return { holdUnknown, requestHold };
}
