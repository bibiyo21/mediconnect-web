'use client';

/**
 * Pick a time, hold it, book it (W2). A hold names the patient, so who the visit is for is chosen
 * before the time is held. Nothing here is kept in browser storage; only the chosen slot is in the URL.
 */
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BookingTerms } from '@/components/patient/BookingTerms';
import { ExistingVisits } from '@/components/patient/ExistingVisits';
import { HmoChoice } from '@/components/patient/HmoChoice';
import { SlotPicker } from '@/components/patient/SlotPicker';
import { MoneyLines, UnpaidNotice, WaitingNotice } from '@/components/patient/VisitMoney';
import { Button, Notice, SelectField } from '@/components/ui';
import { ApiError, del, get, post, userMessage } from '@/lib/api';
import { formatFee, formatWhen, HOLD_ENDED, inDoubt, payBlockedText, paysAtClinic, STATUS_LABELS, UNKNOWN_HOLD, useHoldRequest, useIdempotencyKey, type Appointment, type Dependent, type Hold, type PayBlocked } from '@/lib/appointments';
import { COVERAGE_PENDING, NOT_ON_REGISTER } from '@/lib/hmo';
import { NEXT_OPEN_DAYS, nextOpenWindow, openSlots, type AvailabilitySlot } from '@/lib/availability';
import { signInHref, withNext } from '@/lib/next';
import { useSession } from '@/lib/session';
import { bookLabel, paidThenApproved, PAYMENT_CONFIRMS, readTerms, termsChanges, type PaymentChoice, type Terms } from '@/lib/terms';

type Service = { id: string; name: string; minutes: number; fee: string };
type Location = { id: string; label: string };
type Props = { doctorId: string; doctorName: string; services: Service[]; locations: Location[] };

/** The terms of the held time for one way of paying. `data` null: the server has none, so booking is as before. */
type TermsState = { payer: 'SELF_PAY' | 'HMO' } & ({ data: Terms | null } | { failed: true } | { loading: true });

/** What was held, as it was when the hold was asked for. The check screen reads only this, never the choices. */
type Held = Hold & { slot: AvailabilitySlot; patientId: string; patientName: string };

