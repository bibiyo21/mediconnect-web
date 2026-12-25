/** Money and the clinic's answer, on every screen of a visit. The server's figures and deadline only. */
import { moneyLines, waitingNote, type Appointment } from '@/lib/appointments';

/** Extra rows of a `dl.facts`. */
export function MoneyLines({ visit }: { visit: Appointment }) {
  return moneyLines(visit).map(([label, value]) => (
    <div key={label} className="facts__row"><dt>{label}</dt><dd>{value}</dd></div>
  ));
}

export function WaitingNotice({ visit }: { visit: Appointment }) {
  const note = waitingNote(visit);
  return note ? <p className="notice notice--warning" role="note">{note}</p> : null;
}
