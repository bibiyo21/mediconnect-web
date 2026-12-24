'use client';

/**
 * Invitations to a clinic's team, for the person invited (/me/clinic-invitations, HAG-125). Nothing changes
 * until the server says so. Behaviour and words follow the phone app; what a role allows follows
 * docs/rbac-permissions.md (CLINIC_MANAGER, CLINIC_STAFF, the assigned clinic or location).
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button, Notice } from '@/components/ui';
import { ApiError, getPage, post, userMessage } from '@/lib/api';
import { formatDate, outcomeUnknown } from '@/lib/appointments';
import { REQUEST_TIMEOUT_MS, useSession } from '@/lib/session';
import type { components } from '@mediconnect/api-types';

type Invitation = components['schemas']['MyClinicInvitationResource'];

const ROLES: Record<string, { name: string; as: string; can: string }> = {
  CLINIC_MANAGER: {
    name: 'Clinic manager',
    as: 'a clinic manager',
    can: 'You can manage the clinic’s team, opening hours, doctors and schedules, its HMO accreditation and appointments, and see its reports and payments.',
  },
  CLINIC_STAFF: {
    name: 'Clinic staff (front desk)',
    as: 'clinic staff',
    can: 'You can see the clinic’s appointments, check patients in, propose a new time, mark visits completed or missed, check HMO coverage and record HMO payments.',
  },
};
const roleOf = (role: string) => ROLES[role] ?? { name: 'Clinic team member', as: 'a team member', can: '' };

const WORK_PLACE = 'This role’s work is done in the clinic console (MediConnect’s web console for clinics), not on this website.';
// Only managers must use two-step sign-in (rbac-permissions.md §2). A session here is refused from its next
// request (lib/session.tsx then explains); the phone app at its next renewal.
const TWO_STEP = 'Managers must use two-step sign-in. If this account does not have it yet, once you accept you cannot use your account on this website, and the MediConnect app will soon refuse this account, until you set it up in the clinic console.';
/** Said again after a manager accepts: the card with the warning above is gone by then. */
const TWO_STEP_NOW = 'If this account does not have two-step sign-in yet, set it up there now. Until you do, you cannot use your account on this website, and the MediConnect app will soon refuse this account.';

/** What to say when an answer was refused or got no reply. `gone`: the server says it can no longer be answered. */
function failure(error: unknown, clinic: string, accept: boolean): { text: string; gone: boolean } {
  if (error instanceof ApiError && error.code === 'INVALID_STATE_TRANSITION') return { text: `The invitation from ${clinic} is no longer open. If you accepted it earlier, you are already on the team.`, gone: true };
  if (error instanceof ApiError && error.status === 404) return { text: `We could not find the invitation from ${clinic}. It may have been withdrawn.`, gone: true };
  if (outcomeUnknown(error)) return { text: `We did not get an answer, so we do not know whether the invitation from ${clinic} was ${accept ? 'accepted' : 'declined'}. If it is still listed after the reload, you can try again.`, gone: false };
  return { text: userMessage(error), gone: false };
}

const subscribe = (changed: () => void) => {
  window.addEventListener('online', changed);
  window.addEventListener('offline', changed);
  return () => {
    window.removeEventListener('online', changed);
    window.removeEventListener('offline', changed);
  };
};

type State = { items: Invitation[]; more: boolean; loading: boolean; error: string | null; loaded: boolean };

