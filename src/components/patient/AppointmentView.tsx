'use client';

import type { components } from '@mediconnect/api-types';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { LinkPending } from '@/components/LinkPending';
import { CoveragePanel } from '@/components/patient/CoveragePanel';
import { MoveAppointment } from '@/components/patient/MoveAppointment';
import { PaymentPanel } from '@/components/patient/PaymentPanel';
import { RescheduleProposal } from '@/components/patient/RescheduleProposal';
import { MoneyLines, UnpaidNotice, WaitingNotice, WaivedNotice } from '@/components/patient/VisitMoney';
import { Button, Notice, SelectField, useFocusFirstError } from '@/components/ui';
import { ApiError, get, isNotFound, post, userMessage } from '@/lib/api';
import { cancellationOutcome, DESK_METHODS, endedText, formatDate, formatFee, formatWhen, inDoubt, noAcknowledgement, returnsByItself, somethingPaid, statusLabel, useIdempotencyKey, type AppointmentDetail, type CancellationPreview, type Payment } from '@/lib/appointments';
import { REQUEST_TIMEOUT_MS, useSession } from '@/lib/session';

type Reason = components['schemas']['CancelAppointmentRequest']['reason'];

/** The reasons a patient may give (CancelAppointmentRequest). */
const REASONS: [Reason, string][] = [
  ['SCHEDULE_CONFLICT', 'I have a schedule conflict'],
  ['NO_LONGER_NEEDED', 'I no longer need it'],
  ['BOOKED_BY_MISTAKE', 'I booked it by mistake'],
  ['OTHER', 'Another reason'],
];

const CANCEL_CLOSED = 'This appointment can no longer be cancelled here, because it has started or you are checked in. Contact the clinic.';
const CANCEL_GONE = 'This appointment changed and can no longer be cancelled. Its current status is shown below.';

/**
 * What the visit's payment says about money. Only the API's own "no payment" says that none arrived; a failed read cannot.
 * A refund closed without money is none.
 */
