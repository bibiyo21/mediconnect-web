'use client';

/**
 * Move a confirmed visit to a new time (6.3): pick, hold, then move. The server decides what may be
 * moved; the old time stays booked until it says the move was made.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { SlotPicker } from '@/components/patient/SlotPicker';
import { Button, Notice } from '@/components/ui';
import { ApiError, del, get, post, userMessage } from '@/lib/api';
import { formatFee, formatWhen, HOLD_ENDED, inDoubt, keepsKey, paysAtClinic, UNKNOWN_HOLD, useHoldRequest, useIdempotencyKey, type AppointmentDetail, type Hold } from '@/lib/appointments';
import { moveNote } from '@/lib/hmo';
import { NEXT_OPEN_DAYS, nextOpenWindow, openSlots, type AvailabilitySlot } from '@/lib/availability';
import { useSession } from '@/lib/session';

const UNKNOWN_MOVE = 'We do not know whether your appointment was moved. Press "Confirm new time" again; it will not move twice.';
const CHECK_TIME = 'We could not tell whether your earlier request moved this appointment. Check the time shown below.';

/** One plain message per reason code. `again`: another time may still work; otherwise the appointment cannot be moved here. */
const REFUSALS: Record<string, { text: string; again?: boolean }> = {
  reschedule_patient_only: { text: 'Only the patient or their guardian can move this appointment here. Contact the clinic.' },
  reschedule_not_confirmed: { text: 'Only a confirmed appointment can be moved. Its current status is shown below.' },
  reschedule_started: { text: 'This appointment has already started, so it cannot be moved. Contact the clinic.' },
  reschedule_window_closed: { text: 'It is now too close to the visit to move this paid appointment here. Contact the clinic.' },
  reschedule_other_patient: { text: 'The held time was for a different patient. Please choose a time again.', again: true },
  reschedule_other_service: { text: 'That time is for a different service. Choose another time. To change the service, contact the clinic.', again: true },
  reschedule_needs_approval: { text: 'The clinic approved this time, so it cannot be moved here. Ask the clinic for a new time, or cancel and book again.' },
  reschedule_terms_changed: { text: 'The clinic’s payment or approval rules for that time are different, so your visit was not moved. Choose another time, ask the clinic, or cancel and book again.', again: true },
  reschedule_price_differs: { text: 'The fee for this service has changed, so this appointment cannot be moved. Contact the clinic.' },
};

type Result = { tone: 'error' | 'success'; text: string };
type Props = {
  appointment: AppointmentDetail;
  /** No result: the patient kept the current time. `reload`: a move was sent, so the shown time may be old. */
  onClose: (result?: Result, reload?: boolean) => void | Promise<void>;
};

/** Only times of the same service mode (the server's `doctor_service_mode_id`) at the same place. */
function movable(slots: AvailabilitySlot[], a: AppointmentDetail) {
  return slots.filter((s) => s.doctor_service_mode_id === a.doctor_service_mode_id && (s.clinic_location_id ?? null) === (a.location?.id ?? null));
}

