'use client';

/** The clinic's answer about HMO coverage, and the patient's consent to pay when it failed. The visit is never cancelled by it. */
import { useState, type FormEvent } from 'react';
import { Button, Notice, useFocusFirstError } from '@/components/ui';
import { ApiError, post, userMessage } from '@/lib/api';
import { formatFee, inDoubt, useIdempotencyKey, type AppointmentDetail } from '@/lib/appointments';
import { COVERAGE_TEXT, isLive, nextSteps, offersSelfPay, type Coverage } from '@/lib/hmo';
import { useSession } from '@/lib/session';

/** The server's refusals, reworded: its own text can read as if the visit were lost. */
const REFUSALS: Record<string, string> = {
  coverage_closed: 'This coverage check can no longer be changed here. Check what is shown now, or contact the clinic.',
  coverage_not_failed: 'The clinic’s answer changed, so your agreement was not saved. Check what is shown now.',
  fee_changed: 'The fee changed, so nothing was saved. Check the fee shown and confirm again.',
};

type Props = { appointment: AppointmentDetail; coverage: Coverage; onChanged: () => Promise<void> };

export function CoveragePanel({ appointment: a, coverage, onChanged }: Props) {
  const { refresh } = useSession();
  const [agreed, setAgreed] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const form = useFocusFirstError(errors);
  const key = useIdempotencyKey();
  const words = COVERAGE_TEXT[coverage.status];
  const canPay = offersSelfPay(coverage, a.status, a.fee.amount);
  const agreement = coverage.self_pay_consented ? `You agreed to pay ${formatFee(a.fee)} yourself.` : null;

  const consent = async (event: FormEvent) => {
    event.preventDefault();
    if (!agreed) return setErrors({ consent: 'Tick the box to agree.' });
    setErrors({});
    setMessage(null);
    setBusy(true);
    const body = { consent: true as const, accepted_fee_amount: a.fee.amount };
    try {
      await post('/hmos/coverage-checks/{id}/self-pay-consent', body, { params: { id: coverage.id }, idempotencyKey: key.keyFor(`${coverage.id}:${a.fee.amount}`) });
      key.settle();
      setAgreed(false);
      setMessage({ tone: 'success', text: 'You agreed to pay the fee yourself.' });
      await onChanged();
    } catch (error) {
      key.settle(error);
      if (error instanceof ApiError && error.status === 401) void refresh();
      setMessage({ tone: 'error', text: inDoubt(error) ? 'We do not know whether your answer was saved. Try again; it will not be saved twice.' : (error instanceof ApiError && error.reasonCode && REFUSALS[error.reasonCode]) || userMessage(error) });
      if (error instanceof ApiError && error.status === 409) {
        setAgreed(false);
        await onChanged();
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="detail-section" aria-labelledby="coverage">
      <h2 id="coverage">HMO coverage: {words.label}</h2>
      {/* A success notice goes if the server no longer reports the agreement. A move keeps it. */}
      {message && (message.tone === 'error' || coverage.self_pay_consented) ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      {['CANCELLED', 'EXPIRED', 'NO_SHOW'].includes(a.status) ? (
        <p>This visit is not booked any more. Contact the clinic about anything still open.</p>
      ) : a.status === 'COMPLETED' ? (
        <p>This visit is over. {agreement ?? 'Contact the clinic about anything still open.'}</p>
      ) : agreement ? (
        <p>{agreement} Your visit is still booked. Pay at the clinic.</p>
      ) : (
        <>
          <p>{words.text}{isLive(a.status) ? nextSteps(coverage, canPay, a.allowed_actions.includes('cancel')) : ''}</p>
          {coverage.blocking_reason && isLive(a.status) ? (
            <p className="notice notice--warning" role="note">Your HMO coverage cannot be confirmed for this visit as it stands. {coverage.blocking_reason.message} Contact the clinic before your visit.</p>
          ) : null}
          {coverage.loa_required && (coverage.status === 'PENDING' || coverage.status === 'VERIFIED') ? <p>Your HMO needs an approval letter (LOA) for this visit. Ask the clinic about it.</p> : null}
        </>
      )}
      {canPay ? (
        <form ref={form} className="booking" onSubmit={(e) => void consent(e)} noValidate>
          <label className="checkbox">
            <input type="checkbox" checked={agreed} aria-invalid={errors.consent ? true : undefined} aria-describedby={errors.consent ? 'consent-error' : undefined} onChange={(e) => setAgreed(e.target.checked)} />
            I agree to pay {formatFee(a.fee)} myself at the clinic.
          </label>
          {errors.consent ? <p id="consent-error" className="field-error">{errors.consent}</p> : null}
          <Button type="submit" loading={busy}>{busy ? 'Saving…' : 'Pay the fee myself'}</Button>
        </form>
      ) : null}
    </section>
  );
}
