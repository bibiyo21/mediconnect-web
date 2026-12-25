'use client';

/** How the visit is paid. HMO needs a saved card of the patient the time is held for. */
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Notice, SelectField } from '@/components/ui';
import { ApiError, get, userMessage } from '@/lib/api';
import { cardBlocked, cardLabel, COVERAGE_BEFORE_BOOKING, type Membership } from '@/lib/hmo';
import { useSession } from '@/lib/session';

type Props = {
  /** '' for the signed-in patient. */
  dependentId: string;
  /** The visit's local date, YYYY-MM-DD. */
  date: string;
  payer: 'SELF_PAY' | 'HMO';
  cardId: string;
  disabled: boolean;
  /** Goes up when a booking was refused over the chosen card: the cards are read again. */
  stale: number;
  onPayer: (payer: 'SELF_PAY' | 'HMO') => void;
  onCard: (id: string) => void;
};

export function HmoChoice({ dependentId, date, payer, cardId, disabled, stale, onPayer, onCard }: Props) {
  const { refresh } = useSession();
  const [cards, setCards] = useState<Membership[] | 'idle' | 'loading' | { error: string }>('idle');

  const load = useCallback(async () => {
    setCards('loading');
    try {
      const patientId = dependentId || (await get('/patients/me')).id;
      setCards(await get('/patients/me/hmo-memberships', { query: { patient_profile_id: patientId, per_page: '100' } }));
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) void refresh();
      setCards({ error: userMessage(error) });
    }
  }, [dependentId, refresh]);

  // Only a new refusal reads the cards again, not every new load() after one.
  const seen = useRef(stale);
  useEffect(() => {
    if (stale === seen.current) return;
    seen.current = stale;
    void load();
  }, [stale, load]);

  const list = Array.isArray(cards) ? cards : [];
  const usable = list.filter((c) => !cardBlocked(c, date));
  const blocked = list.filter((c) => cardBlocked(c, date));

  return (
    <fieldset className="choices" disabled={disabled}>
      <legend>How will you pay?</legend>
      <label className="checkbox">
        <input type="radio" name="payer" checked={payer === 'SELF_PAY'} onChange={() => { onPayer('SELF_PAY'); onCard(''); }} />
        I will pay myself
      </label>
      <label className="checkbox">
        <input type="radio" name="payer" checked={payer === 'HMO'} onChange={() => { onPayer('HMO'); if (!Array.isArray(cards)) void load(); }} />
        Use an HMO card
      </label>
      {payer === 'HMO' ? (
        <>
          {cards === 'loading' ? <p role="status" className="muted">Loading your HMO cards…</p> : null}
          {typeof cards === 'object' && 'error' in cards ? (
            <>
              <Notice tone="error">{cards.error}</Notice>
              <Button type="button" variant="secondary" onClick={() => void load()}>Load cards again</Button>
            </>
          ) : null}
          {Array.isArray(cards) ? (
            <>
              {usable.length > 0 ? (
                <SelectField label="HMO card" value={cardId} onChange={(e) => onCard(e.target.value)}>
                  <option value="">Choose a card</option>
                  {usable.map((c) => <option key={c.id} value={c.id}>{cardLabel(c)}</option>)}
                </SelectField>
              ) : (
                <p className="empty">There is no HMO card you can use for this visit.</p>
              )}
              {blocked.map((c) => <p key={c.id} className="muted small">{cardLabel(c)} cannot be used: {cardBlocked(c, date)}.</p>)}
              <p><Link href="/account/hmo-cards" target="_blank" rel="noopener">Add an HMO card (opens in a new tab)</Link></p>
              <Button type="button" variant="secondary" onClick={() => { onCard(''); void load(); }}>Check my cards again</Button>
            </>
          ) : null}
          <p className="notice notice--warning" role="note">{COVERAGE_BEFORE_BOOKING} Booking is refused if the doctor or clinic is not confirmed for that HMO.</p>
        </>
      ) : null}
    </fieldset>
  );
}
