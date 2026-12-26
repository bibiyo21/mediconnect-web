'use client';

/** Money and the clinic's answer, on every screen of a visit. The server's figures and deadline only. */
import { moneyLines, unpaidMessage, waitingNote, waivedNote, type Appointment, type PayBlocked } from '@/lib/appointments';
import { useNow } from '@/lib/useNow';

/** Extra rows of a `dl.facts`. */
export function MoneyLines({ visit }: { visit: Appointment }) {
  return moneyLines(visit).map(([label, value]) => (
    <div key={label} className="facts__row"><dt>{label}</dt><dd>{value}</dd></div>
  ));
}

export function WaitingNotice({ visit }: { visit: Appointment }) {
  const note = waitingNote(visit, useNow([visit.confirm_by]));
  return note ? <p className="notice notice--warning" role="note">{note}</p> : null;
}

export function WaivedNotice({ visit }: { visit: Appointment }) {
  const note = waivedNote(visit);
  return note ? <p className="notice" role="note">{note}</p> : null;
}

/** `thenApproval`: the clinic approves by hand after the payment. `blocked`: why the server offers no payment. */
export function UnpaidNotice({ visit, role, thenApproval, blocked }: { visit: Pick<Appointment, 'hold_expires_at' | 'timezone'>; role: 'note' | 'status'; thenApproval?: boolean; blocked?: PayBlocked }) {
  const now = useNow([visit.hold_expires_at]);
  return <p className="notice notice--warning" role={role}>{unpaidMessage(visit.hold_expires_at, visit.timezone, now, thenApproval, blocked)}</p>;
}
