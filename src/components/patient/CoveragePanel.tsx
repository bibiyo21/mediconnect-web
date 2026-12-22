'use client';

/** The clinic's answer about HMO coverage, and the patient's consent to pay when it failed. The visit is never cancelled by it. */
import { useState, type FormEvent } from 'react';
import { Button, Notice, useFocusFirstError } from '@/components/ui';
import { ApiError, post, userMessage } from '@/lib/api';
import { formatFee, inDoubt, useIdempotencyKey, type AppointmentDetail } from '@/lib/appointments';
import { COVERAGE_TEXT, offersSelfPay, type Coverage } from '@/lib/hmo';
import { useSession } from '@/lib/session';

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
  // The wording below says the visit is booked, so it is only for a visit that still is.
  const booked = ['CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS'].includes(a.status);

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
      setMessage({ tone: 'success', text: 'You agreed to pay the fee yourself.' });
      await onChanged();
    } catch (error) {
      key.settle(error);
      if (error instanceof ApiError && error.status === 401) void refresh();
      setMessage({ tone: 'error', text: inDoubt(error) ? 'We do not know whether your answer was saved. Try again; it will not be saved twice.' : userMessage(error) });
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
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      {!booked ? (
        <p>This visit is not booked any more. Contact the clinic about anything still open.</p>
      ) : coverage.self_pay_consented ? (
        <p>You agreed to pay {formatFee(a.fee)} yourself. Your visit is still booked. Pay at the clinic.</p>
      ) : (
        <>
          <p>{words.text}</p>
          {coverage.loa_required && (coverage.status === 'PENDING' || coverage.status === 'VERIFIED') ? <p>Your HMO needs an approval letter (LOA) for this visit. Ask the clinic about it.</p> : null}
        </>
      )}
      {offersSelfPay(coverage, a.status) ? (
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
