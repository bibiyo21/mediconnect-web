'use client';

/**
 * Pick a time, hold it, book it (W2). A hold names the patient, so who the visit is for is chosen
 * before the time is held. Nothing here is kept in browser storage; only the chosen slot is in the URL.
 */
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Notice, SelectField } from '@/components/ui';
import { ApiError, del, get, post, userMessage, type PostData } from '@/lib/api';
import { formatDate, formatFee, formatTime, formatWhen, outcomeUnknown, STATUS_LABELS, unpaidMessage, useIdempotencyKey, type Appointment, type Dependent } from '@/lib/appointments';
import { NEXT_OPEN_DAYS, nextOpenWindow, readSlots, type AvailabilitySlot } from '@/lib/availability';
import { signInHref, withNext } from '@/lib/next';
import { useSession } from '@/lib/session';

type Service = { id: string; name: string; minutes: number; fee: string };
type Location = { id: string; label: string };
type Props = { doctorId: string; doctorName: string; services: Service[]; locations: Location[] };
type Hold = PostData<'/availability/holds'>;

const HOLD_ENDED = 'Your hold on this time has ended. Please choose a time again.';
const UNKNOWN_HOLD = 'We do not know whether the time was held. Press "Try again"; it will not hold it twice.';
const CHECK_MINE = 'Check My appointments before booking again.';
const unknownBooking = (button: string) => `We do not know whether your booking was made. Press "${button}" again (it will not book twice), or check My appointments.`;
/** The request may still have done its work, or be doing it now. */
const inDoubt = (error: unknown) => outcomeUnknown(error) || (error instanceof ApiError && error.code === 'IDEMPOTENCY_IN_PROGRESS');

export function BookingFlow(props: Props) {
  const { status, account } = useSession();
  // From the router, not window.location: after a client-side return from sign-in the address bar lags the first render.
  const slot = useSearchParams().get('slot');
  if (status === 'loading') return <p role="status" className="muted">Loading…</p>;
  // Remounts when the signed-in account changes, so nothing chosen for one person carries over.
  return <Booking key={account?.id ?? 'guest'} initialSlot={slot} {...props} />;
}

