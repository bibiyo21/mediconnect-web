'use client';

/**
 * What was paid, discounted and given back for a visit (booking-fees-wording-5). The server's figures only; it is not an
 * official receipt. It can be printed (globals.css hides menus and buttons). No download and no sharing.
 */
import type { components } from '@mediconnect/api-types';
import Link from 'next/link';
import { useCallback, useEffect, useId, useState } from 'react';
import { Button, Notice } from '@/components/ui';
import { ApiError, get, isNotFound, userMessage } from '@/lib/api';
import { DESK_METHODS, formatAmount, formatDate, noAcknowledgement, PAYMENT_METHODS } from '@/lib/appointments';
import { useSession } from '@/lib/session';

type Acknowledgement = components['schemas']['PaymentAcknowledgementResource'];
type Line = { channel?: Acknowledgement['payments'][number]['channel']; amount: number; method?: string | null; at: string };

const METHODS: Record<string, string> = { ...PAYMENT_METHODS, ...DESK_METHODS };
const NOT_OFFERED = 'There is no payment acknowledgement to show for this visit.';
const NOTHING_PAID = 'Nothing has been paid for this visit yet.';

export function PaymentAcknowledgement({ id }: { id: string }) {
  const { refresh } = useSession();
  const [data, setData] = useState<Acknowledgement | 'loading' | { none: string } | { error: string }>('loading');

  const load = useCallback(async () => {
    try {
      const found = await get('/appointments/{id}/payment-acknowledgement', { params: { id } });
      noAcknowledgement.delete(id);
      setData(found);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) void refresh();
      // Not an error: the clinic's booking settings are off, so the visit stops offering it.
      if (isNotFound(error)) {
        noAcknowledgement.add(id);
        setData({ none: NOT_OFFERED });
      } else if (error instanceof ApiError && error.reasonCode === 'nothing_paid') setData({ none: NOTHING_PAID });
      else setData({ error: userMessage(error) });
    }
  }, [id, refresh]);

  useEffect(() => {
    // State is set after the request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const back = <nav className="no-print" aria-label="Back"><Link href={`/account/appointments/${id}`}>← Back to the appointment</Link></nav>;
  const title = <h1>Payment acknowledgement</h1>;

  if (data === 'loading') return <>{back}{title}<p role="status" className="muted">Loading the payment acknowledgement…</p></>;
  if ('none' in data) return <>{back}{title}<p className="empty">{data.none}</p></>;
  if ('error' in data) {
    return (
      <>
        {back}{title}
        <Notice tone="error">{data.error}</Notice>
        <Button variant="secondary" onClick={() => { setData('loading'); void load(); }}>Try again</Button>
      </>
    );
  }

  const { currency, timezone } = data;
  const money = (amount: number) => formatAmount({ amount, currency });
  const facts: [string, string | undefined][] = [
    ['Number', data.number], ['Clinic', data.clinic?.name], ['Location', data.location?.name], ['Service', data.service?.name],
    ['Visit date', formatDate(data.visit_starts_at, timezone)],
  ];
  const paid = (channel: Line['channel']) => data.payments.filter((p) => p.channel === channel).map((p) => ({ ...p, at: p.paid_at }));
  const sections: [string, Line[]][] = [
    ['Paid online', paid('ONLINE')],
    ['Paid at the clinic', paid('CLINIC')],
    // Without the kind of discount: it tells age or disability, and this page may be printed and handed on.
    ['Discount', data.discounts.map((d) => ({ amount: d.amount, at: d.recorded_at }))],
    ['Given back', data.given_back],
  ];

  return (
    <article className="wrap">
      {back}{title}
      <p>{data.notice}</p>
      <dl className="facts">
        {facts.map(([label, value]) => (value ? <div key={label} className="facts__row"><dt>{label}</dt><dd>{value}</dd></div> : null))}
      </dl>
      {sections.map(([name, lines]) => (lines.length ? <Lines key={name} name={name} lines={lines} money={money} timezone={timezone} /> : null))}
      <dl className="facts">
        <dt>Total paid</dt><dd>{money(data.total_paid)}</dd>
        {data.due_at_clinic !== null && data.due_at_clinic > 0 ? <><dt>Still to pay at the clinic</dt><dd>{money(data.due_at_clinic)}</dd></> : null}
      </dl>
      <p>Ask the clinic for an official receipt.</p>
      <div className="actions no-print"><Button onClick={() => window.print()}>Print</Button></div>
    </article>
  );
}

function Lines({ name, lines, money, timezone }: { name: string; lines: Line[]; money: (amount: number) => string; timezone: string }) {
  const heading = useId();
  return (
    <section>
      <h2 id={heading}>{name}</h2>
      <ul aria-labelledby={heading}>
        {lines.map((line, i) => (
          <li key={i}>
            {[formatDate(line.at, timezone), line.method ? (METHODS[line.method] ?? 'Other') : line.channel === 'CLINIC' ? 'Other' : null, money(line.amount)].filter(Boolean).join(' · ')}
          </li>
        ))}
      </ul>
    </section>
  );
}
