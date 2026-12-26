'use client';

/**
 * The page the payment provider sends the payer back to (docs/payment-integration.md §3). Coming back
 * proves nothing and the address carries no result, so nothing in it is read: a signed-in patient sees
 * what the server says about their latest payment, found by the server even when this browser lost track of it.
 */
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { RefusedAccount } from './RefusedAccount';
import { Button, Notice, PageState } from '@/components/ui';
import { ApiError, get, isNotFound } from '@/lib/api';
import { endedText, formatFee, formatWhen, statusLabel, UNDER_REVIEW, type AppointmentDetail, type Payment } from '@/lib/appointments';
import { signInHref } from '@/lib/next';
import { useSession } from '@/lib/session';
import { outcomeText } from './PaymentPanel';
import { useAccountData } from './useAccountData';
import { WaitingNotice, WaivedNotice } from './VisitMoney';

const TITLE = 'Your payment';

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

/** `payment` null: the API says there is none (its own NOT_FOUND), or this account may not see it. `appointment` null: the visit could not be read; the payment still shows. */
type Latest = { payment: Payment | null; appointment: AppointmentDetail | null; forbidden?: boolean };

async function readLatest(signal: AbortSignal): Promise<Latest> {
  let payment: Payment;
  try {
    payment = (await get('/payments/latest', { signal })) as Payment;
  } catch (error) {
    const forbidden = error instanceof ApiError && error.status === 403;
    if (forbidden || isNotFound(error)) return { payment: null, appointment: null, forbidden };
    throw error;
  }
  try {
    return { payment, appointment: (await get('/appointments/{id}', { params: { id: payment.payable_id }, signal })) as AppointmentDetail };
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) throw error;
    return { payment, appointment: null };
  }
}

function Payments() {
  const { loaded, reload, retry } = useAccountData(readLatest);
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
      <p className="muted">This is what MediConnect has received for your latest payment. A payment can take a few minutes to arrive.</p>
      {loaded.state === 'loading' ? <p role="status" className="muted">Checking your payment…</p> : null}
      {loaded.state === 'error' ? (
        <>
          <Notice tone="error">{loaded.message} Do not pay again until you can see your payment.</Notice>
          <Button variant="secondary" onClick={retry}>Try again</Button>
        </>
      ) : null}
      {loaded.state === 'ready' ? (
        <>
          {loaded.stale ? <Notice tone="error">We could not check your payment just now. Do not pay again until you can see it.</Notice> : null}
          {loaded.data.payment ? <Found payment={loaded.data.payment} appointment={loaded.data.appointment} /> : (
            <p className="empty">{loaded.data.forbidden ? 'This account cannot see payments.' : 'We found no payment.'} If you paid from another account, sign in with that account. Do not pay again before you have checked.</p>
          )}
          <p>Only your latest payment is shown here. For an earlier one, open My appointments.</p>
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

function Found({ payment, appointment: a }: { payment: Payment; appointment: AppointmentDetail | null }) {
  const when = a ? formatWhen(a.starts_at, a.timezone) : null;
  // The visit where it was read and agrees with the payment; otherwise what the payment itself says about it.
  const visit = a && a.status === payment.appointment_status ? a : { status: payment.appointment_status, expiry_reason: payment.expiry_reason };
  const ended = endedText(visit, payment.refund);
  return (
    <div className="directory-card">
      <h2>{when ?? 'Your latest payment'}</h2>
      {a ? <p>{a.doctor.display_name} · {a.service.name}</p> : <p className="muted">We could not load the visit details just now.</p>}
      <p role="status">{payment.under_review ? UNDER_REVIEW : outcomeText(payment, payment.appointment_status)}{!payment.under_review && payment.status === 'PENDING' ? ' If you have paid, do not pay again.' : ''}</p>
      {payment.due_at_clinic && payment.due_at_clinic.amount > 0 ? <p>{formatFee(payment.due_at_clinic)} is to be paid at the clinic.</p> : null}
      {ended ? <p>{ended}</p> : null}
      {a ? <><WaitingNotice visit={a} /><WaivedNotice visit={a} /></> : null}
      <p className="muted">Visit: {statusLabel(visit)}</p>
      {payment.can_start_payment && !a?.pay_blocked_reason ? <p>You can start a new payment from this visit, while the time is still reserved.</p> : null}
      <Link href={`/account/appointments/${payment.payable_id}`}>Open this visit{when ? <span className="sr-only">: {when}</span> : null}</Link>
    </div>
  );
}
