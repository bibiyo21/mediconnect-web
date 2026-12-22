'use client';

/**
 * The patient's upcoming visits with this doctor, shown while booking. A lost answer followed by a new sign-in
 * forgets the booking request, so this list is what stops the same visit being booked twice. Nothing is stored.
 */
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Button, Notice } from '@/components/ui';
import { ApiError, getPage } from '@/lib/api';
import { formatWhen, STATUS_LABELS, type Appointment } from '@/lib/appointments';
import { useSession } from '@/lib/session';

const OVER: Appointment['status'][] = ['COMPLETED', 'CANCELLED', 'EXPIRED', 'NO_SHOW'];
// ponytail: 5 pages of upcoming visits is far past what one patient holds; My appointments lists them all.
const MAX_PAGES = 5;

export function ExistingVisits({ doctorId }: { doctorId: string }) {
  const { refresh } = useSession();
  const [visits, setVisits] = useState<Appointment[] | 'error'>([]);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    (async () => {
      const from = new Date().toISOString();
      const found: Appointment[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_PAGES; page++) {
        const data = await getPage('/appointments', { query: { from, cursor } });
        found.push(...(data.data as Appointment[]).filter((a) => a.doctor.id === doctorId && !OVER.includes(a.status)));
        if (!data.nextCursor) break;
        cursor = data.nextCursor;
      }
      if (live) setVisits(found);
    })().catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 401) void refresh();
      if (live) setVisits('error');
    });
    return () => { live = false; };
  }, [doctorId, attempt, refresh]);

  if (visits === 'error') {
    return (
      <>
        <p className="notice notice--warning" role="status">We could not check your upcoming visits. Check <Link href="/account/appointments">My appointments</Link> before booking.</p>
        <p><Button type="button" variant="secondary" onClick={() => { setVisits([]); setAttempt((n) => n + 1); }}>Check my visits again</Button></p>
      </>
    );
  }
  if (visits.length === 0) return null;
  return (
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
  );
}
