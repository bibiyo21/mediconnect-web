'use client';

/** What a self-pay visit costs, how it can be paid, and what booking and cancelling it mean. All from the server's terms. */
import { useEffect, useRef } from 'react';
import { formatFee } from '@/lib/appointments';
import { cancelBeforeAndAfterApproval, freeCancelText, missedVisitText, needsApproval, nothingOnlineText, optionLabel, PAID_THEN_APPROVED, paidThenApproved, PAYMENT_CONFIRMS, type PaymentChoice, type PaymentOption, type Terms } from '@/lib/terms';

type Props = {
  terms: Terms;
  /** The chosen way to pay; the only one when just one is offered. */
  option: PaymentOption | undefined;
  timeZone: string;
  disabled: boolean;
  /** The patient pressed the button without choosing: said by the choice, which takes focus. */
  missing: boolean;
  onChoose: (choice: PaymentChoice) => void;
};

export function BookingTerms({ terms, option, timeZone, disabled, missing, onChoose }: Props) {
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (missing) first.current?.focus();
  }, [missing]);

  const approval = needsApproval(terms, option);
  const byHand = paidThenApproved(terms, option);
  const priced = terms.consultation_fee.amount > 0;
  const several = terms.payment_options.length > 1;
  const online = option ? option.choice !== 'CLINIC' : terms.payment_options.some((o) => o.choice !== 'CLINIC');
  const reduction = terms.follow_up_reduction;
  const fee = terms.reservation_fee;
  const missedVisit = missedVisitText(terms.no_show);

  return (
    <>
      {priced ? (
        <>
          <h3>Price and terms</h3>
          <dl className="facts">
            <dt>Consultation fee</dt><dd>{formatFee(terms.consultation_fee)}</dd>
            <dt>Reservation fee</dt>
            <dd>{fee.amount > 0 ? terms.reservation_fee_deductible ? `${formatFee(fee)}. The reservation fee is part of the consultation fee.` : `${formatFee(fee)}, on top of the consultation fee` : reduction.amount > 0 ? 'Waived' : 'None'}</dd>
            <dt>Total for this visit</dt><dd>{formatFee(terms.total_due)}</dd>
            {option && !several ? <><dt>How you pay</dt><dd>{option.choice === 'CLINIC' ? 'Pay at the clinic' : option.choice === 'RESERVATION_FEE' ? 'Reservation fee online' : 'Everything online'}</dd></> : null}
            {option ? (
              <>
                <dt>To pay online now</dt><dd>{option.online_due.amount > 0 ? formatFee(option.online_due) : 'Nothing'}</dd>
                <dt>To pay at the clinic</dt><dd>{option.at_clinic_due.amount > 0 ? formatFee(option.at_clinic_due) : 'Nothing'}</dd>
              </>
            ) : null}
          </dl>
          {reduction.amount > 0 ? (
            <p>Follow-up visit: {fee.amount > 0 ? `the reservation fee is ${formatFee(reduction)} lower` : `you do not pay the ${formatFee(reduction)} reservation fee`}, because our records show an earlier completed visit.</p>
          ) : null}
          {several ? (
            <fieldset className="choices" disabled={disabled}>
              <legend>How do you want to pay?</legend>
              {terms.payment_options.map((o, i) => (
                <label key={o.choice} className="checkbox">
                  <input ref={i === 0 ? first : undefined} type="radio" name="payment-choice" checked={option?.choice === o.choice} aria-describedby={missing ? 'payment-choice-error' : undefined} onChange={() => onChoose(o.choice)} />
                  {optionLabel(o)}
                </label>
              ))}
              {missing ? <p id="payment-choice-error" className="field-error" role="alert">Choose how to pay.</p> : null}
            </fieldset>
          ) : null}
        </>
      ) : null}
      {byHand ? (
        <p className="notice notice--warning" role="note">{PAID_THEN_APPROVED}</p>
      ) : option && option.choice !== 'CLINIC' ? (
        <p className="notice notice--warning" role="note">
          {PAYMENT_CONFIRMS}
        </p>
      ) : approval ? (
        <p className="notice notice--warning" role="note">The clinic must approve your request before your visit is confirmed. If it does not answer in time, the request ends and the time is released.</p>
      ) : option ? (
        <p className="notice" role="note">You pay at the clinic. You do not pay anything online.</p>
      ) : null}
      {priced && online ? (
        <>
          <p>{(byHand ? cancelBeforeAndAfterApproval : freeCancelText)(terms.cancellation, timeZone)}</p>
          {missedVisit ? <p>{missedVisit}</p> : null}
        </>
      ) : priced ? (
        <p>{nothingOnlineText(terms.payer_type)}</p>
      ) : null}
    </>
  );
}