const CHECK_MINE = 'Check My appointments before booking again.';
const OUT_OF_DATE = 'This page is out of date, so nothing was booked. Reload the page, then try again.';
const unknownBooking = (button: string) => `We do not know whether your booking was made. Press "${button}" again (it will not book twice), or check My appointments.`;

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
  const [hold, setHold] = useState<Held | null>(null);
  const [payer, setPayer] = useState<'SELF_PAY' | 'HMO'>('SELF_PAY');
  const [cardId, setCardId] = useState('');
  const [booked, setBooked] = useState<Appointment | null>(null);
  // The accepted terms say that the clinic approves after the online payment. The booking's own answer does not.
  const [thenApproval, setThenApproval] = useState(false);
  // Whether the server offers payment for the booking, and why not. Unknown until the detail answers; the link waits for a yes.
  const [offer, setOffer] = useState<{ pay: boolean; reason?: PayBlocked } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // An unanswered booking: it must be settled before the time can be called released.
  const [bookUnknown, setBookUnknown] = useState(false);
  // The message on the list of times is good news ("released"), not an error.
  const [released, setReleased] = useState(false);
  const [staleCards, setStaleCards] = useState(0);
  const timesHeading = useRef<HTMLHeadingElement>(null);
  // Set when the patient is sent back to the times: the button they pressed is gone.
  const backToTimes = useRef(false);
  const { holdUnknown, requestHold } = useHoldRequest();
  const bookKey = useIdempotencyKey();
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const [terms, setTerms] = useState<TermsState | null>(null);
  const [choice, setChoice] = useState<PaymentChoice | ''>('');
  const [choiceMissing, setChoiceMissing] = useState(false);
  // What changed since the patient last saw the terms; null: nothing to tell. 'unread': refused, and the new terms are not read yet.
  const [changes, setChanges] = useState<string[] | 'unread' | null>(null);
  // The terms of a refused booking, kept until new ones of the same payer are read and compared with them.
  // 'none': it was refused (update_required) because none had been read.
  const refused = useRef<Terms | 'none' | null>(null);
  // Only the latest reading of the terms counts.
  const termsTurn = useRef(0);
  const signedIn = status === 'signedIn';

  const loadSlots = useCallback(async () => {
    try {
      const data = await get('/doctors/{doctorId}/availability', { params: { doctorId }, query: nextOpenWindow() });
      // In-person only: the server refuses online bookings for now.
      setSlots(openSlots(data).filter((s) => s.consultation_type === 'IN_PERSON'));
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

  // A new booking that waits for payment: ask the server whether it offers 'pay' before linking to it.
  const bookedId = booked?.status === 'PENDING_PAYMENT' ? booked.id : null;
  useEffect(() => {
    if (!bookedId) return;
    let live = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOffer(null);
    get('/appointments/{id}', { params: { id: bookedId } })
      .then((detail) => { if (live) setOffer({ pay: detail.allowed_actions.includes('pay'), reason: detail.pay_blocked_reason }); })
      .catch(() => { if (live) setOffer({ pay: false }); });
    return () => { live = false; };
  }, [bookedId]);

  // Move focus to the new step.
  useEffect(() => {
    if (hold || booked) stepHeading.current?.focus();
    else if (backToTimes.current) {
      backToTimes.current = false;
      timesHeading.current?.focus();
    }
  }, [hold, booked]);

  const choose = (id: string | null) => {
    setSlotId(id);
    setMessage(null);
    setReleased(false);
    window.history.replaceState(null, '', id ? `?slot=${encodeURIComponent(id)}` : window.location.pathname);
  };

  /** The time is gone: say why and show what is open now. */
  const startAgain = (why: string, good = false) => {
    backToTimes.current = true;
    setHold(null);
    setPayer('SELF_PAY');
    setCardId('');
    setBookUnknown(false);
    termsTurn.current++;
    setTerms(null);
    setChoice('');
    setChoiceMissing(false);
    setChanges(null);
    refused.current = null;
    choose(null);
    setMessage(why);
    setReleased(good);
    setSlots('loading');
    void loadSlots();
  };

  const fail = (error: unknown) => {
    // 401: the session ended; the shared state takes it from here and offers sign-in again.
    if (error instanceof ApiError && error.status === 401) void refresh();
    setMessage(userMessage(error));
  };

  /** Reads the terms of the held time. `gone`: the time can no longer be booked, and the patient is back at the times. */
  const loadTerms = async (held: Held, who: 'SELF_PAY' | 'HMO'): Promise<Terms | null | undefined | 'gone'> => {
    const mine = ++termsTurn.current;
    setTerms({ payer: who, loading: true });
    try {
      const data = await readTerms(held.reservation_id, who);
      if (mine !== termsTurn.current) return undefined;
      setTerms({ payer: who, data });
      const before = refused.current;
      if (before === 'none') {
        refused.current = null;
        setChanges(data ? [] : null);
        // Still no terms: only now is this page out of date.
        if (!data) setMessage(OUT_OF_DATE);
      } else if (before && (!data || data.payer_type === before.payer_type)) {
        refused.current = null;
        setChanges(data ? termsChanges(before, data, held.slot.timezone) : []);
      }
      return data;
    } catch (error) {
      if (mine !== termsTurn.current) return undefined;
      if (error instanceof ApiError && error.code === 'SLOT_UNAVAILABLE') {
        startAgain(error.message);
        return 'gone';
      }
      if (error instanceof ApiError && error.status === 401) void refresh();
      setTerms({ payer: who, failed: true });
      return undefined;
    }
  };

  const holdTime = async (slot: AvailabilitySlot) => {
    setBusy(true);
    setMessage(null);
    setReleased(false);
    const person = Array.isArray(dependents) ? dependents.find((d) => d.id === patientId) : undefined;
    const chosen = { slot, patientId, patientName: person ? `${person.first_name} ${person.last_name}` : 'Myself' };
    try {
      const held: Held = { ...(await requestHold({ slot_id: slot.slot_id, ...(patientId ? { patient_profile_id: patientId } : {}) })), ...chosen };
      // Read before the step is shown, so that nobody can book before the server has said what the terms are.
      if ((await loadTerms(held, 'SELF_PAY')) !== 'gone') setHold(held);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'SLOT_UNAVAILABLE') startAgain(error.message);
      else if (inDoubt(error)) setMessage(UNKNOWN_HOLD);
      else fail(error);
    } finally {
      setBusy(false);
    }
  };

  // Switched off: booking is as before, whoever pays. Otherwise the terms must be those of the way of paying on screen.
  const off = terms !== null && 'data' in terms && terms.data === null;
  const current = !off && terms?.payer === payer && 'data' in terms ? (terms.data ?? undefined) : undefined;
  const option = current ? (current.payment_options.length === 1 ? current.payment_options[0] : current.payment_options.find((o) => o.choice === choice)) : undefined;

  /** `leaving`: the patient wants another time while an earlier booking request is unanswered. */
  const book = async (held: Held, button: string, leaving = false) => {
    if (!off && !current) return;
    if (current && current.payment_options.length > 1 && !option) return setChoiceMissing(true);
    setBusy(true);
    setMessage(null);
    setChanges(null);
    try {
      const chosen = payer === 'HMO'
        ? { reservation_id: held.reservation_id, payer_type: 'HMO' as const, hmo_membership_id: cardId }
        : { reservation_id: held.reservation_id, payer_type: 'SELF_PAY' as const };
      const body = current ? { ...chosen, accepted_terms: current.terms_hash, ...(option ? { payment_choice: option.choice } : {}) } : chosen;
      const data = await post('/appointments', body, { idempotencyKey: bookKey.keyFor(JSON.stringify(body)) });
      bookKey.settle();
      if (leaving) setMessage('Your earlier request had booked this visit, so the time was not released. To give it up, open the appointment and cancel it.');
      setThenApproval(!!current && paidThenApproved(current, option));
      setBooked(data);
    } catch (error) {
      bookKey.settle(error);
      if (error instanceof ApiError && error.status === 401) void refresh();
      if (error instanceof ApiError && error.reasonCode === 'update_required') {
        // Nothing was booked. The clinic may have got rules of its own since this time was held: read them before saying anything.
        setBookUnknown(false);
        setChoice('');
        refused.current = 'none';
        setChanges('unread');
        await loadTerms(held, payer);
      } else if (error instanceof ApiError && error.reasonCode === 'terms_changed' && current) {
        // Nothing was booked. Read them again and ask again; the next press is a new request.
        setBookUnknown(false);
        setChoice('');
        refused.current = current;
        setChanges('unread');
        await loadTerms(held, payer);
      } else if (error instanceof ApiError && (error.code === 'SLOT_UNAVAILABLE' || error.status === 404)) {
        const why = error.status === 404 ? HOLD_ENDED : error.message;
        startAgain(bookUnknown || why.includes('already used') ? `${why} ${CHECK_MINE}` : why);
      } else if (error instanceof ApiError && error.status === 422) {
        setBookUnknown(false);
        if (error.reasonCode === 'hmo_not_on_register') {
          setCardId('');
          setStaleCards((n) => n + 1);
        }
        setMessage(error.reasonCode === 'hmo_not_on_register' ? NOT_ON_REGISTER : userMessage(error));
      } else if (bookUnknown || inDoubt(error)) {
        setBookUnknown(true);
        setMessage(leaving ? 'Your earlier request had booked this time, but we could not load the visit. Check My appointments.' : unknownBooking(button));
      } else if (error instanceof ApiError && error.code === 'CONCURRENT_MODIFICATION') {
        setMessage(`That time was busy for a moment. Please press "${button}" again.`);
      } else {
        setMessage(userMessage(error));
      }
    } finally {
      setBusy(false);
    }
  };

  /**
   * Leaving while a booking is unanswered. Releasing first means a request that never arrived cannot book later.
   * Only a 422 (the hold is already a booking) sends the request again, with the same key, to show that booking.
   */
  const abandon = async (held: Held, button: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await del('/availability/holds/{reservationId}', { params: { reservationId: held.reservation_id } });
      startAgain('The time was released. Your earlier booking request did not book a visit.', true);
    } catch (error) {
      if (error instanceof ApiError && error.status === 422) return await book(held, button, true);
      if (error instanceof ApiError && error.status === 401) void refresh();
      setMessage('We still do not know whether your booking was made, and we could not release this time. Try again, or check My appointments.');
    } finally {
      setBusy(false);
    }
  };

  const release = async (held: Held, timeZone: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await del('/availability/holds/{reservationId}', { params: { reservationId: held.reservation_id } });
      startAgain('The time was released.', true);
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
    const unpaid = booked.status === 'PENDING_PAYMENT';
    return (
      <section className="detail-section wrap" aria-labelledby="result">
        <h2 id="result" ref={stepHeading} tabIndex={-1}>{confirmed ? 'Appointment confirmed' : STATUS_LABELS[booked.status]}</h2>
        {message ? <Notice>{message}</Notice> : null}
        {unpaid ? <UnpaidNotice visit={booked} role="status" thenApproval={thenApproval} blocked={offer?.reason} /> : null}
        <dl className="facts">
          <dt>Reference</dt><dd>{booked.reference_code}</dd>
          <dt>Status</dt><dd>{STATUS_LABELS[booked.status]}</dd>
          <dt>When</dt><dd>{formatWhen(booked.starts_at, booked.timezone)}</dd>
          <dt>Patient</dt><dd>{booked.patient.first_name} {booked.patient.last_name}</dd>
          <dt>Fee</dt><dd>{formatFee(booked.fee)}</dd>
          <dt>Payment</dt><dd>{booked.payer_type === 'HMO' ? 'HMO' : 'I will pay myself'}</dd>
          <MoneyLines visit={booked} />
        </dl>
        <WaitingNotice visit={booked} />
        {confirmed && paysAtClinic(booked) ? <p className="notice" role="note">You pay at the clinic. You do not pay anything online.</p> : null}
        {booked.payer_type === 'HMO' ? <p className="notice notice--warning" role="status">{COVERAGE_PENDING}</p> : null}
        <p>
          {unpaid && offer?.pay
            ? <Link className="button" href={`/account/appointments/${booked.id}`}>Go to payment</Link>
            : <Link href={`/account/appointments/${booked.id}`}>View this appointment</Link>}
        </p>
        {unpaid && offer && !offer.pay && payBlockedText(offer.reason) ? <p role="status">{payBlockedText(offer.reason)}</p> : null}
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

  if (hold) {
    const info = describe(hold.slot);
    const free = info.fee === 'Free';
    const hmo = payer === 'HMO';
    const button = current ? bookLabel(current, option) : !hmo && !free && info.fee ? 'Reserve this time' : 'Book this time';
    // The terms give the price: shown under them for a priced self-pay visit, and as the listed fee for an HMO one.
    const priced = !hmo && !!current && current.consultation_fee.amount > 0;
    const termsFailed = !off && terms?.payer === payer && 'failed' in terms;
    const reading = !off && !current && !termsFailed;
    return (
      <section className="detail-section wrap" aria-labelledby="review">
        <h2 id="review" ref={stepHeading} tabIndex={-1}>Check and book</h2>
        <ExistingVisits doctorId={doctorId} />
        <p role="status">This time is held until <time dateTime={hold.expires_at}>{formatWhen(hold.expires_at, hold.slot.timezone)}</time>. If the hold ends first, choose a time again.</p>
        <dl className="facts">
          <dt>Doctor</dt><dd>{doctorName}</dd>
          <dt>When</dt><dd>{formatWhen(hold.starts_at, hold.slot.timezone)}</dd>
          <dt>Where</dt><dd>{info.place}</dd>
          <dt>Service</dt><dd>{info.service}</dd>
          <dt>Patient</dt><dd>{hold.patientName}</dd>
          {priced ? null : <><dt>Listed fee</dt><dd>{hmo && current ? formatFee(current.consultation_fee) : (info.fee ?? 'Not listed')}</dd></>}
        </dl>
        <HmoChoice
          // A different patient has different cards.
          key={hold.patientId}
          dependentId={hold.patientId}
          date={hold.slot.local_date}
          payer={payer}
          cardId={cardId}
          disabled={busy || bookUnknown}
          stale={staleCards}
          onPayer={(p) => {
            setPayer(p);
            setMessage(null);
            setChoice('');
            setChoiceMissing(false);
            setChanges(null);
            if (!off) void loadTerms(hold, p);
          }}
          onCard={(id) => { setCardId(id); setMessage(null); }}
        />
        {changes ? (
          <Notice tone="error">
            <p>The price or rules changed, so nothing was booked.{changes === 'unread' ? '' : ' Check the changes, then try again.'}</p>
            {changes !== 'unread' && changes.length > 0 ? <ul>{changes.map((c) => <li key={c}>{c}</li>)}</ul> : null}
          </Notice>
        ) : null}
        {reading ? <p role="status" className="muted">Checking the price and terms…</p> : null}
        {termsFailed ? (
          <>
            <Notice tone="error">We could not check the price and terms of this booking, so it cannot be booked yet.</Notice>
            <Button variant="secondary" onClick={() => void loadTerms(hold, payer)}>Check the terms again</Button>
          </>
        ) : null}
        {current && !hmo ? (
          <BookingTerms terms={current} option={option} timeZone={hold.slot.timezone} disabled={busy || bookUnknown} missing={choiceMissing}
            onChoose={(c) => { setChoice(c); setChoiceMissing(false); setMessage(null); }} />
        ) : null}
        {!off || free || hmo ? null : (
          <p className="notice notice--warning" role="note">
            {info.fee ? PAYMENT_CONFIRMS : `If this service has a fee: ${PAYMENT_CONFIRMS.charAt(0).toLowerCase()}${PAYMENT_CONFIRMS.slice(1)}`}
          </p>
        )}
        {message ? <Notice tone="error">{message}</Notice> : null}
        <div className="actions">
          <Button loading={busy} disabled={(hmo && !cardId) || (!off && !current)} onClick={() => void book(hold, button)}>{busy ? 'Please wait…' : button}</Button>
          <Button variant="secondary" disabled={busy} onClick={() => void (bookUnknown ? abandon(hold, button) : release(hold, hold.slot.timezone))}>Choose another time</Button>
        </div>
        <p><Link href="/account/appointments">My appointments</Link></p>
      </section>
    );
  }

  const here = `/book/${doctorId}${slot ? `?slot=${slot.slot_id}` : ''}`;

  return (
    <section className="detail-section wrap" aria-labelledby="times">
      <h2 id="times" ref={timesHeading} tabIndex={-1}>Choose a time</h2>
      <p className="muted small">In-person visits only; online consultations cannot be booked yet. Times are in Philippine time and can change until you hold one. If you pay for a visit yourself and it has to be paid online, it is confirmed only after you pay. Online payment is still being set up and may not work yet.</p>
      {message ? <Notice tone={released ? 'success' : 'error'}>{message}</Notice> : null}
      {signedIn ? <ExistingVisits doctorId={doctorId} /> : null}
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

      <SlotPicker slots={list} date={date} selected={slot} disabled={busy || holdUnknown} describe={describe}
        onDate={(d) => { setDate(d); choose(null); }} onChoose={choose} />

      {slot ? (
        <div className="booking">
          <p role="status">Chosen: {formatWhen(slot.starts_at, slot.timezone)}</p>
          {signedIn ? (
            <>
              <SelectField label="Who is the visit for?" value={patientId} disabled={busy || holdUnknown} onChange={(e) => setPatientId(e.target.value)}>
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