function Booking({ doctorId, doctorName, services, locations, initialSlot }: Props & { initialSlot: string | null }) {
  const { status, notice, refresh } = useSession();
  const [slots, setSlots] = useState<AvailabilitySlot[] | 'loading' | 'error'>('loading');
  const [slotId, setSlotId] = useState(initialSlot);
  const [date, setDate] = useState('');
  const [dependents, setDependents] = useState<Dependent[] | 'error'>([]);
  const [patientId, setPatientId] = useState('');
  const [hold, setHold] = useState<Hold | null>(null);
  const [booked, setBooked] = useState<Appointment | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // An unanswered hold locks the choice, so the same request is the only one that can be resent.
  const [holdUnknown, setHoldUnknown] = useState(false);
  // An unanswered booking: it must be settled before the time can be called released.
  const [bookUnknown, setBookUnknown] = useState(false);
  const [releaseBlocked, setReleaseBlocked] = useState(false);
  const holdKey = useIdempotencyKey();
  const bookKey = useIdempotencyKey();
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const signedIn = status === 'signedIn';

  const loadSlots = useCallback(async () => {
    try {
      const data = await get('/doctors/{doctorId}/availability', { params: { doctorId }, query: nextOpenWindow() });
      const now = Date.now();
      // In-person only: the server refuses online bookings for now.
      setSlots(readSlots(data).filter((s) => s.consultation_type === 'IN_PERSON' && Date.parse(s.starts_at) > now).sort((a, b) => a.starts_at.localeCompare(b.starts_at)));
    } catch {
      setSlots('error');
    }
  }, [doctorId]);

  const loadDependents = useCallback(async () => {
    try {
      setDependents(await get('/patients/me/dependents'));
    } catch {
      setDependents('error');
    }
  }, []);

  useEffect(() => {
    // State is set after the requests resolve.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadSlots();
  }, [loadSlots]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (signedIn) void loadDependents();
  }, [signedIn, loadDependents]);

  // Move focus to the new step.
  useEffect(() => {
    if (hold || booked) stepHeading.current?.focus();
  }, [hold, booked]);

  const choose = (id: string | null) => {
    setSlotId(id);
    setMessage(null);
    window.history.replaceState(null, '', id ? `?slot=${encodeURIComponent(id)}` : window.location.pathname);
  };

  /** The time is gone: say why and show what is open now. */
  const startAgain = (why: string) => {
    setHold(null);
    setBookUnknown(false);
    setReleaseBlocked(false);
    choose(null);
    setMessage(why);
    setSlots('loading');
    void loadSlots();
  };

  const fail = (error: unknown) => {
    // 401: the session ended; the shared state takes it from here and offers sign-in again.
    if (error instanceof ApiError && error.status === 401) void refresh();
    setMessage(userMessage(error));
  };

  const holdTime = async (slot: AvailabilitySlot) => {
    setBusy(true);
    setMessage(null);
    const body = { slot_id: slot.slot_id, ...(patientId ? { patient_profile_id: patientId } : {}) };
    try {
      const data = await post('/availability/holds', body, { idempotencyKey: holdKey.keyFor(JSON.stringify(body)) });
      holdKey.settle();
      setHoldUnknown(false);
      setHold(data);
    } catch (error) {
      holdKey.settle(error);
      if (error instanceof ApiError && error.code === 'SLOT_UNAVAILABLE') {
        setHoldUnknown(false);
        startAgain(error.message);
      } else if (inDoubt(error)) {
        setHoldUnknown(true);
        setMessage(UNKNOWN_HOLD);
      } else {
        // A validation refusal is final; any other (429, 419) says nothing about the earlier request.
        if (error instanceof ApiError && error.status === 422) setHoldUnknown(false);
        fail(error);
      }
    } finally {
      setBusy(false);
    }
  };

  /** `leaving`: the patient wants another time while an earlier booking request is unanswered. */
  const book = async (held: Hold, button: string, leaving = false) => {
    setBusy(true);
    setMessage(null);
    setReleaseBlocked(false);
    try {
      const data = await post('/appointments', { reservation_id: held.reservation_id, payer_type: 'SELF_PAY' }, { idempotencyKey: bookKey.keyFor(held.reservation_id) });
      bookKey.settle();
      if (leaving) setMessage('Your earlier request is saved below, so the time was not released. To give it up, open the appointment and cancel it.');
      setBooked(data);
    } catch (error) {
      bookKey.settle(error);
      if (error instanceof ApiError && error.status === 401) void refresh();
      if (error instanceof ApiError && (error.code === 'SLOT_UNAVAILABLE' || error.status === 404)) {
        const why = error.status === 404 ? HOLD_ENDED : error.message;
        startAgain(bookUnknown || why.includes('already used') ? `${why} ${CHECK_MINE}` : why);
      } else if (error instanceof ApiError && error.status === 422) {
        setBookUnknown(false);
        setMessage(userMessage(error));
      } else if (bookUnknown || inDoubt(error)) {
        setBookUnknown(true);
        setReleaseBlocked(leaving);
        setMessage(leaving ? 'We still do not know whether your booking was made, so we have not released this time. Check My appointments first.' : unknownBooking(button));
      } else if (error instanceof ApiError && error.code === 'CONCURRENT_MODIFICATION') {
        setMessage(`That time was busy for a moment. Please press "${button}" again.`);
      } else {
        setMessage(userMessage(error));
      }
    } finally {
      setBusy(false);
    }
  };

  const release = async (held: Hold, timeZone: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await del('/availability/holds/{reservationId}', { params: { reservationId: held.reservation_id } });
      startAgain('The time was released.');
    } catch (error) {
      // 422: this hold is already a booking.
      if (error instanceof ApiError && error.status === 422) setMessage(`${userMessage(error)} Check My appointments.`);
      else {
        if (error instanceof ApiError && error.status === 401) void refresh();
        startAgain(`We could not release it; it is released automatically at ${formatWhen(held.expires_at, timeZone)}.`);
      }
    } finally {
      setBusy(false);
    }
  };

  if (booked) {
    const confirmed = booked.status === 'CONFIRMED';
    return (
      <section className="detail-section wrap" aria-labelledby="result">
        <h2 id="result" ref={stepHeading} tabIndex={-1}>{confirmed ? 'Appointment confirmed' : STATUS_LABELS[booked.status]}</h2>
        {message ? <Notice>{message}</Notice> : null}
        {booked.status === 'PENDING_PAYMENT' ? <p className="notice notice--warning" role="status">{unpaidMessage(booked.hold_expires_at, booked.timezone)}</p> : null}
        <dl className="facts">
          <dt>Reference</dt><dd>{booked.reference_code}</dd>
          <dt>Status</dt><dd>{STATUS_LABELS[booked.status]}</dd>
          <dt>When</dt><dd>{formatWhen(booked.starts_at, booked.timezone)}</dd>
          <dt>Patient</dt><dd>{booked.patient.first_name} {booked.patient.last_name}</dd>
          <dt>Fee</dt><dd>{formatFee(booked.fee)}</dd>
        </dl>
        <p><Link href={`/account/appointments/${booked.id}`}>View this appointment</Link></p>
      </section>
    );
  }

  const list = Array.isArray(slots) ? slots : [];
  const slot = list.find((s) => s.slot_id === slotId) ?? null;
  const describe = (s: AvailabilitySlot) => {
    const service = services.find((x) => x.id === s.doctor_service_id);
    return {
      service: service ? `${service.name}, ${service.minutes} min` : s.service_name,
      fee: service?.fee ?? null,
      place: locations.find((l) => l.id === s.clinic_location_id)?.label ?? 'Clinic location not listed',
    };
  };

  if (hold && slot) {
    const info = describe(slot);
    const patient = Array.isArray(dependents) ? dependents.find((d) => d.id === patientId) : undefined;
    const free = info.fee === 'Free';
    const button = !free && info.fee ? 'Reserve this time' : 'Book this time';
    return (
      <section className="detail-section wrap" aria-labelledby="review">
        <h2 id="review" ref={stepHeading} tabIndex={-1}>Check and book</h2>
        {message ? <Notice tone="error">{message}</Notice> : null}
        <p role="status">This time is held until <time dateTime={hold.expires_at}>{formatWhen(hold.expires_at, slot.timezone)}</time>. If the hold ends first, choose a time again.</p>
        <dl className="facts">
          <dt>Doctor</dt><dd>{doctorName}</dd>
          <dt>When</dt><dd>{formatWhen(hold.starts_at, slot.timezone)}</dd>
          <dt>Where</dt><dd>{info.place}</dd>
          <dt>Service</dt><dd>{info.service}</dd>
          <dt>Patient</dt><dd>{patient ? `${patient.first_name} ${patient.last_name}` : 'Myself'}</dd>
          <dt>Payment</dt><dd>Self-pay{info.fee ? `. Listed fee: ${info.fee}` : ''}</dd>
        </dl>
        {free ? null : (
          <p className="notice notice--warning" role="note">
            {info.fee ? '' : 'If this service has a fee: '}Online payment is not available yet. If you reserve this time, it will be released at {formatWhen(hold.expires_at, slot.timezone)} and you will not have a visit. Contact the clinic to book a visit.
          </p>
        )}
        <p className="muted small">HMO cannot be used for booking here yet.</p>
        <div className="actions">
          <Button loading={busy} onClick={() => void book(hold, button)}>{busy ? 'Please wait…' : button}</Button>
          <Button variant="secondary" disabled={busy || releaseBlocked} onClick={() => void (bookUnknown ? book(hold, button, true) : release(hold, slot.timezone))}>Choose another time</Button>
        </div>
        <p><Link href="/account/appointments">My appointments</Link></p>
      </section>
    );
  }

  const dates = [...new Set(list.map((s) => s.local_date))];
  const day = dates.includes(date) ? date : (slot?.local_date ?? dates[0] ?? '');
  const groups = new Map<string, AvailabilitySlot[]>();
  for (const s of list.filter((x) => x.local_date === day)) {
    const key = `${s.doctor_service_id}|${s.clinic_location_id}`;
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  const here = `/book/${doctorId}${slot ? `?slot=${slot.slot_id}` : ''}`;

  return (
    <section className="detail-section wrap" aria-labelledby="times">
      <h2 id="times">Choose a time</h2>
      <p className="muted small">In-person visits only; online consultations cannot be booked yet. Times are in Philippine time and can change until you hold one. Online payment is not available yet, so a service with a fee cannot be booked.</p>
      {message ? <Notice tone="error">{message}</Notice> : null}
      {message?.includes('My appointments') ? <p><Link href="/account/appointments">My appointments</Link></p> : null}
      {slots === 'loading' ? <p role="status" className="muted">Loading times…</p> : null}
      {slots === 'error' ? (
        <>
          <Notice tone="error">We could not load the times. Check your connection and try again.</Notice>
          <Button variant="secondary" onClick={() => { setSlots('loading'); void loadSlots(); }}>Try again</Button>
        </>
      ) : null}
      {Array.isArray(slots) && slots.length === 0 ? (
        <p className="empty">No in-person times are listed for the next {NEXT_OPEN_DAYS / 7} weeks. The clinic may have other times or walk-ins.</p>
      ) : null}
      {Array.isArray(slots) && slotId && !slot && slots.length > 0 ? <p role="status">The time you chose is no longer listed. Please choose another.</p> : null}

      {dates.length > 0 ? (
        <div className="booking">
          <SelectField label="Date" value={day} disabled={holdUnknown} onChange={(e) => { setDate(e.target.value); choose(null); }}>
            {dates.map((d) => <option key={d} value={d}>{formatDate(`${d}T00:00:00Z`, 'UTC')}</option>)}
          </SelectField>
          {[...groups].map(([key, times]) => {
            const info = describe(times[0]);
            return (
              <div key={key} role="group" aria-label={`${info.service} at ${info.place}`} className="directory-card">
                <h3>{info.service}</h3>
                <p className="muted">{info.place}</p>
                {info.fee ? <p>Listed fee: {info.fee}</p> : null}
                <ul className="slot-list">
                  {times.map((s) => (
                    <li key={s.slot_id}>
                      <button type="button" className="slot" disabled={holdUnknown} aria-pressed={s.slot_id === slot?.slot_id} onClick={() => choose(s.slot_id)}>{formatTime(s.starts_at, s.timezone)}</button>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      ) : null}

      {slot ? (
        <div className="booking">
          <p role="status">Chosen: {formatWhen(slot.starts_at, slot.timezone)}</p>
          {signedIn ? (
            <>
              <SelectField label="Who is the visit for?" value={patientId} disabled={holdUnknown} onChange={(e) => setPatientId(e.target.value)}>
                <option value="">Myself</option>
                {Array.isArray(dependents) ? dependents.map((d) => <option key={d.id} value={d.id}>{d.first_name} {d.last_name}</option>) : null}
              </SelectField>
              {dependents === 'error' ? (
                <>
                  <Notice tone="error">We could not load your family members. You can still book for yourself.</Notice>
                  <Button variant="secondary" onClick={() => void loadDependents()}>Load family members again</Button>
                </>
              ) : null}
              <Button loading={busy} onClick={() => void holdTime(slot)}>{busy ? 'Holding…' : holdUnknown ? 'Try again' : 'Hold this time'}</Button>
            </>
          ) : status === 'unavailable' ? (
            <>
              <Notice tone="error">We could not check whether you are signed in.</Notice>
              <Button variant="secondary" onClick={() => void refresh()}>Try again</Button>
            </>
          ) : (
            <>
              {notice ? <Notice>{notice}</Notice> : null}
              <p>Sign in to hold this time. You will come back here.</p>
              <div className="actions">
                <Link className="button" href={signInHref(here)}>Sign in to continue</Link>
                <Link href={withNext('/register', `?next=${encodeURIComponent(here)}`)}>Create an account</Link>
              </div>
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}
