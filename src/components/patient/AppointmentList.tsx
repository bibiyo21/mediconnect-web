'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Notice } from '@/components/ui';
import { ApiError, getPage, userMessage } from '@/lib/api';
import { formatWhen, moneyLines, statusLabel, waitingNote, waivedNote, type Appointment } from '@/lib/appointments';
import { useSession } from '@/lib/session';
import { useNow } from '@/lib/useNow';

type View = 'upcoming' | 'earlier';
type State = { items: Appointment[]; next: string | null; loading: boolean; error: string | null };

// A visit that has just started stays under Upcoming, where the patient looks for the reference code at the clinic.
const STARTED_LOOKBACK_MS = 2 * 60 * 60 * 1000;

const EMPTY: State = { items: [], next: null, loading: true, error: null };

/** GET /appointments: your own and your dependants'. */
export function AppointmentList() {
  const { refresh } = useSession();
  const [view, setView] = useState<View>('upcoming');
  const [state, setState] = useState<State>(EMPTY);
  // The time boundary is fixed per view, so "Show more" continues the same list.
  const boundary = useRef('');
  const turn = useRef(0);

  const load = useCallback(async (which: View, cursor?: string) => {
    const mine = ++turn.current;
    if (!cursor) boundary.current = new Date(Date.now() - STARTED_LOOKBACK_MS).toISOString();
    setState((s) => ({ ...(cursor ? s : EMPTY), loading: true, error: null }));
    try {
      const page = await getPage('/appointments', {
        query: which === 'upcoming' ? { from: boundary.current, cursor } : { to: boundary.current, order: 'desc', cursor },
      });
      if (mine === turn.current) setState((s) => ({ items: [...s.items, ...(page.data as Appointment[])], next: page.nextCursor, loading: false, error: null }));
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) void refresh();
      if (mine === turn.current) setState((s) => ({ ...s, loading: false, error: userMessage(error) }));
    }
  }, [refresh]);

  useEffect(() => {
    void load(view);
  }, [view, load]);

  const now = useNow(state.items.map((a) => a.confirm_by));

  return (
    <>
      <h1>My appointments</h1>
      <div className="actions" role="group" aria-label="Which appointments">
        {([['upcoming', 'Upcoming'], ['earlier', 'Earlier']] as const).map(([value, label]) => (
          <button key={value} type="button" className="slot" aria-pressed={view === value} onClick={() => setView(value)}>{label}</button>
        ))}
      </div>
      {state.loading ? <p role="status" className="muted">Loading appointments…</p> : null}
      {state.error ? (
        <>
          <Notice tone="error">{state.error}</Notice>
          <Button variant="secondary" onClick={() => void load(view, state.items.length ? (state.next ?? undefined) : undefined)}>Try again</Button>
        </>
      ) : null}
      {!state.loading && !state.error && state.items.length === 0 ? (
        <div className="empty">
          <p>{view === 'upcoming' ? 'You have no upcoming appointments.' : 'You have no earlier appointments.'}</p>
          <Link href="/search">Find a doctor</Link>
        </div>
      ) : null}
      <ul className="directory-list wrap">
        {state.items.map((a) => (
          <li key={a.id} className="directory-card">
            <h2><Link href={`/account/appointments/${a.id}`}>{formatWhen(a.starts_at, a.timezone)}</Link></h2>
            <p><strong>{statusLabel(a)}</strong></p>
            {waitingNote(a, now) ? <p>{waitingNote(a, now)}</p> : null}
            {waivedNote(a) ? <p>{waivedNote(a)}</p> : null}
            {moneyLines(a).map(([label, value]) => <p key={label}>{label}: {value}</p>)}
            {a.has_open_reschedule_proposal ? <p className="notice notice--warning" role="note">The clinic or doctor proposed a new time. This appointment has not moved. Open it to answer.</p> : null}
            <p>{a.doctor.display_name} · {a.service.name}</p>
            <p className="muted">{a.location ? `${a.location.clinic_name}, ${a.location.name}` : 'Online'}</p>
            <p className="muted small">For {a.patient.first_name} {a.patient.last_name} · Reference {a.reference_code}</p>
          </li>
        ))}
      </ul>
      {state.next && !state.error ? <Button variant="secondary" loading={state.loading} onClick={() => void load(view, state.next ?? undefined)}>Show more</Button> : null}
    </>
  );
}