async function readMoney(id: string): Promise<{ maybePaid: boolean; refunded: boolean }> {
  try {
    const { paid_at, refund, under_review } = await get('/appointments/{id}/payment', { params: { id }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    return { maybePaid: paid_at !== null || refund !== null || under_review, refunded: !!refund && refund.status !== 'CLOSED' };
  } catch (error) {
    return { maybePaid: !isNotFound(error), refunded: false };
  }
}

export function AppointmentView({ id }: { id: string }) {
  const { refresh } = useSession();
  const [data, setData] = useState<AppointmentDetail | 'loading' | 'missing' | { error: string }>('loading');
  const [asking, setAsking] = useState(false);
  // The outcome on screen in the cancel confirmation. A copy, so a background reload cannot change it unnoticed.
  const [shown, setShown] = useState<'reading' | 'failed' | { preview: CancellationPreview | null; maybePaid: boolean; refunded: boolean }>('reading');
  const [changed, setChanged] = useState(false);
  // Only the latest read of the outcome counts; closing the confirmation drops it.
  const reading = useRef(0);
  const askHeading = useRef<HTMLHeadingElement>(null);
  const [moving, setMoving] = useState(false);
  // The payment as its panel last read it: only its refund record may say what happens to the money.
  const [payment, setPayment] = useState<Payment | null>(null);
  // The id of the offer whose confirmation is open; it counts only while that offer is still shown.
  const [answering, setAnswering] = useState<string | null>(null);
  const [reason, setReason] = useState<Reason | ''>('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // While the outcome is unknown the reason is locked, so a retry is the same request.
  const [unknown, setUnknown] = useState(false);
  const form = useFocusFirstError(errors);
  const readAgain = useRef(false);
  const key = useIdempotencyKey();
  const heading = useRef<HTMLHeadingElement>(null);

  const load = useCallback(async () => {
    try {
      setData((await get('/appointments/{id}', { params: { id } })) as AppointmentDetail);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) void refresh();
      setData(error instanceof ApiError && error.status === 404 ? 'missing' : { error: userMessage(error) });
    }
  }, [id, refresh]);

  useEffect(() => {
    // State is set after the request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  // The server says the visit no longer waits for this payment, yet reads as unpaid: read it once more.
  const unexplained = typeof data === 'object' && 'status' in data && data.pay_blocked_reason === 'not_awaiting_payment';
  useEffect(() => {
    if (!unexplained || readAgain.current) return;
    readAgain.current = true;
    // A failed second read keeps what is on screen.
    get('/appointments/{id}', { params: { id } }).then((fresh) => setData(fresh as AppointmentDetail), () => {});
  }, [unexplained, id]);

  /** Reads the appointment again for the confirmation, so the outcome shown is today's. */
  const readOutcome = async () => {
    const mine = ++reading.current;
    setShown('reading');
    try {
      const fresh = (await get('/appointments/{id}', { params: { id } })) as AppointmentDetail;
      if (mine !== reading.current) return;
      setData(fresh);
      if (fresh.allowed_actions.includes('cancel')) {
        const preview = fresh.cancellation_preview ?? null;
        const asks = !!preview && !preview.refund_request_amount && fresh.fee.amount > 0;
        const money = asks ? await readMoney(id) : { maybePaid: false, refunded: false };
        if (mine === reading.current) setShown({ preview, ...money });
        return;
      }
      setAsking(false);
      setUnknown(false);
      key.settle();
      setMessage({ tone: 'error', text: CANCEL_GONE });
      heading.current?.focus();
    } catch (error) {
      if (mine !== reading.current) return;
      if (error instanceof ApiError && error.status === 401) void refresh();
      setShown('failed');
    }
  };

  const closeAsking = () => {
    reading.current++;
    setAsking(false);
    setErrors({});
  };

  if (data === 'loading') return <><h1>Appointment</h1><p role="status" className="muted">Loading the appointment…</p></>;
  if (data === 'missing') return <><h1>Appointment</h1><p className="empty">We could not find that appointment. <Link href="/account/appointments">My appointments</Link></p></>;
  if ('error' in data) {
    return (
      <>
        <h1>Appointment</h1>
        {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
        <Notice tone="error">{data.error}</Notice>
        <Button variant="secondary" onClick={() => { setData('loading'); void load(); }}>Try again</Button>
      </>
    );
  }

  const cancel = async (event: FormEvent) => {
    event.preventDefault();
    if (typeof shown === 'string') return;
    if (!reason) return setErrors({ reason: 'Choose a reason.' });
    setErrors({});
    setMessage(null);
    setChanged(false);
    setBusy(true);
    // The server refuses (409 refund_changed) if the outcome is no longer the one shown. Null is a real value.
    const body = shown.preview
      ? { reason, expected_refund_eligibility: shown.preview.refund_eligibility, expected_refund_by_itself: returnsByItself(shown.preview) }
      : { reason };
    try {
      await post('/appointments/{id}/cancel', body, { params: { id }, idempotencyKey: key.keyFor(JSON.stringify(body)) });
      key.settle();
      setUnknown(false);
      setAsking(false);
      // Set before the reload, so it survives a reload that fails.
      setMessage({ tone: 'success', text: 'The appointment was cancelled.' });
      await load();
      heading.current?.focus();
    } catch (error) {
      key.settle(error);
      if (error instanceof ApiError && (error.code === 'INVALID_STATE_TRANSITION' || error.status === 422)) setUnknown(false);
      if (error instanceof ApiError && error.reasonCode === 'refund_changed') {
        // settle(error) above dropped the key: the old one would only replay this refusal.
        setChanged(true);
        askHeading.current?.focus();
        await readOutcome();
      } else if (error instanceof ApiError && error.code === 'INVALID_STATE_TRANSITION') {
        setAsking(false);
        await load();
        setMessage({ tone: 'error', text: error.reasonCode === 'patient_cancel_closed' ? CANCEL_CLOSED : CANCEL_GONE });
        heading.current?.focus();
      } else if (error instanceof ApiError && error.code === 'CONCURRENT_MODIFICATION') {
        setMessage({ tone: 'error', text: 'The appointment was being changed at the same time. Please try again.' });
      } else if (inDoubt(error)) {
        setUnknown(true);
        setMessage({ tone: 'error', text: 'We do not know whether the cancellation went through. Try again; it will not cancel twice.' });
      } else {
        if (error instanceof ApiError && error.status === 401) void refresh();
        setMessage({ tone: 'error', text: userMessage(error) });
      }
    } finally {
      setBusy(false);
    }
  };

  const a = data;
  const ended = endedText(a, payment?.refund);
  const confirming = Boolean(a.reschedule_proposal && answering === a.reschedule_proposal.id);
  return (
    <div className="wrap">
      <p><Link href="/account/appointments">← My appointments</Link></p>
      <h1 ref={heading} tabIndex={-1}>Appointment {a.reference_code}</h1>
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      {a.status === 'PENDING_PAYMENT' ? (
        <UnpaidNotice visit={a} role="note" thenApproval={a.approval_mode === 'MANUAL'}
          blocked={payment?.under_review ? 'payment_under_review' : a.pay_blocked_reason} />
      ) : null}
      <WaitingNotice visit={a} />
      {ended ? (
        // Not while finance checks a payment: booking again could mean paying twice.
        <p className="notice notice--warning" role="note">{ended}{payment?.under_review ? null : <> <Link href={`/book/${a.doctor.id}`}>Book another time</Link></>}</p>
      ) : null}
      <WaivedNotice visit={a} />
      {a.needs_rescheduling ? <p className="notice notice--warning" role="note">The clinic changed its schedule and this appointment needs a new time. {a.reschedule_proposal ? 'See the proposed time below.' : a.allowed_actions.includes('reschedule') ? 'Move it below, or contact the clinic.' : 'Contact the clinic.'}</p> : null}
      {a.reschedule_proposal && !moving && !asking ? (
        <RescheduleProposal
          // A different offer starts again from the beginning.
          key={a.reschedule_proposal.id}
          appointment={a}
          onRead={setData}
          onAnswering={(open) => setAnswering(open ? (a.reschedule_proposal?.id ?? null) : null)}
          onDone={async (result, reload) => {
            setAnswering(null);
            // Set before the reload, so it survives a reload that fails.
            setMessage(result);
            if (reload) await load();
            heading.current?.focus();
          }}
        />
      ) : null}
      <dl className="facts">
        <dt>Status</dt><dd>{statusLabel(a)}</dd>
        <dt>When</dt><dd>{formatWhen(a.starts_at, a.timezone)}</dd>
        <dt>Doctor</dt><dd>{a.doctor.display_name}</dd>
        <dt>Where</dt><dd>{a.location ? `${a.location.clinic_name}, ${a.location.name}` : 'Online'}</dd>
        <dt>Service</dt><dd>{a.service.name}</dd>
        <dt>Patient</dt><dd>{a.patient.first_name} {a.patient.last_name}</dd>
        <dt>Payment</dt><dd>{a.payer_type === 'HMO' ? (a.coverage?.self_pay_consented ? 'You pay the fee yourself' : 'HMO') : 'I will pay myself'}</dd>
        <dt>Fee</dt><dd>{formatFee(a.fee)}</dd>
        <MoneyLines visit={a} />
        {/* refund_eligibility is what the policy allows, not money returned; PaymentPanel shows real refunds. */}
      </dl>

      {a.coverage ? <CoveragePanel key={`${a.coverage.id}:${a.starts_at}`} appointment={a} coverage={a.coverage} onChanged={load} /> : null}

      {a.clinic_payment ? <ClinicPaymentLine payment={a.clinic_payment} timezone={a.timezone} /> : null}
      {a.lawful_discount ? <LawfulDiscountLine discount={a.lawful_discount} timezone={a.timezone} /> : null}
      <DeskRecords payments={a.desk_payments ?? []} refunds={a.desk_refunds?.filter((r) => r.status === 'APPROVED') ?? []} timezone={a.timezone} />

      {a.payer_type === 'SELF_PAY' && a.fee.amount > 0 ? <PaymentPanel appointment={a} onChanged={load} onRead={setPayment} /> : null}

      {somethingPaid(a, payment) && !noAcknowledgement.has(a.id) ? (
        <p><Link className="button button--secondary" href={`/account/appointments/${a.id}/acknowledgement`}>Payment acknowledgement<LinkPending /></Link></p>
      ) : null}

      {a.allowed_actions.includes('reschedule') && !asking && !confirming ? (
        moving ? (
          <MoveAppointment
            appointment={a}
            onClose={async (result, reload) => {
              setMoving(false);
              setMessage(result ?? null);
              if (result || reload) await load();
              heading.current?.focus();
            }}
          />
        ) : (
          <p><Button variant="secondary" onClick={() => { setMoving(true); setMessage(null); }}>Move appointment</Button></p>
        )
      ) : null}

      {a.allowed_actions.includes('cancel') && !moving && !confirming ? (
        asking ? (
          <form ref={form} className="booking" onSubmit={(e) => void cancel(e)} noValidate>
            <h2 ref={askHeading} tabIndex={-1}>Cancel this appointment?</h2>
            <p>This cannot be undone.</p>
            {changed ? <Notice tone="error">The refund outcome changed, so nothing was cancelled. Check it and confirm again.</Notice> : null}
            {shown === 'reading' ? <p role="status" className="muted">Checking what cancelling would do…</p> : null}
            {shown === 'failed' ? (
              <>
                <Notice tone="error">We could not check what cancelling would do, so nothing was cancelled.</Notice>
                <p><Button type="button" variant="secondary" onClick={() => void readOutcome()}>Check again</Button></p>
              </>
            ) : null}
            {typeof shown === 'object' && shown.preview ? <p className="notice notice--warning" role="status">{cancellationOutcome(shown.preview, a.fee, a, shown.maybePaid, shown.refunded)}</p> : null}
            <SelectField label="Reason" value={reason} autoFocus disabled={unknown} onChange={(e) => setReason(e.target.value as Reason)} error={errors.reason}>
              <option value="">Choose a reason</option>
              {REASONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </SelectField>
            <div className="actions">
              <Button type="submit" loading={busy} disabled={typeof shown === 'string'}>{busy ? 'Cancelling…' : 'Yes, cancel it'}</Button>
              <Button type="button" variant="secondary" disabled={busy} onClick={closeAsking}>Keep it</Button>
            </div>
          </form>
        ) : (
          <Button variant="secondary" onClick={() => { setAsking(true); setChanged(false); setMessage(null); void readOutcome(); }}>Cancel appointment</Button>
        )
      ) : null}
    </div>
  );
}

/** What the clinic recorded that the patient paid at its desk. Its statement, not a receipt; a voided record is not sent. */
function ClinicPaymentLine({ payment, timezone }: { payment: NonNullable<AppointmentDetail['clinic_payment']>; timezone: string }) {
  const on = formatDate(payment.recorded_at, timezone);
  return (
    <p className="notice" role="note">
      {payment.amount_collected === 0
        ? `The clinic recorded on ${on} that it collected no payment from you for this visit.`
        : `The clinic recorded on ${on} that you paid ${formatFee({ amount: payment.amount_collected, currency: payment.currency })}.`}{' '}
      Not right? Contact the clinic or support. This is not an official receipt.
    </p>
  );
}

const DISCOUNTS = { SENIOR_CITIZEN: 'Senior citizen discount', PWD: 'PWD discount' };

/** The kind of discount tells age or disability, so it is said on this page only (booking-fees-wording-5). */
function LawfulDiscountLine({ discount, timezone }: { discount: NonNullable<AppointmentDetail['lawful_discount']>; timezone: string }) {
  return <p className="notice" role="note">{formatDate(discount.recorded_at, timezone)} · {DISCOUNTS[discount.kind]} · {formatFee(discount)}</p>;
}

type DeskRecordsProps = { payments: NonNullable<AppointmentDetail['desk_payments']>; refunds: NonNullable<AppointmentDetail['desk_refunds']>; timezone: string };

/** The part-payments the clinic recorded for a self-pay visit and what it gave back of them. Its statement, not a receipt. */
function DeskRecords({ payments, refunds, timezone }: DeskRecordsProps) {
  if (!payments.length && !refunds.length) return null;
  return (
    <div className="notice" role="note">
      {payments.length ? (
        <ul aria-label="Payments the clinic recorded">
          {payments.map((p) => <li key={p.id}>{formatDate(p.recorded_at, timezone)} · {DESK_METHODS[p.method ?? 'OTHER']} · {formatFee({ amount: p.amount_collected, currency: p.currency })}</li>)}
        </ul>
      ) : null}
      {refunds.length ? (
        <>
          <p id="given-back">Given back at the clinic</p>
          <ul aria-labelledby="given-back">
            {refunds.map((r) => <li key={r.id}>{formatDate(r.decided_at ?? r.requested_at, timezone)} · {DESK_METHODS[r.method]} · {formatFee(r)}</li>)}
          </ul>
        </>
      ) : null}
      <p>The clinic recorded these payments. If something is wrong, contact the clinic. This is not an official receipt.</p>
    </div>
  );
}
