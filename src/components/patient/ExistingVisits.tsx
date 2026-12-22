'use client';

/**
 * The patient's upcoming visits with this doctor, shown while booking. A lost answer followed by a new sign-in
 * forgets the booking request, so this list is what stops the same visit being booked twice. Nothing is stored.
 */
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Button, Notice } from '@/components/ui';
import { ApiError, getPage } from '@/lib/api';
import { formatWhen, STATUS_LABELS, type Appointment } from '@/lib/appointments';
import { REQUEST_TIMEOUT_MS, useSession } from '@/lib/session';

const OVER: Appointment['status'][] = ['COMPLETED', 'CANCELLED', 'EXPIRED', 'NO_SHOW'];
// ponytail: 5 pages of upcoming visits is far past what one patient holds; My appointments lists them all.
const MAX_PAGES = 5;

export function ExistingVisits({ doctorId }: { doctorId: string }) {
  const { refresh } = useSession();
  const [visits, setVisits] = useState<Appointment[] | 'loading' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const result = useRef<HTMLDivElement>(null);
  // The retry button goes once the list is read: focus moves to what replaced it, not to the page top.
  useEffect(() => {
    if (attempt && Array.isArray(visits)) result.current?.focus();
  }, [attempt, visits]);

  useEffect(() => {
    let live = true;
    (async () => {
      const from = new Date().toISOString();
      const found: Appointment[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_PAGES; page++) {
        const data = await getPage('/appointments', { query: { from, cursor }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        found.push(...(data.data as Appointment[]).filter((a) => a.doctor.id === doctorId && !OVER.includes(a.status)));
        if (!data.nextCursor) break;
        cursor = data.nextCursor;
      }
      if (live) { setVisits(found); setRetrying(false); }
    })().catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 401) void refresh();
      if (live) { setVisits('error'); setRetrying(false); }
    });
    return () => { live = false; };
  }, [doctorId, attempt, refresh]);

  if (visits === 'error' || (retrying && visits === 'loading')) {
    return (
      <>
        <p className="notice notice--warning" role="status">
          {retrying ? 'Checking your upcoming visits… Wait for this before you book, or check ' : 'We could not check your upcoming visits. Check '}
          <Link href="/account/appointments">My appointments</Link>
          {retrying ? '.' : ' before booking.'}
        </p>
        {/* aria-disabled, not disabled: a disabled button loses keyboard focus. */}
        <p><Button type="button" variant="secondary" aria-disabled={retrying || undefined} onClick={() => { if (retrying) return; setRetrying(true); setVisits('loading'); setAttempt((n) => n + 1); }}>Check my visits again</Button></p>
      </>
    );
  }
  if (visits === 'loading') {
    return <p className="notice notice--warning" role="status">Checking your upcoming visits with this doctor… Wait for this before you book, so you do not book the same visit twice. You can also check <Link href="/account/appointments">My appointments</Link>.</p>;
  }
  if (visits.length === 0) {
    return attempt ? <div ref={result} tabIndex={-1} role="status"><p className="muted">We found no upcoming visits with this doctor.</p></div> : null;
  }
  return (
    <div ref={result} tabIndex={-1}>
      <Notice>
        <p>You already have a booking with this doctor. Check it before you book another.</p>
        <ul>
          {visits.map((a) => (
            <li key={a.id}>
              <Link href={`/account/appointments/${a.id}`}>{formatWhen(a.starts_at, a.timezone)}</Link>: {STATUS_LABELS[a.status]}, for {a.patient.first_name} {a.patient.last_name}
            </li>
          ))}
        </ul>
      </Notice>
    </div>
  );
}