export function MoveAppointment({ appointment: a, onClose }: Props) {
  const { refresh } = useSession();
  const [slots, setSlots] = useState<AvailabilitySlot[] | 'loading' | 'error'>('loading');
  const [slotId, setSlotId] = useState<string | null>(null);
  const [date, setDate] = useState('');
  const [hold, setHold] = useState<Hold | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // An unanswered move: the hold must not be released until it is settled.
  const [moveUnknown, setMoveUnknown] = useState(false);
  const moveSent = useRef(false);
  const { holdUnknown, requestHold } = useHoldRequest();
  const moveKey = useIdempotencyKey();
  const heading = useRef<HTMLHeadingElement>(null);

  const load = useCallback(async () => {
    try {
      const data = await get('/doctors/{doctorId}/availability', { params: { doctorId: a.doctor.id }, query: nextOpenWindow() });
      setSlots(openSlots(data));
    } catch {
      setSlots('error');
    }
  }, [a.doctor.id]);

  useEffect(() => {
    // State is set after the request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  // Move focus to each new step.
  useEffect(() => {
    heading.current?.focus();
  }, [hold]);

  const startAgain = (why: string) => {
    setHold(null);
    setMoveUnknown(false);
    setSlotId(null);
    setMessage(why);
    setSlots('loading');
    void load();
  };

  const fail = (error: unknown) => {
    if (error instanceof ApiError && error.status === 401) void refresh();
    setMessage(userMessage(error));
  };

  /** Best effort: a hold we cannot release ends by itself. False: it was not released. */
  const release = async (held: Hold) => {
    try {
      await del('/availability/holds/{reservationId}', { params: { reservationId: held.reservation_id } });
      return true;
    } catch {
      return false;
    }
  };

  const chooseAnother = async (held: Hold) => {
    setBusy(true);
    const released = await release(held);
    setBusy(false);
    startAgain(`${released ? 'The new time was released.' : `The new time will be freed automatically at ${formatWhen(held.expires_at, a.timezone)}.`} Your appointment has not changed.`);
  };

  const holdTime = async (slot: AvailabilitySlot) => {
    setBusy(true);
    setMessage(null);
    try {
      setHold(await requestHold({ slot_id: slot.slot_id, patient_profile_id: a.patient.id }));
    } catch (error) {
      if (error instanceof ApiError && error.code === 'SLOT_UNAVAILABLE') startAgain(error.message);
      else if (inDoubt(error)) setMessage(UNKNOWN_HOLD);
      else fail(error);
    } finally {
      setBusy(false);
    }
  };

  const move = async (held: Hold) => {
    setBusy(true);
    setMessage(null);
    moveSent.current = true;
    try {
      const moved = await post('/appointments/{id}/reschedule', { reservation_id: held.reservation_id }, { params: { id: a.id }, idempotencyKey: moveKey.keyFor(held.reservation_id) });
      moveKey.settle();
      await onClose({ tone: 'success', text: `Your appointment was moved to ${formatWhen(moved.starts_at, moved.timezone)}.` });
    } catch (error) {
      moveKey.settle(error);
      // The same key can be sent again: keep the hold.
      if (keepsKey(error)) {
        if (inDoubt(error)) {
          setMoveUnknown(true);
          setMessage(UNKNOWN_MOVE);
        } else if (error instanceof ApiError && error.code === 'CONCURRENT_MODIFICATION') {
          setMessage('The appointment was being changed at the same time. Please press "Confirm new time" again.');
        } else {
          fail(error);
        }
        return;
      }
      // A final refusal leaves the new hold live, so give it back.
      await release(held);
      const refusal = error instanceof ApiError && error.reasonCode ? REFUSALS[error.reasonCode] : undefined;
      const gone = error instanceof ApiError && (error.code === 'SLOT_UNAVAILABLE' || error.status === 404);
      if (refusal) {
        if (refusal.again) startAgain(refusal.text);
        else await onClose({ tone: 'error', text: refusal.text });
      } else if (gone && moveUnknown) {
        await onClose({ tone: 'error', text: CHECK_TIME }, true);
      } else {
        startAgain(error instanceof ApiError && error.status === 404 ? HOLD_ENDED : userMessage(error));
      }
    } finally {
      setBusy(false);
    }
  };

  const list = movable(Array.isArray(slots) ? slots : [], a);
  const slot = list.find((s) => s.slot_id === slotId) ?? null;
  const place = a.location ? `${a.location.clinic_name}, ${a.location.name}` : 'Online';

  const keep = async () => {
    setBusy(true);
    // An unanswered hold has no id yet: the same request (same key) returns it, so it can be given back.
    if (holdUnknown && slot) await requestHold({ slot_id: slot.slot_id, patient_profile_id: a.patient.id }).then(release, () => false);
    await onClose(undefined, moveSent.current);
  };

  // Free cancellation is counted from the new start; it matters only where money was paid online.
  const paidOnline = a.payer_type !== 'HMO' && a.fee.amount > 0 && !paysAtClinic(a);
  // Not where moving can lose nothing: the fee is never returned (no time), or nothing is ever kept (free until the start).
  const until = a.cancellation_preview?.free_cancel_until;
  const nothingToLose = until === null || (!!until && !a.needs_rescheduling && Date.parse(until) === Date.parse(a.starts_at));

  if (hold) {
    return (
      <section className="booking" aria-labelledby="move">
        <h2 id="move" ref={heading} tabIndex={-1}>Check the new time</h2>
        {message ? <Notice tone="error">{message}</Notice> : null}
        <p role="status">The new time is held until <time dateTime={hold.expires_at}>{formatWhen(hold.expires_at, a.timezone)}</time>. Your current time stays booked until you confirm.</p>
        <dl className="facts">
          <dt>Current time</dt><dd>{formatWhen(a.starts_at, a.timezone)}</dd>
          <dt>New time</dt><dd>{formatWhen(hold.starts_at, a.timezone)}</dd>
          <dt>Where</dt><dd>{place}</dd>
          <dt>Fee</dt><dd>{formatFee(a.fee)} (unchanged)</dd>
        </dl>
        {paidOnline && !nothingToLose ? <p className="notice notice--warning" role="note">Free cancellation is counted from the new time, so after moving to a closer time you may no longer cancel for free.</p> : null}
        <div className="actions">
          <Button loading={busy} onClick={() => void move(hold)}>{busy ? 'Please wait…' : 'Confirm new time'}</Button>
          <Button variant="secondary" disabled={busy || moveUnknown} onClick={() => void chooseAnother(hold)}>Choose another time</Button>
        </div>
      </section>
    );
  }

  return (
    <section className="booking" aria-labelledby="move">
      <h2 id="move" ref={heading} tabIndex={-1}>Move this appointment</h2>
      <p className="muted small">Choose a new time with the same doctor, service and place. Times are in Philippine time and can change until you hold one. Your current time stays booked until you confirm.</p>
      {a.payer_type === 'HMO' ? <p className="muted small">{moveNote(Boolean(a.coverage?.self_pay_consented))}</p> : null}
      {message ? <Notice tone="error">{message}</Notice> : null}
      {slots === 'loading' ? <p role="status" className="muted">Loading times…</p> : null}
      {slots === 'error' ? (
        <>
          <Notice tone="error">We could not load the times. Check your connection and try again.</Notice>
          <Button variant="secondary" onClick={() => { setSlots('loading'); void load(); }}>Try again</Button>
        </>
      ) : null}
      {Array.isArray(slots) && list.length === 0 ? <p className="empty">No other times are listed for the next {NEXT_OPEN_DAYS / 7} weeks. Contact the clinic.</p> : null}
      <SlotPicker slots={list} date={date} selected={slot} disabled={holdUnknown} describe={(s) => ({ service: s.service_name, place, fee: null })}
        onDate={(d) => { setDate(d); setSlotId(null); }} onChoose={(id) => { setSlotId(id); setMessage(null); }} />
      {slot ? <p role="status">Chosen: {formatWhen(slot.starts_at, slot.timezone)}</p> : null}
      <div className="actions">
        {slot ? <Button loading={busy} onClick={() => void holdTime(slot)}>{busy ? 'Holding…' : holdUnknown ? 'Try again' : 'Hold this time'}</Button> : null}
        <Button variant="secondary" disabled={busy} onClick={() => void keep()}>Keep current time</Button>
      </div>
    </section>
  );
}
