'use client';

/**
 * The patient's and dependents' HMO cards. The number is only ever typed here: the server returns it masked,
 * and nothing is kept in browser storage.
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { HmoPicker } from '@/components/HmoPicker';
import { Button, Notice, SelectField, TextField, useFocusFirstError } from '@/components/ui';
import { API_URL, ApiError, del, get, getPage, patch, post, serverFieldErrors, userMessage } from '@/lib/api';
import { inDoubt, useIdempotencyKey, type Dependent } from '@/lib/appointments';
import { cardLabel, type Membership, REGULATOR_WARNING } from '@/lib/hmo';
import { useSession } from '@/lib/session';
import type { components } from '@mediconnect/api-types';

type Data = { cards: Membership[]; selfId: string; dependents: Dependent[] } | 'loading' | { error: string };
type Editing = null | 'new' | Membership;

export function HmoCards() {
  const { refresh } = useSession();
  const [data, setData] = useState<Data>('loading');
  const [editing, setEditing] = useState<Editing>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // The card whose removal was called off: focus goes back to its Remove button.
  const [kept, setKept] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  const fail = useCallback((error: unknown) => {
    if (error instanceof ApiError && error.status === 401) void refresh();
    return userMessage(error);
  }, [refresh]);

  const load = useCallback(async () => {
    try {
      const [page, me, dependents] = await Promise.all([
        getPage('/patients/me/hmo-memberships', { query: { per_page: '100' } }),
        get('/patients/me'),
        get('/patients/me/dependents'),
      ]);
      setData({ cards: page.data, selfId: me.id, dependents });
    } catch (error) {
      setData({ error: fail(error) });
    }
  }, [fail]);

  useEffect(() => {
    // State is set after the requests resolve.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  if (data === 'loading') return <><h1>HMO cards</h1><p role="status" className="muted">Loading your HMO cards…</p></>;
  if ('error' in data) {
    return (
      <>
        <h1>HMO cards</h1>
        <Notice tone="error">{data.error}</Notice>
        <Button variant="secondary" onClick={() => { setData('loading'); void load(); }}>Try again</Button>
      </>
    );
  }

  const whose = (id: string) => {
    const d = data.dependents.find((x) => x.id === id);
    if (d) return `${d.first_name} ${d.last_name}`;
    return id === data.selfId ? 'Myself' : 'a dependent';
  };

  const done = async (text: string) => {
    setEditing(null);
    setRemoving(null);
    setMessage({ tone: 'success', text });
    await load();
    heading.current?.focus();
  };

  const remove = async (card: Membership) => {
    setBusy(true);
    setMessage(null);
    try {
      await del('/patients/me/hmo-memberships/{id}', { params: { id: card.id } });
      await done('The card was removed.');
    } catch (error) {
      setMessage({ tone: 'error', text: fail(error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="wrap">
      <h1 ref={heading} tabIndex={-1}>HMO cards</h1>
      <p className="muted">Saving a card does not mean you are covered. A clinic confirms coverage for each visit.</p>
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}

      {editing ? (
        <CardForm
          key={editing === 'new' ? 'new' : editing.id}
          card={editing === 'new' ? null : editing}
          selfId={data.selfId}
          dependents={data.dependents}
          cards={data.cards}
          onFail={fail}
          onDone={done}
          onClose={() => { setEditing(null); heading.current?.focus(); }}
        />
      ) : (
        <p><Button onClick={() => { setEditing('new'); setMessage(null); }}>Add a card</Button></p>
      )}

      {data.cards.length === 0 ? <p className="empty">You have no saved HMO cards.</p> : null}
      <ul className="directory-list">
        {data.cards.map((c) => (
          <li key={c.id} className="directory-card">
            <h2>{c.hmo?.name ?? c.submission?.submitted_name ?? 'HMO'}</h2>
            <p>Card {c.membership_number_masked}{c.plan ? ` · ${c.plan.name}` : ''}</p>
            <p>{c.member_name} <span className="muted">(for {whose(c.patient_profile_id)})</span></p>
            {c.valid_until ? <p className="muted small">{c.expired ? 'Expired on' : 'Valid until'} {c.valid_until}</p> : null}
            {c.hmo?.regulator_not_listed ? <p className="notice notice--warning" role="note">{REGULATOR_WARNING}</p> : null}
            {c.submission?.pending_review ? <p className="notice notice--warning" role="note">This HMO is being reviewed. It is not a listed or accredited HMO, so the card cannot be used to book.</p> : null}
            {!c.hmo && c.submission && !c.submission.pending_review ? (
              <p className="notice notice--warning" role="note">{c.submission.status === 'REJECTED' ? 'This HMO name is not on our list, so the card cannot be used to book.' : 'This card is already saved under the listed HMO. Use that one to book.'}</p>
            ) : null}
            {removing === c.id ? (
              <div role="group" aria-labelledby={`remove-${c.id}`}>
                <p id={`remove-${c.id}`}>Remove this card<span className="sr-only">, {cardLabel(c)}</span>? Past bookings keep their record of it. If an upcoming visit uses this card, the clinic cannot confirm its coverage including after you move that visit.</p>
                <div className="actions">
                  <Button loading={busy} onClick={() => void remove(c)} autoFocus>{busy ? 'Removing…' : 'Yes, remove it'}</Button>
                  <Button variant="secondary" disabled={busy} onClick={() => { setKept(c.id); setRemoving(null); }}>Keep it</Button>
                </div>
              </div>
            ) : (
              <div className="actions">
                <Button variant="secondary" onClick={() => { setEditing(c); setMessage(null); }}>Edit<span className="sr-only"> {cardLabel(c)}</span></Button>
                <Button variant="secondary" autoFocus={kept === c.id} onClick={() => { setKept(null); setRemoving(c.id); setMessage(null); }}>Remove<span className="sr-only"> {cardLabel(c)}</span></Button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

type Relationship = NonNullable<components['schemas']['StoreMembershipRequest']['relationship_to_principal']>;
const RELATIONSHIPS: Record<Relationship, string> = { SELF: 'This is the principal member', SPOUSE: 'Spouse', CHILD: 'Child', PARENT: 'Parent', OTHER: 'Other' };

type Submitted = { id: string; name: string };
type Candidate = { hmo_id: string; name: string; regulator_not_listed: boolean };

/** "My HMO is not listed" (CLAUDE.md §13.5): sends the name for review. Nothing sent here is ever shown as accredited. */
function UnlistedHmo({ chosenId, submitted, onFail, onListed, onSubmitted }: {
  chosenId: string;
  submitted: Submitted | null;
  onFail: (error: unknown) => string;
  onListed: (id: string, name: string) => void;
  onSubmitted: (submission: Submitted) => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  // The HMO we chose for the patient; the note goes once they pick another.
  const [matched, setMatched] = useState<{ id: string; name: string; flagged: boolean } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const key = useIdempotencyKey();

  const choose = (id: string, hmoName: string, flagged: boolean) => {
    setOpen(false);
    setCandidates([]);
    setMatched({ id, name: hmoName, flagged });
    onListed(id, hmoName);
  };

  // The name is matched first, and sent for review only when nothing listed fits or the patient says none does (§13.5).
  const send = async (noneOfThese = false) => {
    if (busy) return;
    const input = name.trim();
    if (input.length < 2) return setError('Enter the HMO name.');
    setBusy(true);
    setError('');
    setMatched(null);
    try {
      if (!noneOfThese) {
        const match = await post('/hmos/match', { input });
        if (match.outcome === 'EXACT') return choose(match.candidates[0].hmo_id, match.candidates[0].name, match.candidates[0].regulator_not_listed);
        if (match.outcome === 'CANDIDATES') return setCandidates(match.candidates);
      }
      const data = await post('/hmos/submissions', { input }, { idempotencyKey: key.keyFor(input) });
      key.settle();
      if (data.outcome === 'MATCHED' && data.hmo) return choose(data.hmo.id, data.hmo.name, data.hmo.regulator_not_listed);
      if (data.submission) {
        setOpen(false);
        setCandidates([]);
        onSubmitted({ id: data.submission.id, name: input });
      }
    } catch (failure) {
      key.settle(failure);
      setError(serverFieldErrors(failure, { input: 'input' }).input ?? onFail(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {matched && matched.id === chosenId ? <p role="status">{matched.name} is on our list, so we chose it for you.{matched.flagged ? ` ${REGULATOR_WARNING}` : ''}</p> : null}
      {submitted ? <p className="notice notice--warning" role="status">We sent “{submitted.name}” for review. It is not a listed or accredited HMO. You can save your card, but you cannot book with it while it is being reviewed.</p> : null}
      {open ? (
        <>
          <TextField
            label="HMO name, as written on your card"
            value={name}
            maxLength={200}
            autoComplete="off"
            autoFocus
            error={error}
            onChange={(e) => { setName(e.target.value); setCandidates([]); }}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void send(); } }}
          />
          <p className="muted small">Enter the name only. Do not include your card number.</p>
          {candidates.length > 0 ? (
            <div role="group" aria-label="Listed HMOs with a similar name">
              <p className="small" role="status">Did you mean one of these listed HMOs?</p>
              <div className="actions">
                {candidates.map((c) => <Button key={c.hmo_id} type="button" variant="secondary" disabled={busy} onClick={() => choose(c.hmo_id, c.name, c.regulator_not_listed)}>Use {c.name}</Button>)}
                <Button type="button" variant="secondary" loading={busy} onClick={() => void send(true)}>None of these, send for review</Button>
              </div>
            </div>
          ) : (
            <p><Button type="button" variant="secondary" loading={busy} onClick={() => void send()}>{busy ? 'Sending…' : 'Send for review'}</Button></p>
          )}
        </>
      ) : (
        <p><Button type="button" variant="secondary" onClick={() => setOpen(true)}>My HMO is not listed</Button></p>
      )}
    </>
  );
}

type FormProps = {
  card: Membership | null;
  selfId: string;
  dependents: Dependent[];
  cards: Membership[];
  onFail: (error: unknown) => string;
  onDone: (text: string) => Promise<void>;
  onClose: () => void;
};

const FIELDS = { patient_profile_id: 'patient', hmo_id: 'hmo', hmo_plan_id: 'plan', membership_number: 'number', member_name: 'member', relationship_to_principal: 'relationship', principal_member_id: 'principal', valid_from: 'from', valid_until: 'until' };

function CardForm({ card, selfId, dependents, cards, onFail, onDone, onClose }: FormProps) {
  const [patient, setPatient] = useState(card?.patient_profile_id ?? selfId);
  const [hmoId, setHmoId] = useState(card?.hmo?.id ?? '');
  const [hmoName, setHmoName] = useState('');
  // An HMO that is not on the list, sent for review. The card is saved against it instead of an HMO.
  const [submitted, setSubmitted] = useState<Submitted | null>(null);
  const [relationship, setRelationship] = useState<string>(card?.relationship_to_principal ?? '');
  const [principal, setPrincipal] = useState<string>(card?.principal_member_id ?? '');
  const [plans, setPlans] = useState<{ hmoId: string; list: { id: string; name: string }[] }>({ hmoId: '', list: [] });
  const [plan, setPlan] = useState(card?.plan?.id ?? '');
  const [number, setNumber] = useState('');
  const [member, setMember] = useState(card?.member_name ?? '');
  const [from, setFrom] = useState(card?.valid_from ?? '');
  const [until, setUntil] = useState(card?.valid_until ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const form = useFocusFirstError(errors);
  const key = useIdempotencyKey();

  useEffect(() => {
    if (!hmoId) return;
    let live = true;
    get('/hmos/{id}/plans', { params: { id: hmoId } })
      .then((list) => { if (live) setPlans({ hmoId, list }); })
      .catch(() => { if (live) setPlans({ hmoId, list: [] }); }); // the plan is optional
    return () => { live = false; };
  }, [hmoId]);

  const planList = plans.hmoId === hmoId ? plans.list : [];
  const submissionId = card ? (card.hmo ? '' : card.submission?.id ?? '') : submitted?.id ?? '';
  // The server takes a principal's card only under the same HMO (or the same submission).
  const principalCards = cards.filter((c) => c.id !== card?.id && (submissionId ? !c.hmo && c.submission?.id === submissionId : Boolean(hmoId) && c.hmo?.id === hmoId));
  const dependent = relationship !== '' && relationship !== 'SELF';
  const principalId = dependent && principalCards.some((c) => c.id === principal) ? principal : '';

  const chooseHmo = (id: string, name = '') => {
    setHmoId(id);
    setHmoName(name);
    setSubmitted(null);
    setPlan('');
    setPrincipal('');
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const missing: Record<string, string> = {};
    if (!card && !hmoId && !submitted) missing.hmo = 'Choose an HMO, or send us its name if it is not listed.';
    if (!card && !number.trim()) missing.number = 'Enter the card number.';
    if (member.trim().length < 2) missing.member = 'Enter the name on the card.';
    setErrors(missing);
    setMessage(null);
    if (Object.keys(missing).length) return;
    setBusy(true);
    try {
      if (card) {
        // Only what changed: a card in use by an open coverage check refuses changes to what the clinic saw.
        const body = {
          ...(number.trim() ? { membership_number: number.trim() } : {}),
          ...(member.trim() !== card.member_name ? { member_name: member.trim() } : {}),
          ...(plan !== (card.plan?.id ?? '') ? { hmo_plan_id: plan || null } : {}),
          ...(relationship !== (card.relationship_to_principal ?? '') ? { relationship_to_principal: (relationship || null) as Relationship | null } : {}),
          ...(principalId !== (card.principal_member_id ?? '') ? { principal_member_id: principalId || null } : {}),
          ...(from !== (card.valid_from ?? '') ? { valid_from: from || null } : {}),
          ...(until !== (card.valid_until ?? '') ? { valid_until: until || null } : {}),
        };
        if (Object.keys(body).length) await patch('/patients/me/hmo-memberships/{id}', body, { params: { id: card.id } });
        await onDone('The card was saved.');
      } else {
        const body = {
          patient_profile_id: patient,
          ...(submitted ? { hmo_submission_id: submitted.id } : { hmo_id: hmoId }),
          membership_number: number.trim(), member_name: member.trim(), hmo_plan_id: plan || null,
          relationship_to_principal: (relationship || null) as Relationship | null, principal_member_id: principalId || null,
          valid_from: from || null, valid_until: until || null,
        };
        await post('/patients/me/hmo-memberships', body, { idempotencyKey: key.keyFor(JSON.stringify(body)) });
        key.settle();
        await onDone('The card was saved.');
      }
    } catch (error) {
      key.settle(error);
      setErrors(serverFieldErrors(error, FIELDS));
      setMessage(!card && inDoubt(error) ? 'We do not know whether the card was saved. Press "Save card" again; it will not be saved twice.' : onFail(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form ref={form} className="booking" onSubmit={(e) => void save(e)} noValidate aria-labelledby="card-form">
      <h2 id="card-form">{card ? `Edit ${cardLabel(card)}` : 'Add a card'}</h2>
      {message ? <Notice tone="error">{message}</Notice> : null}
      {card ? null : (
        <>
          <SelectField label="Whose card is it?" value={patient} autoFocus error={errors.patient} onChange={(e) => setPatient(e.target.value)}>
            <option value={selfId}>Myself</option>
            {dependents.map((d) => <option key={d.id} value={d.id}>{d.first_name} {d.last_name}</option>)}
          </SelectField>
          <HmoPicker apiUrl={API_URL} value={hmoId} valueName={hmoName} emptyLabel="Choose an HMO" error={errors.hmo} onChange={(id) => chooseHmo(id)} />
          <UnlistedHmo
            chosenId={hmoId}
            submitted={submitted}
            onFail={onFail}
            onListed={chooseHmo}
            onSubmitted={(s) => { chooseHmo(''); setSubmitted(s); setErrors({}); }}
          />
        </>
      )}
      {planList.length > 0 ? (
        <SelectField label="Plan (optional)" value={plan} error={errors.plan} onChange={(e) => setPlan(e.target.value)}>
          <option value="">Not sure</option>
          {planList.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </SelectField>
      ) : null}
      <TextField label={card ? 'New card number (leave blank to keep it)' : 'Card number'} value={number} maxLength={80} autoComplete="off" autoFocus={Boolean(card)} error={errors.number} onChange={(e) => setNumber(e.target.value)} />
      <TextField label="Name on the card" value={member} maxLength={200} autoComplete="off" error={errors.member} onChange={(e) => setMember(e.target.value)} />
      <SelectField label="Relationship to the principal member (optional)" value={relationship} error={errors.relationship} onChange={(e) => setRelationship(e.target.value)}>
        <option value="">Not sure</option>
        {Object.entries(RELATIONSHIPS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </SelectField>
      {dependent && principalCards.length > 0 ? (
        <SelectField label="Principal member’s saved card (optional)" value={principalId} error={errors.principal} onChange={(e) => setPrincipal(e.target.value)}>
          <option value="">Not saved here</option>
          {principalCards.map((c) => <option key={c.id} value={c.id}>{c.member_name} · {cardLabel(c)}</option>)}
        </SelectField>
      ) : null}
      <TextField label="Valid from (optional)" type="date" value={from} error={errors.from} onChange={(e) => setFrom(e.target.value)} />
      <TextField label="Valid until (optional)" type="date" value={until} error={errors.until} onChange={(e) => setUntil(e.target.value)} />
      <div className="actions">
        <Button type="submit" loading={busy}>{busy ? 'Saving…' : 'Save card'}</Button>
        <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
      </div>
    </form>
  );
}
