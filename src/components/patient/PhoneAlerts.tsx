'use client';

/** The app's push switches (GET and PUT /notifications/preferences). Every group is sent each time. */
import { useCallback, useState, type FormEvent } from 'react';
import { Button, Notice } from '@/components/ui';
import { get, put } from '@/lib/api';
import type { components } from '@mediconnect/api-types';
import { useAccountData } from './useAccountData';

type Push = components['schemas']['PushPreferencesResource']['push'];

const GROUPS: [keyof Push, string][] = [
  ['walk_in_doctor_checked_out', 'The doctor left the clinic while you were waiting in a walk-in queue'],
  ['walk_in_cancelled', 'Your walk-in place was cancelled'],
  ['walk_in_transferred', 'Your walk-in was moved to another queue'],
];

export function PhoneAlerts() {
  const read = useCallback((signal: AbortSignal) => get('/notifications/preferences', { signal }), []);
  const { loaded, retry, fail } = useAccountData(read);
  return (
    <div className="wrap">
      <h1>Phone alerts</h1>
      <p className="muted">These are alerts sent to your phone by the MediConnect app. Turning one off does not remove the notice from your Notifications list.</p>
      {loaded.state === 'loading' ? <p role="status" className="muted">Loading your settings…</p> : null}
      {loaded.state === 'error' ? (
        <>
          <Notice tone="error">{loaded.message}</Notice>
          <Button variant="secondary" onClick={retry}>Try again</Button>
        </>
      ) : null}
      {loaded.state === 'ready' ? <Switches initial={(loaded.data as { push: Push }).push} fail={fail} /> : null}
    </div>
  );
}

function Switches({ initial, fail }: { initial: Push; fail: (error: unknown) => string }) {
  const [push, setPush] = useState(initial);
  const [message, setMessage] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      setPush(((await put('/notifications/preferences', { push })) as { push: Push }).push);
      setMessage({ tone: 'success', text: 'Your settings were saved.' });
    } catch (error) {
      setMessage({ tone: 'error', text: fail(error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="booking" onSubmit={(e) => void save(e)}>
      <fieldset className="choices">
        <legend>Send an alert when</legend>
        {GROUPS.map(([key, label]) => (
          <label key={key} className="checkbox">
            <input type="checkbox" checked={push[key]} onChange={(e) => { setPush((p) => ({ ...p, [key]: e.target.checked })); setMessage(null); }} />
            <span>{label}</span>
          </label>
        ))}
      </fieldset>
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      <div className="actions">
        <Button type="submit" loading={busy}>{busy ? 'Saving…' : 'Save settings'}</Button>
      </div>
    </form>
  );
}
