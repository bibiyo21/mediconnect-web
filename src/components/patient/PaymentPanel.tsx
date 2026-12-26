'use client';

/**
 * Pay for a self-pay appointment (backend 6.2). Only the server says whether money arrived: opening or
 * returning from the payment page proves nothing, so this panel polls. No card or wallet details are typed here.
 */
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Notice, SelectField } from '@/components/ui';
import { ApiError, get, isNotFound, post, userMessage } from '@/lib/api';
import { endedText, formatFee, formatWhen, inDoubt, PAY_UNAVAILABLE, payBlockedText, paysAtClinic, TOO_LATE, UNDER_REVIEW, useIdempotencyKey, type AppointmentDetail, type Payment } from '@/lib/appointments';
import { REQUEST_TIMEOUT_MS, useSession } from '@/lib/session';
import { useNow } from '@/lib/useNow';

type Method = Payment['method'];

const METHODS: Record<Method, string> = { GCASH: 'GCash', MAYA: 'Maya', CARD_VISA: 'Visa card', CARD_MASTERCARD: 'Mastercard' };
const OPEN: Payment['status'][] = ['INITIATED', 'PENDING', 'AUTHORIZED'];
// Money on its way back: the visit's own money lines change when it arrives.
const MOVING: NonNullable<Payment['refund']>['status'][] = ['APPROVED', 'PROCESSING'];
// The server asks the provider again at most every 10 seconds. After about 10 minutes the patient checks by hand.
const POLL_MS = 12_000;
const POLL_LIMIT = 50;

const UNKNOWN = 'We do not know whether the payment was started. Press "Try again"; it will not charge you twice.';
export { UNDER_REVIEW };
const CANCEL_UNKNOWN = 'We do not know whether the payment was cancelled. Check its status before paying again.';
const GIVEN_UP = 'If money for the payment you cancelled still arrives, it is returned in full.';
const CANCEL_PENDING = 'You asked to cancel this payment, so money paid for it may be returned. To go on with it, press "Continue with this payment" first.';

/** Allow list: only https is followed. No wallet app scheme is known until a provider is chosen (D-05). */
function safeLink(next: Payment['next_action']): string | null {
  if (!next?.url || next.type === 'NONE') return null;
  try {
    return new URL(next.url).protocol === 'https:' ? next.url : null;
  } catch {
    return null;
  }
}

const holdEnded = (iso: string | null, now: Date) => iso !== null && Date.parse(iso) <= now.getTime();

function refundText({ status, amount }: NonNullable<Payment['refund']>): string {
  const money = formatFee(amount);
  if (status === 'SUCCEEDED') return `${money} was refunded.`;
  if (status === 'REQUESTED') return `A refund of ${money} is requested and waits for staff approval. No money has been returned yet.`;
  if (status === 'FAILED' || status === 'REJECTED') return `A refund of ${money} did not go through. Contact the clinic.`;
  return `A refund of ${money} is recorded but not completed yet.`;
}

/** A refund that ended with no money (D-10e, `CLOSED`) is treated as none. */
const moneyRefund = (p: Payment) => (p.refund && p.refund.status !== 'CLOSED' ? p.refund : null);

/** Money that was received and is not kept for the visit: the server ranks such a payment below an open one. */
const goingBack = (p: Payment) => !['PATIENT_CANCELLATION', 'DOCTOR_CANCELLATION', undefined].includes(moneyRefund(p)?.reason_code);

/** A visit in one of these was confirmed by some other means, so "not confirmed" would be false. */
const CONFIRMED_VISIT: AppointmentDetail['status'][] = ['CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS', 'COMPLETED'];

/** Money that arrived for a payment that had been cancelled: it goes back in full and confirms nothing (D-10c). */
function returnedText({ status, amount }: NonNullable<Payment['refund']>, visit: AppointmentDetail['status']): string {
  const money = formatFee(amount);
  const back = status === 'SUCCEEDED' ? `It was returned in full: ${money} was refunded.`
    : status === 'FAILED' || status === 'REJECTED' ? `Returning ${money} did not go through. Contact the clinic.`
      : 'It is being returned in full.';
  return `This payment had been cancelled. ${back}${CONFIRMED_VISIT.includes(visit) ? '' : ' Your visit is not confirmed.'}`;
}

