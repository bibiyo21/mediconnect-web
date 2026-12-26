// Booking fees increment 10: what the accepted terms return (booking-fees-wording-4.md). Every amount is the server's.
import { describe, expect, it } from 'vitest';
import { cancellationOutcome, type CancellationPreview } from '@/lib/appointments';
import { cancelBeforeAndAfterApproval, freeCancelText, missedVisitText, termsChanges, type Terms } from '@/lib/terms';

const php = (amount: number) => ({ amount, currency: 'PHP' });
const NOW = new Date('2026-12-26T00:00:00Z');
const UNTIL = '2027-01-04T01:00:00Z';
const PAST = '2026-12-20T01:00:00Z';
const cancellation = (over: Partial<Terms['cancellation']> = {}): Terms['cancellation'] => ({ rule: 'DEADLINE', free_cancellation_hours: 24, free_cancel_until: UNTIL, kept_after_deadline: php(20000), ...over });
const noShow = (over: Partial<Terms['no_show']> = {}): Terms['no_show'] => ({ late_grace_minutes: 15, refund_percent: 0, kept: php(20000), ...over });
const online = { choice: 'FULL_ONLINE' as const, online_due: php(100000), at_clinic_due: php(0) };
const atClinic = { choice: 'CLINIC' as const, online_due: php(0), at_clinic_due: php(100000) };
const terms = (over: Partial<Terms> = {}): Terms => ({
  reservation_id: 'r1', payer_type: 'SELF_PAY', terms_hash: 'h1', consultation_fee: php(100000), reservation_fee: php(20000), reservation_fee_deductible: true,
  follow_up_reduction: php(0), total_due: php(100000), payment_options: [online], approval_mode: 'AUTO',
  cancellation: cancellation(), no_show: noShow(), hold_expires_at: UNTIL, ...over,
});
const say = (over: Partial<Terms['cancellation']>) => freeCancelText(cancellation(over), 'Asia/Manila', NOW);
const WHEN = 'Mon, Jan 4, 2027, 9:00 AM (Philippine time)';
const PROVIDER = ' If the clinic or doctor cancels, nothing is kept.';

describe('before booking: what a cancel returns', () => {
  it.each<[string, Partial<Terms['cancellation']>]>([
    ['free', { rule: 'FREE', free_cancel_until: UNTIL }],
    ['a deadline without a fee', {}],
    ['not refundable without a fee', { rule: 'NON_REFUNDABLE', free_cancel_until: UNTIL }],
  ])('keeps nothing: %s', (_, over) => {
    expect(say({ ...over, kept_after_deadline: php(0) })).toBe('If you cancel before your visit starts, nothing is kept. If you paid online, cancelling sends a refund request for all the money you paid, which staff must approve.');
  });

  it('names the deadline and what is kept after it', () => {
    expect(say({})).toBe(`You can cancel for free until ${WHEN}. If you paid online, cancelling before then sends a refund request for all the money you paid. If you cancel later, ₱200.00 of it is not returned, and the refund request is for the rest, if you paid more. Staff must approve a refund request.${PROVIDER}`);
  });

  it('says that the deadline has passed', () => {
    expect(say({ free_cancel_until: PAST })).toMatch(new RegExp(`^Free cancellation for this time ended on .*Dec 20, 2026.*\\. If you paid online and cancel, ₱200\\.00 is not returned\\. If you paid more, cancelling sends a refund request for the rest, which staff must approve\\.${PROVIDER.replace('.', '\\.')}$`));
  });

  it('says that the fee is not refundable', () => {
    expect(say({ rule: 'NON_REFUNDABLE', free_cancel_until: null })).toBe(`The reservation fee is not refundable. If you paid online and cancel, ₱200.00 is not returned. If you paid more, cancelling sends a refund request for the rest, which staff must approve.${PROVIDER}`);
  });

  it('keeps its beginning where the clinic approves after payment', () => {
    expect(cancelBeforeAndAfterApproval(cancellation({ rule: 'NON_REFUNDABLE', free_cancel_until: null }), 'Asia/Manila')).toMatch(/^If you cancel before the clinic answers, all the money you paid is returned\. After the clinic approves: the reservation fee is not refundable\./);
  });

  it('says what a missed visit keeps, and nothing where it keeps nothing', () => {
    expect(missedVisitText(noShow({ late_grace_minutes: 30, kept: php(10000) }))).toBe('If you do not come, the clinic can record a missed visit from 30 minutes after the start. Then ₱100.00 of the money you paid online is not returned.');
    expect(missedVisitText(noShow({ kept: php(0) }))).toBeNull();
  });
});

