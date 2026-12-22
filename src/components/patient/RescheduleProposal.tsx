'use client';

/**
 * A new time the clinic or doctor proposed (D-22b). Nothing moves until the patient or guardian accepts.
 * Only the actions the server lists are shown, and the offer is read again before the accept confirmation
 * and once more before the accept is sent.
 */
import { useEffect, useRef, useState } from 'react';
import { Button, Notice } from '@/components/ui';
import { ApiError, get, post, userMessage } from '@/lib/api';
import { formatWhen, freeCancelAfterAccept, inDoubt, keepsKey, useIdempotencyKey, type AppointmentDetail } from '@/lib/appointments';
import { moveNote } from '@/lib/hmo';
import { useSession } from '@/lib/session';

type Answer = 'accept' | 'decline';
type Result = { tone: 'error' | 'success'; text: string };

const CLOSED = 'This proposed time is no longer open. Check the time shown below.';
const CHANGED = 'The proposed time changed while you were looking. Check what is shown now.';
const RULE_CHANGED = 'What happens if you accept has changed. Read it again below before you accept. Nothing was sent.';
const CHECK = 'We could not tell whether your earlier answer went through. Check the time shown below.';
const UNKNOWN: Record<Answer, string> = {
  accept: 'We do not know whether your appointment was moved. Press "Yes, accept new time" again; it will not move twice. Or reload this page to see where it stands.',
  decline: 'We do not know whether your answer was received. Press "Yes, decline it" again; it will not be sent twice. Or reload this page to see where it stands.',
};
const REFUSALS: Record<string, string> = {
  proposal_closed: CLOSED,
  reschedule_patient_only: 'Only the patient or their guardian can answer this. Contact the clinic.',
  reschedule_not_confirmed: 'Only a confirmed appointment can be moved. Its current status is shown below.',
  reschedule_started: 'This appointment has already started, so it cannot be moved. Contact the clinic.',
  reschedule_price_differs: 'The fee for this service has changed, so this time cannot be accepted. Contact the clinic.',
};

/** No cancellation-fee line for an HMO visit with a fee: the server sends no time, and it is not "free". */
function cancelRule(a: AppointmentDetail, until: string | null): string {
  if (a.fee.amount === 0) return 'This appointment has no fee.';
  return a.payer_type === 'HMO' || !until ? '' : freeCancelAfterAccept(until, a.timezone);
}

type Props = {
  appointment: AppointmentDetail;
  /** The appointment as just read from the server. */
  onRead: (fresh: AppointmentDetail) => void;
  /** True while a confirmation is open, so that other changes are not offered next to it. */
  onAnswering: (answering: boolean) => void;
  /** The answer is settled, or the offer changed. `reload`: what is shown may be old. */
  onDone: (result: Result, reload: boolean) => void | Promise<void>;
};