export function outcomeText(p: Payment, status: AppointmentDetail['status']): string {
  if (OPEN.includes(p.status)) return `Your ${METHODS[p.method]} payment of ${formatFee(p.amount)} is not confirmed yet.`;
  if (p.status === 'FAILED') return 'The payment did not go through. Your appointment is not confirmed.';
  if (p.status === 'EXPIRED') return 'The payment expired before it was completed.';
  if (p.status === 'CANCELLED') return 'The payment was cancelled.';
  const received = `We received your ${METHODS[p.method]} payment of ${formatFee(p.amount)}.`;
  const refund = moneyRefund(p);
  if (refund?.reason_code === 'PAYMENT_CANCELLED_BY_PAYER') return `${received} ${returnedText(refund, status)}`;
  if (refund) return `${received} ${refundText(refund)}`;
  if (status === 'CONFIRMED') return `${received} Your appointment is confirmed.`;
  if (status === 'CANCELLED') return `${received} The appointment is cancelled. Contact the clinic about a refund.`;
  if (status === 'PENDING_PAYMENT' || status === 'EXPIRED') return `${received} The appointment is not confirmed. Contact the clinic.`;
  return received;
}

type Props = {
  appointment: AppointmentDetail;
  onChanged: () => Promise<void>;
  /** Each payment the server answers with, for what the page says about the money. */
  onRead?: (payment: Payment) => void;
};