export function ClinicInvitations() {
  const { refresh, keepForTwoStep } = useSession();
  const offline = !useSyncExternalStore(subscribe, () => navigator.onLine, () => true);
  const [state, setState] = useState<State>({ items: [], more: false, loading: true, error: null, loaded: false });
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [pending, setPending] = useState<{ id: string; accept: boolean } | null>(null);
  const [declining, setDeclining] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const sending = useRef(false);
  const turn = useRef(0);
  const pages = useRef(1);

  /** Reads the pages asked for again, from the first. A newer read replaces an older one. */
  const load = useCallback(async (upTo: number = pages.current) => {
    const mine = ++turn.current;
    pages.current = upTo;
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      const items: Invitation[] = [];
      let page = 0;
      let last = 1;
      while (page < Math.min(upTo, last)) {
        const result = await getPage('/me/clinic-invitations', { query: { page: String(++page) }, signal });
        items.push(...(result.data as Invitation[]).filter((i) => !items.some((o) => o.id === i.id)));
        last = result.lastPage ?? 1;
      }
      if (mine !== turn.current) return;
      pages.current = page;
      setState({ items, more: last > page, loading: false, error: null, loaded: true });
    } catch (error) {
      // 401: the session check says why (signed out, or two-step sign-in now needed).
      if (error instanceof ApiError && error.status === 401) void refresh();
      if (mine !== turn.current) return;
      setState((s) => ({ ...s, loading: false, error: userMessage(error) }));
    }
  }, [refresh]);

  useEffect(() => {
    // State is set after the request resolves.
    void load();
    const again = () => { if (document.visibilityState === 'visible') void load(); };
    window.addEventListener('online', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      window.removeEventListener('online', again);
      document.removeEventListener('visibilitychange', again);
    };
  }, [load]);

  const answer = async (invitation: Invitation, accept: boolean) => {
    if (sending.current) return;
    sending.current = true;
    setPending({ id: invitation.id, accept });
    setMessage(null);
    const clinic = invitation.clinic.name;
    let gone = false;
    try {
      // The server says which role was given: it can differ from the one listed (B-1).
      const answered = await post(`/me/clinic-invitations/{invitationId}/${accept ? 'accept' : 'decline'}`, undefined, { params: { invitationId: invitation.id }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      gone = true;
      const given = (answered as Invitation).member_role;
      const manager = given === 'CLINIC_MANAGER' ? ` ${TWO_STEP_NOW}` : '';
      const joined = `You accepted. You are now ${roleOf(given).as} at ${clinic}.`;
      // A new manager's session is refused from now on, and this page is replaced before it can be read.
      if (accept) keepForTwoStep(joined);
      setMessage({ tone: 'success', text: accept ? `${joined} ${WORK_PLACE}${manager}` : `You declined the invitation from ${clinic}.` });
    } catch (error) {
      const found = failure(error, clinic, accept);
      gone = found.gone;
      setMessage({ tone: 'error', text: found.text });
    }
    // The account's roles may have changed, whatever the answer was.
    void refresh();
    if (gone) {
      // The server's answer, not a guess: it is not open any more. The new read replaces any still on its way.
      setState((s) => ({ ...s, items: s.items.filter((i) => i.id !== invitation.id) }));
      void load();
    } else {
      // Nothing is known to have changed: the buttons wait for the list as the server has it now.
      await load();
    }
    sending.current = false;
    setPending(null);
    setDeclining(null);
    heading.current?.focus();
  };

  const busy = (id: string, accept: boolean) => pending?.id === id && pending.accept === accept;
  const blocked = offline || pending !== null;

  return (
    <div className="wrap">
      <h1 ref={heading} tabIndex={-1}>Clinic invitations</h1>
      <p className="muted">A clinic can invite you to join its team. Nothing changes until you accept.</p>
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      {offline && state.loaded ? <p role="status" className="notice notice--warning">You are offline. This may be out of date.</p> : null}
      {state.loading && !state.loaded ? <p role="status" className="muted">Loading your invitations…</p> : null}
      {state.error ? (
        <>
          <Notice tone="error">{offline && !state.loaded ? 'You are offline. Connect to the internet to see your invitations.' : state.error}</Notice>
          <Button variant="secondary" onClick={() => void load()}>Try again</Button>
        </>
      ) : null}
      {state.loaded && !state.loading && !state.error && state.items.length === 0 ? <p className="empty">You have no open invitations. An invitation can end, or the clinic can withdraw it.</p> : null}
      <ul className="directory-list">
        {state.items.map((i) => {
          const role = roleOf(i.member_role);
          const name = <span className="sr-only">: {i.clinic.name}</span>;
          return (
            <li key={i.id} className="directory-card">
              <h2>{i.clinic.name}</h2>
              <p>Where: {i.location?.name ?? 'every location of this clinic'}</p>
              <p>Role: {role.name}</p>
              <p className="muted small">Open until {formatDate(i.expires_at)}</p>
              {role.can ? <p>{role.can}</p> : null}
              <p>{WORK_PLACE}</p>
              {i.member_role === 'CLINIC_MANAGER' ? <p className="notice notice--warning">{TWO_STEP}</p> : null}
              {declining === i.id ? (
                <div role="group" aria-labelledby={`decline-${i.id}`}>
                  <p id={`decline-${i.id}`}>Decline the invitation from {i.clinic.name}? You cannot accept it afterwards; the clinic would have to send a new one.</p>
                  <div className="actions">
                    <Button variant="secondary" disabled={pending !== null} autoFocus onClick={() => { setDeclining(null); heading.current?.focus(); }}>Keep invitation{name}</Button>
                    <Button variant="secondary" loading={busy(i.id, false)} disabled={blocked} onClick={() => void answer(i, false)}>{busy(i.id, false) ? 'Declining…' : 'Yes, decline'}{name}</Button>
                  </div>
                </div>
              ) : (
                <div className="actions">
                  <Button loading={busy(i.id, true)} disabled={blocked} onClick={() => void answer(i, true)}>{busy(i.id, true) ? 'Accepting…' : 'Accept invitation'}{name}</Button>
                  <Button variant="secondary" disabled={blocked} onClick={() => { setDeclining(i.id); setMessage(null); }}>Decline{name}</Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {state.more && !state.error ? <Button variant="secondary" loading={state.loading} disabled={offline} onClick={() => void load(pages.current + 1)}>Show more</Button> : null}
    </div>
  );
}