export function RescheduleProposal({ appointment: a, onRead, onAnswering, onDone }: Props) {
  const { refresh } = useSession();
  const [step, setStep] = useState<Answer | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const key = useIdempotencyKey();
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);

  // Move focus to each new step, but not when the page first shows the offer.
  useEffect(() => {
    if (step) moved.current = true;
    if (moved.current) heading.current?.focus();
  }, [step]);

  const proposal = a.reschedule_proposal;
  if (!proposal) return null;
  const rule = cancelRule(a, proposal.free_cancel_until_if_accepted);

  const open = (next: Answer | null) => {
    setStep(next);
    setMessage(null);
    onAnswering(next !== null);
  };

  const fail = (error: unknown) => {
    if (error instanceof ApiError && error.status === 401) void refresh();
    setMessage(userMessage(error));
  };

  const readFresh = async () => (await get('/appointments/{id}', { params: { id: a.id } })) as AppointmentDetail;
  const stillAcceptable = (fresh: AppointmentDetail) => fresh.reschedule_proposal?.id === proposal.id && fresh.allowed_actions.includes('accept_reschedule');

  const review = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const fresh = await readFresh();
      onRead(fresh);
      if (stillAcceptable(fresh)) open('accept');
      else await onDone({ tone: 'error', text: fresh.reschedule_proposal ? CHANGED : CLOSED }, false);
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  };

  // The server judges the free-cancel rule when it accepts, so what is on screen must still hold.
  // False: send nothing.
  const confirmStillTrue = async () => {
    let fresh: AppointmentDetail;
    try {
      fresh = await readFresh();
    } catch (error) {
      fail(error);
      if (unknown) setMessage(UNKNOWN.accept);
      return false;
    }
    if (stillAcceptable(fresh)) {
      onRead(fresh);
      if (cancelRule(fresh, fresh.reschedule_proposal!.free_cancel_until_if_accepted) === rule) return true;
      setMessage(RULE_CHANGED);
      return false;
    }
    // Our unanswered try may be what closed the offer: the same key gets its answer and cannot move it again.
    if (unknown) return true;
    open(null);
    onRead(fresh);
    await onDone({ tone: 'error', text: fresh.reschedule_proposal ? CHANGED : CLOSED }, false);
    return false;
  };

  const send = async (answer: Answer) => {
    setBusy(true);
    setMessage(null);
    if (answer === 'accept' && !(await confirmStillTrue())) {
      setBusy(false);
      return;
    }
    const options = { params: { id: a.id, proposalId: proposal.id }, idempotencyKey: key.keyFor(`${answer}:${proposal.id}`) };
    try {
      let text = 'You declined the new time. Your appointment has not changed.';
      if (answer === 'accept') {
        const after = await post('/appointments/{id}/reschedule-proposals/{proposalId}/accept', undefined, options);
        text = `Your appointment was moved to ${formatWhen(after.starts_at, after.timezone)}.`;
      } else {
        await post('/appointments/{id}/reschedule-proposals/{proposalId}/decline', undefined, options);
      }
      key.settle();
      await onDone({ tone: 'success', text }, true);
    } catch (error) {
      key.settle(error);
      // The same key can be sent again: stay on this step.
      if (keepsKey(error)) {
        if (inDoubt(error)) {
          setUnknown(true);
          setMessage(UNKNOWN[answer]);
        } else if (error instanceof ApiError && error.code === 'CONCURRENT_MODIFICATION') {
          setMessage('The appointment was being changed at the same time. Please press the button again.');
        } else {
          fail(error);
        }
        return;
      }
      const api = error instanceof ApiError ? error : null;
      let text = (api?.reasonCode && REFUSALS[api.reasonCode]) || userMessage(error);
      if (api?.code === 'SLOT_UNAVAILABLE') text = 'The proposed time is no longer available. Contact the clinic.';
      else if (api?.status === 404) text = CLOSED;
      // After an unanswered try, "closed" may mean that our own answer closed it.
      if (unknown && (api?.reasonCode === 'proposal_closed' || api?.status === 404)) text = CHECK;
      await onDone({ tone: 'error', text }, true);
    } finally {
      setBusy(false);
    }
  };

  const mayAccept = a.allowed_actions.includes('accept_reschedule');
  const mayDecline = a.allowed_actions.includes('decline_reschedule');
  const who = proposal.proposed_by === 'DOCTOR' ? 'Your doctor' : 'The clinic';
  const title = step === 'accept' ? 'Accept this new time?' : step === 'decline' ? 'Decline this new time?' : `${who} proposed a new time`;

  return (
    <section className="booking" aria-labelledby="proposal">
      <h2 id="proposal" ref={heading} tabIndex={-1}>{title}</h2>
      {message ? <Notice tone="error">{message}</Notice> : null}
      <dl className="facts">
        <dt>Current time</dt><dd>{formatWhen(a.starts_at, a.timezone)}</dd>
        <dt>Proposed time</dt><dd>{formatWhen(proposal.starts_at, a.timezone)}</dd>
        <dt>Answer by</dt><dd><time dateTime={proposal.expires_at}>{formatWhen(proposal.expires_at, a.timezone)}</time></dd>
      </dl>
      {step === 'decline' ? (
        <p>The proposed time will be released. Your appointment stays as it is.</p>
      ) : (
        <>
          {rule ? <p>{rule}</p> : null}
          {a.payer_type === 'HMO' ? <p className="muted small">{moveNote(Boolean(a.coverage?.self_pay_consented))}</p> : null}
          <p className="muted small">Your appointment does not move unless you accept. If you do not answer in time, it stays as it is.</p>
        </>
      )}
      {!mayAccept && mayDecline ? <p>This proposed time can no longer be accepted. Contact the clinic.</p> : null}
      {step ? (
        <div className="actions">
          {a.allowed_actions.includes(`${step}_reschedule`) ? (
            <Button loading={busy} onClick={() => void send(step)}>{busy ? 'Please wait…' : step === 'accept' ? 'Yes, accept new time' : 'Yes, decline it'}</Button>
          ) : null}
          <Button variant="secondary" disabled={busy || unknown} onClick={() => open(null)}>Go back</Button>
        </div>
      ) : mayAccept || mayDecline ? (
        <div className="actions">
          {mayAccept ? <Button loading={busy} onClick={() => void review()}>{busy ? 'Checking…' : 'Accept new time'}</Button> : null}
          {mayDecline ? <Button variant="secondary" disabled={busy} onClick={() => open('decline')}>Decline</Button> : null}
        </div>
      ) : null}
    </section>
  );
}
