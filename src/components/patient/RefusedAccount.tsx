'use client';

/** The server will not let the signed-in account use its session (a suspension): why, and a way out (review-6w10 m-4). */
import { useEffect, useRef, useState } from 'react';
import { Button, Notice } from '@/components/ui';
import { useSession } from '@/lib/session';

export function RefusedAccount({ title }: { title: string }) {
  const { notice, signOutBrowser, refresh } = useSession();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  // It replaces a page, so the keyboard starts here (review-6w11 n-2).
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);

  const leave = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await signOutBrowser();
    } catch {
      setFailed(true);
    }
    setBusy(false);
  };

  return (
    <div className="form-card">
      <h1 ref={heading} tabIndex={-1}>{title}</h1>
      <Notice tone="error">{notice}</Notice>
      <p>You may still be signed in on this browser. Sign out before somebody else signs in here.</p>
      {failed ? <Notice tone="error">We could not confirm that you are signed out. Check your connection and try again.</Notice> : null}
      <div className="actions">
        <Button variant="secondary" loading={busy} onClick={() => void leave()}>Sign out of this browser</Button>
        <Button variant="secondary" onClick={() => void refresh()}>Try again</Button>
      </div>
    </div>
  );
}