describe('the terms changed', () => {
  const changes = (before: Partial<Terms>, after: Partial<Terms>) => termsChanges(terms(before), terms({ ...after, terms_hash: 'h2' }), 'Asia/Manila');

  it('names what is kept after a late cancel and a missed visit, and the grace time', () => {
    expect(changes({}, { cancellation: cancellation({ kept_after_deadline: php(30000) }), no_show: noShow({ kept: php(0), late_grace_minutes: 30 }) })).toEqual([
      'Not returned if you cancel late: was ₱200.00, now ₱300.00',
      'Not returned if you do not come: was ₱200.00, now none',
      'The clinic can now record a missed visit from 30 minutes after the start.',
    ]);
  });

  it('names a fee that is now never returned', () => {
    expect(changes({ cancellation: cancellation({ kept_after_deadline: php(0) }) }, { cancellation: cancellation({ rule: 'NON_REFUNDABLE', free_cancel_until: null }) })).toEqual([
      'The reservation fee is now not refundable if you cancel.',
      'Not returned if you cancel: was none, now ₱200.00',
    ]);
  });

  it('names a new end of free cancellation, also from none', () => {
    expect(changes({ cancellation: cancellation({ rule: 'NON_REFUNDABLE', free_cancel_until: null }) }, {})).toEqual([`Free cancellation now ends ${WHEN}`]);
  });

  it('names no end of free cancellation where nothing is kept after it', () => {
    const free = (free_cancel_until: string) => ({ cancellation: cancellation({ free_cancel_until, kept_after_deadline: php(0) }) });
    expect(changes(free(UNTIL), free(PAST))).toEqual(['The clinic’s booking rules changed.']);
  });

  it.each<[string, Partial<Terms>]>([
    ['an HMO visit', { payer_type: 'HMO', payment_options: [] }],
    ['a visit paid at the clinic', { payment_options: [atClinic] }],
  ])('says no refund line for %s', (_, who) => {
    const out = changes(who, { ...who, cancellation: cancellation({ rule: 'NON_REFUNDABLE', free_cancel_until: null, kept_after_deadline: php(30000) }), no_show: noShow({ kept: php(30000) }) });
    expect(out).toEqual(['The clinic’s booking rules changed.']);
  });
});

describe('cancelling a booked visit', () => {
  const preview = (refund_eligibility: CancellationPreview['refund_eligibility'], amount: number | null, free_cancel_until: string | null): CancellationPreview => ({ refund_eligibility, refund_request_amount: amount === null ? null : php(amount), free_cancel_until });
  const outcome = (p: CancellationPreview) => cancellationOutcome(p, php(100000));

  it('says that the reservation fee is kept where part is returned', () => {
    expect(outcome(preview('PARTIAL', 80000, PAST))).toBe('The reservation fee is not returned. Cancelling will open a refund request for ₱800.00. Staff must approve it before any money is returned.');
  });

  it('does not speak of a free period where the fee is never returned', () => {
    expect(outcome(preview('NONE', null, null))).toBe('The reservation fee is not returned. Cancelling will not open a refund request. If you have paid, contact the clinic.');
  });

  it('keeps the sentence about a period that ended', () => {
    expect(outcome(preview('NONE', null, PAST))).toBe('The free cancellation period has ended. Cancelling will not open a refund request. If you have paid, contact the clinic.');
  });
});
