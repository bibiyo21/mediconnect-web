'use client';

/** Signed-in devices (GET /auth/devices, DELETE /auth/devices/{id}): the person's own only. */
import { useCallback, useRef, useState } from 'react';
import { Button, Notice } from '@/components/ui';
import { ApiError, del, get } from '@/lib/api';
import { formatWhen } from '@/lib/appointments';
import type { components } from '@mediconnect/api-types';
import { useAccountData } from './useAccountData';

type Device = components['schemas']['DeviceResource'];

const PLATFORM: Record<Device['platform'], string> = { IOS: 'iPhone or iPad', ANDROID: 'Android device', WEB: 'Web browser' };

export function DeviceList() {
  const read = useCallback((signal: AbortSignal) => get('/auth/devices', { signal }), []);
  const { loaded, reload, retry, fail } = useAccountData(read);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  const remove = async (id: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await del('/auth/devices/{deviceId}', { params: { deviceId: id } });
      setMessage({ tone: 'success', text: 'That device was signed out.' });
    } catch (error) {
      // 404: it is no longer signed in; the list below says what is.
      setMessage(error instanceof ApiError && error.status === 404 ? { tone: 'success', text: 'That device is already signed out.' } : { tone: 'error', text: fail(error) });
    } finally {
      // Also after a lost answer: show what the server has now.
      await reload();
      setBusy(false);
      setConfirming(null);
      heading.current?.focus();
    }
  };

  const devices = loaded.state === 'ready' ? (loaded.data as Device[]) : [];

  return (
    <div className="wrap">
      <h1 ref={heading} tabIndex={-1}>Signed-in devices</h1>
      <p className="muted">Sign out any device you do not recognise, then reset your password from the sign-in page.</p>
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      {loaded.state === 'loading' ? <p role="status" className="muted">Loading your devices…</p> : null}
      {loaded.state === 'error' ? (
        <>
          <Notice tone="error">{loaded.message}</Notice>
          <Button variant="secondary" onClick={retry}>Try again</Button>
        </>
      ) : null}
      {loaded.state === 'ready' && loaded.stale ? (
        <>
          <Notice tone="error">{loaded.stale} The list below may be out of date.</Notice>
          <Button variant="secondary" onClick={() => void reload()}>Load the list again</Button>
        </>
      ) : null}
      {loaded.state === 'ready' && devices.length === 0 ? <p className="empty">No signed-in devices are listed.</p> : null}
      <ul className="directory-list">
        {devices.map((d) => {
          const name = d.device_name ?? PLATFORM[d.platform];
          // Several browsers share a name, so the last use tells them apart.
          const used = d.last_seen_at ? formatWhen(d.last_seen_at) : 'not recorded';
          return (
            <li key={d.id} className="directory-card">
              <h2>{name}</h2>
              {d.current ? <p className="badge">This browser</p> : null}
              {d.device_name ? <p className="muted">{PLATFORM[d.platform]}</p> : null}
              <p className="muted small">Last used: {used}</p>
              {d.current ? null : confirming === d.id ? (
                <div role="group" aria-labelledby={`remove-${d.id}`}>
                  <p id={`remove-${d.id}`}>Sign out {name}? Whoever uses it has to sign in again.</p>
                  <div className="actions">
                    <Button loading={busy} onClick={() => void remove(d.id)} autoFocus>{busy ? 'Signing out…' : 'Yes, sign it out'}</Button>
                    <Button variant="secondary" disabled={busy} onClick={() => { setConfirming(null); heading.current?.focus(); }}>Keep it</Button>
                  </div>
                </div>
              ) : (
                <div className="actions">
                  <Button variant="secondary" onClick={() => { setConfirming(d.id); setMessage(null); }}>Sign out this device<span className="sr-only">: {name}, last used {used}</span></Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
