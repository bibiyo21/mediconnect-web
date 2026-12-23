'use client';

/**
 * The page the payment provider sends the payer back to (docs/payment-integration.md §3). Coming back
 * proves nothing and the address carries no result, so nothing in it is read: a signed-in patient sees
 * what the server says about the payments of their upcoming visits.
 */
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { RefusedAccount } from './RefusedAccount';
import { Button, Notice, PageState } from '@/components/ui';
import { ApiError, get, getPage } from '@/lib/api';
import { formatWhen, STATUS_LABELS, type Appointment, type Payment } from '@/lib/appointments';
import { signInHref } from '@/lib/next';
import { useSession } from '@/lib/session';
import { outcomeText, UNDER_REVIEW } from './PaymentPanel';
import { useAccountData } from './useAccountData';

const TITLE = 'Your payment';
/** Each visit is one more request; the one being paid is waiting or has just been confirmed, so those come first. */
const CHECKED = 5;
const ORDER: Appointment['status'][] = ['PENDING_PAYMENT', 'CONFIRMED', 'EXPIRED', 'CANCELLED'];

type Row = { appointment: Appointment; payment: Payment };

export function PaymentReturn() {
  const { status, account, refresh } = useSession();
  if (status === 'loading') return <PageState title={TITLE} message="Loading…" />;
  if (status === 'refused') return <RefusedAccount title={TITLE} />;
  if (status === 'unavailable') return <PageState title={TITLE} message="We could not check your sign-in. Do not pay again until you can see your payment." onRetry={() => void refresh()} />;
  if (status === 'signedOut') {
    return (
      <div className="wrap">
        <h1>{TITLE}</h1>
        <p>Coming back from the payment page does not show whether the payment went through.</p>
        <p>Sign in to see what MediConnect has received. Do not pay again before you have checked.</p>
        <p><Link className="button" href={signInHref('/payments/return')}>Sign in</Link></p>
      </div>
    );
  }
  return <Payments key={account?.id} />;
}

/** A visit that began while the person was paying must still be found. */
const LOOK_BACK_MS = 24 * 60 * 60 * 1000;

async function readPayments(signal: AbortSignal): Promise<{ rows: Row[]; unread: number; leftOut: boolean }> {
  const page = await getPage('/appointments', { query: { from: new Date(Date.now() - LOOK_BACK_MS).toISOString() }, signal });
  const due = (page.data as Appointment[])
    .filter((a) => a.payer_type === 'SELF_PAY' && a.fee.amount > 0 && ORDER.includes(a.status))
    .sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));
  let unread = 0;
  const rows = await Promise.all(due.slice(0, CHECKED).map(async (appointment): Promise<Row | null> => {
    try {
      return { appointment, payment: (await get('/appointments/{id}/payment', { params: { id: appointment.id }, signal })) as Payment };
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) throw error;
      // 404: nothing was ever paid for this visit. 403: not the payer. Anything else is a failed read.
      if (!(error instanceof ApiError && (error.status === 404 || error.status === 403))) unread += 1;
      return null;
    }
  }));
  return { rows: rows.filter((r): r is Row => r !== null), unread, leftOut: due.length > CHECKED || page.nextCursor !== null };
}

function Payments() {
  const { loaded, reload, retry } = useAccountData(readPayments);
  const [checking, setChecking] = useState(false);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);

  const again = async () => {
    setChecking(true);
    await reload();
    setChecking(false);
    setCheckedAt(new Intl.DateTimeFormat('en-PH', { timeStyle: 'medium' }).format(new Date()));
  };

  // What a provider adds to the return address is not read, so it need not stay in the address bar and history.
  useEffect(() => {
    if (window.location.search || window.location.hash) window.history.replaceState(window.history.state, '', window.location.pathname);
  }, []);

  useEffect(() => {
    const back = () => {
      if (!document.hidden) void reload();
    };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [reload]);

  return (
    <div className="wrap">
      <h1>{TITLE}</h1>
      <p className="muted">This is what MediConnect has received for your recent and upcoming visits. A payment can take a few minutes to arrive.</p>
      {loaded.state === 'loading' ? <p role="status" className="muted">Checking your payments…</p> : null}
      {loaded.state === 'error' ? (
        <>
          <Notice tone="error">{loaded.message} Do not pay again until you can see your payment.</Notice>
          <Button variant="secondary" onClick={retry}>Try again</Button>
        </>
      ) : null}
      {loaded.state === 'ready' ? (
        <>
          {loaded.stale || loaded.data.unread ? <Notice tone="error">We could not check every payment just now. Do not pay again until you can see yours.</Notice> : null}
          {loaded.data.rows.length === 0 && !loaded.data.unread ? <p className="empty">We found no payment for your upcoming visits. If you paid from another account, sign in with that account. Do not pay again before you have checked.</p> : null}
          <p>{loaded.data.leftOut ? `We checked ${CHECKED} of your visits only. ` : ''}Older payments are not shown here. If yours is not here, open My appointments. Do not pay again before you have checked.</p>
          <ul className="directory-list">
            {loaded.data.rows.map(({ appointment: a, payment }) => (
              <li key={a.id} className="directory-card">
                <h2>{formatWhen(a.starts_at, a.timezone)}</h2>
                <p>{a.doctor.display_name} · {a.service.name}</p>
                <p role="status">{payment.under_review ? UNDER_REVIEW : outcomeText(payment, payment.appointment_status)}{!payment.under_review && payment.status === 'PENDING' ? ' If you have paid, do not pay again.' : ''}</p>
                <p className="muted">Visit: {STATUS_LABELS[payment.appointment_status]}</p>
                <Link href={`/account/appointments/${a.id}`}>Open this visit<span className="sr-only">: {formatWhen(a.starts_at, a.timezone)}</span></Link>
              </li>
            ))}
          </ul>
          <div className="actions">
            <Button variant="secondary" loading={checking} onClick={() => void again()}>{checking ? 'Checking…' : 'Check again'}</Button>
            <Link href="/account/appointments">My appointments</Link>
          </div>
          {checkedAt ? <p role="status" className="muted">Last checked at {checkedAt}.</p> : null}
        </>
      ) : null}
    </div>
  );
}
