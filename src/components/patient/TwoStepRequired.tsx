'use client';

/**
 * Shown in place of every signed-in page when the server asks this session for two-step sign-in (401
 * MFA_REQUIRED, for example after a clinic manager invitation). This site cannot set it up, and the API gives
 * no setup address with that answer. The words follow the phone app's notice, and hold for an account that
 * has already set it up elsewhere.
 */
import { useEffect, useRef, useState } from 'react';
import { Button, Notice } from '@/components/ui';

export function TwoStepRequired({ done, onSignOut }: { done: string | null; onSignOut: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  // It replaces a page, so the keyboard starts here.
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);

  const leave = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await onSignOut();
    } catch {
      setFailed(true);
    }
    setBusy(false);
  };

  return (
    <div className="form-card">
      <h1 ref={heading} tabIndex={-1}>Two-step sign-in</h1>
      {done ? <Notice tone="success">{done}</Notice> : null}
      <Notice tone="error">This account needs two-step sign-in, which cannot be set up on this website. If it is not set up yet, set it up in the clinic console; ask your administrator.</Notice>
      <p>When it is set up, sign out here and sign in again.</p>
      {failed ? <Notice tone="error">We could not confirm that you are signed out. Check your connection and try again.</Notice> : null}
      <Button variant="secondary" loading={busy} onClick={() => void leave()}>{busy ? 'Signing out…' : 'Sign out'}</Button>
    </div>
  );
}