export function PaymentPanel({ appointment: a, onChanged, onRead }: Props) {
  const { refresh } = useSession();
  const [payment, setPayment] = useState<Payment | 'loading' | 'none' | 'hidden' | 'error'>('loading');
  const [method, setMethod] = useState<Method | ''>('');
  const [methodError, setMethodError] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [checkFailed, setCheckFailed] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  // The server accepted this visit's cancel: late money for it goes back, whatever status the payment closed with.
  const [gaveUp, setGaveUp] = useState<string | null>(null);
  const cancelKey = useIdempotencyKey();
  const key = useIdempotencyKey();
  const heading = useRef<HTMLHeadingElement>(null);
  const turn = useRef(0);
  // The refund state the visit was last read after. Another one means its money lines may be old.
  const seenRefund = useRef<string | null>(null);
  const { id, status } = a;
  // The server decides whether a payment can be started or continued now (backend: allowed_actions 'pay').
  const canPay = a.allowed_actions.includes('pay');

  const load = useCallback(async () => {
    const mine = ++turn.current;
    try {
      // The limit is shorter than the poll interval, so questions never pile up behind a cover or a slow network.
      const data = (await get('/appointments/{id}/payment', { params: { id }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })) as Payment;
      if (mine !== turn.current) return;
      setCheckFailed(false);
      setPayment(data);
      onRead?.(data);
      // A fresh server state ends the earlier request: a kept key would replay its old answer (and old link).
      key.settle();
      if (OPEN.includes(data.status)) {
        setUnknown(false);
        setMessage((m) => (m === UNKNOWN ? null : m));
      }
      // A final state answers the question a lost cancel left open.
      else setMessage((m) => (m === CANCEL_UNKNOWN ? null : m));
      // The server moved the booking or its refund: show the visit's new state.
      const refund = data.refund?.status ?? null;
      const moved = refund !== seenRefund.current;
      seenRefund.current = refund;
      if (moved || data.appointment_status !== status) await onChanged();
    } catch (error) {
      if (mine !== turn.current) return;
      if (error instanceof ApiError && error.status === 401) void refresh();
      if (isNotFound(error)) setPayment('none');
      else if (error instanceof ApiError && error.status === 403) setPayment('hidden');
      else {
        setCheckFailed(true);
        // Keep what the server last told us.
        setPayment((p) => (typeof p === 'object' || p === 'none' ? p : 'error'));
      }
    }
  }, [id, status, onChanged, onRead, refresh, key]);

  useEffect(() => {
    // State is set after the request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const open = typeof payment === 'object' && OPEN.includes(payment.status);
  const returning = typeof payment === 'object' && !!payment.refund && MOVING.includes(payment.refund.status);
  // What the server may still change by itself.
  const watching = open || returning;

  useEffect(() => {
    if (!watching) return;
    let polls = 0;
    const timer = setInterval(() => {
      if (document.hidden) return;
      if (++polls >= POLL_LIMIT) {
        clearInterval(timer);
        setStopped(true);
      }
      void load();
    }, POLL_MS);
    const back = () => {
      if (!document.hidden) void load();
    };
    document.addEventListener('visibilitychange', back);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', back);
      setStopped(false);
    };
  }, [watching, load]);

  const start = async (chosen: Method) => {
    setBusy(true);
    setMessage(null);
    setMethodError('');
    try {
      const data = (await post('/payments', { payable_type: 'APPOINTMENT', payable_id: id, method: chosen }, { idempotencyKey: key.keyFor(`${id}:${chosen}`) })) as Payment;
      key.settle();
      setUnknown(false);
      turn.current++; // an older poll must not overwrite this answer
      setPayment(data);
      heading.current?.focus();
      // Starting a payment can extend the reservation.
      await onChanged();
    } catch (error) {
      key.settle(error);
      if (error instanceof ApiError && error.status === 401) void refresh();
      if (error instanceof ApiError && error.code === 'DEPENDENCY_UNAVAILABLE') {
        setMessage(PAY_UNAVAILABLE);
      } else if (error instanceof ApiError && error.code === 'INVALID_STATE_TRANSITION') {
        setUnknown(false);
        setMessage(
          error.reasonCode === 'approval_time_passed' ? TOO_LATE
            : error.reasonCode === 'payment_in_progress' ? 'A payment with another method is already in progress. Finish it, or wait for it to expire.'
            : error.reasonCode === 'hold_expired' ? 'The reserved time has ended, so it can no longer be paid for. Book again.'
              : 'This appointment is no longer waiting for payment.',
        );
        await load();
        await onChanged();
      } else if (error instanceof ApiError && error.code === 'CONCURRENT_MODIFICATION') {
        setMessage('The appointment was being changed at the same time. Please try again.');
      } else if (inDoubt(error)) {
        setUnknown(true);
        setMessage(UNKNOWN);
        await load();
      } else {
        setMessage(userMessage(error));
      }
    } finally {
      setBusy(false);
    }
  };

  // The server answers CANCELLED only when the provider confirms the payment can no longer be paid.
  const cancel = async (paymentId: string) => {
    setBusy(true);
    setMessage(null);
    try {
      const data = (await post('/payments/{id}/cancel', undefined, { params: { id: paymentId }, idempotencyKey: cancelKey.keyFor(paymentId) })) as Payment;
      cancelKey.settle();
      key.settle();
      turn.current++; // an older poll must not overwrite this answer
      setPayment(data);
      setUnknown(false);
      setGaveUp(paymentId);
      heading.current?.focus();
      await onChanged();
    } catch (error) {
      cancelKey.settle(error);
      if (error instanceof ApiError && error.status === 401) void refresh();
      if (inDoubt(error)) {
        // The held link may already be cancelled: drop it until the server answers again (a failed read keeps this).
        setPayment((p) => (typeof p === 'object' ? { ...p, next_action: null } : p));
      }
      setMessage(
        error instanceof ApiError && error.reasonCode === 'payment_already_paid' ? 'This payment was already made, so it cannot be cancelled.'
          : error instanceof ApiError && error.reasonCode === 'payment_not_cancellable' ? 'The payment provider could not cancel this payment yet. Check its status and try again.'
            : error instanceof ApiError && error.reasonCode === 'payment_under_review' ? UNDER_REVIEW
              : inDoubt(error) ? CANCEL_UNKNOWN
                : userMessage(error),
      );
      // The question goes away: keep the keyboard in this section.
      heading.current?.focus();
      await load();
    } finally {
      setBusy(false);
      setConfirmingCancel(false);
    }
  };

  const unpaid = a.status === 'PENDING_PAYMENT';
  const now = useNow([a.hold_expires_at]);
  // Why the server offers no payment for this unpaid visit. A reason comes from the visit, so it needs no payment read.
  const reason = unpaid && !canPay && a.pay_blocked_reason !== 'not_awaiting_payment' ? a.pay_blocked_reason : undefined;
  // Nothing to say: no payment was ever started and none can be started now.
  if ((payment === 'hidden' && !reason) || (payment === 'none' && !unpaid && a.status !== 'EXPIRED')) return null;
  // To be paid at the clinic: no reserved time ran out unpaid. A payment that does exist is still shown.
  if (paysAtClinic(a) && (payment === 'none' || payment === 'loading')) return null;
  if (!unpaid && a.status !== 'EXPIRED' && (payment === 'loading' || payment === 'error')) {
    return payment === 'loading' ? null : (
      <p className="muted small">We could not load the payment details. <button type="button" className="slot" onClick={() => void load()}>Try again</button></p>
    );
  }

  const current = typeof payment === 'object' ? payment : null;
  // The server's "hold expired" counts even where this device's clock says otherwise.
  const ended = reason === 'hold_expired' || holdEnded(a.hold_expires_at, now);
  const reviewing = !!current?.under_review || reason === 'payment_under_review';
  // Never "book another time" while finance checks a payment.
  const tooLate = !reviewing && (message === TOO_LATE || (reason === 'approval_time_passed' && !ended));
  const unsure = open && !!current?.cancel_requested;
  const link = current && !unsure && unpaid && canPay && !tooLate ? safeLink(current.next_action) : null;
  // The server gave a link we will not follow: asking again returns the same one.
  const refused = !unsure && canPay && !tooLate && !link && unpaid && !!current?.next_action?.url && current.next_action.type !== 'NONE';
  // Whether a new payment can follow this one is the server's answer (can_start_payment), never worked out from its status.
  const canStart = !tooLate && !reviewing && canPay && unpaid && !ended && (payment === 'none' || current?.can_start_payment === true);
  // No money is kept for the visit: no payment, or one that ended without it or whose money is going back.
  const noMoney = current === null ? payment === 'none' : ['FAILED', 'EXPIRED', 'CANCELLED'].includes(current.status) || goingBack(current);
  // The one sentence about why it cannot be paid. Without a reason, the general text where no payment is open.
  const why = reviewing ? null
    : reason ? (ended ? null : payBlockedText(reason))
      : unpaid && !canPay && !tooLate && !ended && !open && (payment === 'none' || current !== null) ? PAY_UNAVAILABLE : null;
  // A request the clinic never answered, or that was paid too late, says so itself: no reserved time ran out.
  const bookAgain = !reviewing && !endedText(a) && (a.status === 'EXPIRED' || (unpaid && ended)) && noMoney;

  return (
    <section className="booking" aria-labelledby="payment-heading">
      <h2 id="payment-heading" ref={heading} tabIndex={-1}>Payment</h2>
      {message ? <Notice tone="error">{message}</Notice> : null}
      {payment === 'loading' ? <p role="status" className="muted">Checking payment…</p> : null}
      {payment === 'error' ? (
        <>
          <Notice tone="error">We could not check the payment. Do not pay again until you can see it here.</Notice>
          <Button variant="secondary" onClick={() => { setPayment('loading'); void load(); }}>Try again</Button>
        </>
      ) : null}
      {current && !reviewing ? <p role="status">{outcomeText(current, a.status)}</p> : null}
      {reviewing ? <p role="status">{UNDER_REVIEW}</p> : null}
      {current && !open && current.id === gaveUp && !moneyRefund(current) ? <p role="status">{GIVEN_UP}</p> : null}
      {why && why !== message ? <p role="status">{why}</p> : null}
      {current && open ? (
        <>
          {link ? (
            <>
              <p>Pay on the payment provider&apos;s page, then come back to this tab. Opening that page does not confirm anything.{stopped ? '' : " This page updates when we have the provider's answer."} Pay by {formatWhen(current.expires_at, a.timezone)}.</p>
              <p><a className="button" href={link} target="_blank" rel="noopener noreferrer">Open the payment page (new tab)</a></p>
            </>
          ) : null}
          {unsure ? <p role="status">{CANCEL_PENDING}</p> : null}
          {refused ? <p>We cannot open this payment link here. Contact the clinic.</p> : null}
          {unpaid && !canPay && !why && !reviewing ? <p>We cannot offer a payment page for this appointment right now. Contact the clinic.</p> : null}
          {!unpaid ? <p>This appointment is no longer waiting for payment. Do not pay on the provider&apos;s page. If you already paid, contact the clinic.</p> : null}
          {stopped ? <p role="status">We stopped checking automatically. Press &quot;Check payment status&quot;.</p> : null}
          {checkFailed ? <p role="status" className="muted">We could not check the payment just now.</p> : null}
          <div className="actions">
            <Button variant="secondary" onClick={() => void load()}>Check payment status</Button>
            {!link && !refused && unpaid && canPay && !tooLate ? <Button variant="secondary" loading={busy} onClick={() => void start(current.method)}>{unsure ? 'Continue with this payment' : 'Get the payment link again'}</Button> : null}
            {!confirmingCancel && !reviewing ? <Button variant="secondary" disabled={busy} onClick={() => { setConfirmingCancel(true); setMessage(null); }}>Cancel this payment</Button> : null}
          </div>
          {confirmingCancel ? (
            <div role="group" aria-labelledby="cancel-payment">
              <p id="cancel-payment">Cancel this payment? Do this only if you have not paid. Your booking stays as it is{tooLate || reason ? '.' : ', and you can pay another way while the time is still reserved.'}</p>
              <div className="actions">
                <Button loading={busy} onClick={() => void cancel(current.id)} autoFocus>{busy ? 'Cancelling…' : 'Yes, cancel the payment'}</Button>
                <Button variant="secondary" disabled={busy} onClick={() => { setConfirmingCancel(false); heading.current?.focus(); }}>Keep it</Button>
              </div>
            </div>
          ) : null}
        </>
      ) : null}
      {returning && !open ? (
        <>
          {stopped ? <p role="status">We stopped checking automatically. Press &quot;Check payment status&quot;.</p> : null}
          {checkFailed ? <p role="status" className="muted">We could not check the payment just now.</p> : null}
          <div className="actions">
            <Button variant="secondary" onClick={() => void load()}>Check payment status</Button>
          </div>
        </>
      ) : null}
      {canStart ? (
        <form noValidate className="booking" onSubmit={(e) => {
          e.preventDefault();
          if (!method) return setMethodError('Choose how to pay.');
          void start(method);
        }}>
          <p>{a.approval_mode === 'MANUAL' ? 'To send your request to the clinic' : 'To confirm this appointment'}, pay {a.paid_online === undefined ? formatFee(a.fee) : a.due_online ? formatFee(a.due_online) : 'the reservation fee'}. You enter wallet or card details on the payment provider&apos;s page, not here.</p>
          <SelectField label="Payment method" value={method} disabled={unknown || busy} error={methodError} onChange={(e) => { setMethod(e.target.value as Method); setMethodError(''); }}>
            <option value="">Choose a method</option>
            {Object.entries(METHODS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </SelectField>
          <div className="actions">
            <Button type="submit" loading={busy}>{busy ? 'Starting…' : unknown ? 'Try again' : 'Continue to payment'}</Button>
          </div>
        </form>
      ) : null}
      {tooLate ? <p><Link href={`/book/${a.doctor.id}`}>Book another time</Link></p> : null}
      {bookAgain && !tooLate ? <p>The reserved time has ended. <Link href={`/book/${a.doctor.id}`}>Book a new time</Link></p> : null}
    </section>
  );
}
