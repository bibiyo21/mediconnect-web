'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { RefusedAccount } from './RefusedAccount';
import { Button, Notice, PageState, TextField, useFocusFirstError } from '@/components/ui';
import { ApiError, newAttempt, post, serverFieldErrors, userMessage, type PostData } from '@/lib/api';
import { afterSignIn, withNext } from '@/lib/next';
import { REQUEST_TIMEOUT_MS, SESSION_CHANNEL, SIGNED_OUT, SIGNED_OUT_BROWSER, useSession, type SessionStatus } from '@/lib/session';
import type { Errors } from '@/lib/validation';

type LoginData = PostData<'/auth/login'> | PostData<'/auth/mfa/verify'>;

const NO_SESSION = 'Your details were accepted, but this browser did not keep you signed in. Allow cookies and try again.';
const MFA_SETUP = 'This account needs two-step sign-in set up first. That cannot be done on this website. Set it up in';

/** Only a web address is linked; anything else counts as no address. */
function webAddress(value: string | null): string | null {
  try {
    return value && ['http:', 'https:'].includes(new URL(value).protocol) ? value : null;
  } catch {
    return null;
  }
}
const STILL_SIGNED_IN = 'We could not finish signing you out of this browser, so the session can stay open until it expires.';

/**
 * Ends the server session; false when it may still be open. A newer sign-in, pressed here (`newer`) or accepted in
 * another window, stops it: an answer that came after would take that person's cookie. There is then nothing left
 * to try again, as trying would sign the newer person out.
 *
 * `ask` checks who is signed in first, for a sign-out tried again later: a sign-in in another window shares this
 * browser's cookie, so nothing is sent unless the server still answers as signed out.
 */
async function endSession(newer: AbortSignal, ask?: () => Promise<SessionStatus>): Promise<boolean> {
  const stop = new AbortController();
  let replaced = false;
  const replace = () => {
    replaced = true;
    stop.abort();
  };
  newer.addEventListener('abort', replace);
  const windows = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(SESSION_CHANNEL);
  windows?.addEventListener('message', (event) => event.data === 'changed' && replace());
  AbortSignal.timeout(REQUEST_TIMEOUT_MS).addEventListener('abort', () => stop.abort());
  try {
    const found = await ask?.();
    // Somebody is signed in here now (their page shows), or it cannot be told.
    if (found && found !== 'signedOut') return replaced || found !== 'unavailable';
    await post('/auth/logout', undefined, { signal: stop.signal });
    return true;
  } catch (error) {
    // 401: there is no session left to end.
    return replaced || (error instanceof ApiError && error.status === 401);
  } finally {
    windows?.close();
  }
}

export function SignInForm() {
  const router = useRouter();
  const { status, notice, refresh, cancelCheck, announce, clearNotice } = useSession();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [leftOpen, setLeftOpen] = useState(false);
  const [mfaSetup, setMfaSetup] = useState<{ url: string | null } | null>(null);
  const form = useFocusFirstError(errors);

  useEffect(() => {
    if (status === 'signedIn') router.replace(afterSignIn(window.location.search));
  }, [status, router]);

  if (status === 'refused') return <RefusedAccount title="Sign in" />;
  if (status === 'unavailable') return <PageState title="Sign in" message="We could not reach MediConnect. Check your connection and try again." onRetry={() => void refresh()} />;
  if (status !== 'signedOut') return <PageState title="Sign in" message="Loading…" />;

  const run = async (action: () => Promise<void>, fields: Record<string, string>) => {
    cancelCheck();
    setBusy(true);
    setErrors({});
    setFormError(null);
    setMfaSetup(null);
    try {
      await action();
    } catch (error) {
      const found = serverFieldErrors(error, fields);
      setErrors(found);
      if (Object.keys(found).length === 0) setFormError(userMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const finish = async (data: LoginData, press: AbortSignal) => {
    if ('mfa_required' in data) {
      setPassword('');
      setChallengeId(data.mfa_challenge_id);
      return;
    }
    announce();
    if (data.mfa.setup_required) {
      // The server has opened a session limited to MFA setup, which this site cannot do: close it.
      const closed = await endSession(press);
      setPassword('');
      setChallengeId(null);
      setCode('');
      setMfaSetup({ url: webAddress(data.mfa.setup_url) });
      setLeftOpen(!closed);
      return;
    }
    setLeftOpen(false);
    const result = await refresh();
    if (result === 'signedOut') setFormError(NO_SESSION);
    if (result === 'unavailable') setFormError(userMessage(null));
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const missing: Errors = {};
    if (!identifier.trim()) missing.identifier = 'Enter your email address or mobile number.';
    if (!password) missing.password = 'Enter your password.';
    if (Object.keys(missing).length > 0) return setErrors(missing);
    void run(async () => {
      const press = newAttempt();
      await finish(await post('/auth/login', { identifier: identifier.trim(), password }, { signal: press }), press);
    }, { identifier: 'identifier', password: 'password' });
  };

  const retrySignOut = async () => {
    setBusy(true);
    setLeftOpen(!(await endSession(newAttempt(), refresh)));
    // The check above may have left the reason for two-step sign-in, which is already on screen here.
    clearNotice();
    setBusy(false);
  };

  const verify = (event: FormEvent) => {
    event.preventDefault();
    // Authenticator apps show "123 456"; recovery codes have no spaces either.
    const value = code.replace(/\s/g, '');
    if (!value) return setErrors({ code: 'Enter the code.' });
    void run(async () => {
      // Six digits is an authenticator code; anything else is one of the saved recovery codes.
      const body = { mfa_challenge_id: challengeId as string, ...(/^\d{6}$/.test(value) ? { code: value } : { recovery_code: value }) };
      const press = newAttempt();
      await finish(await post('/auth/mfa/verify', body, { signal: press }), press);
    }, { code: 'code', recovery_code: 'code' });
  };

  if (challengeId) {
    return (
      <form key="mfa" ref={form} className="form-card" onSubmit={verify} noValidate>
        <h1>Two-step sign-in</h1>
        <p>Enter the 6-digit code from your authenticator app, or one of your recovery codes.</p>
        {formError ? <Notice tone="error">{formError}</Notice> : null}
        <TextField label="Code" autoComplete="one-time-code" maxLength={20} autoFocus value={code} onChange={(e) => setCode(e.target.value)} error={errors.code} />
        <Button type="submit" loading={busy}>{busy ? 'Checking…' : 'Verify'}</Button>
        <Button type="button" variant="secondary" onClick={() => { setChallengeId(null); setCode(''); setErrors({}); setFormError(null); }}>Start again</Button>
      </form>
    );
  }

  return (
    <form key="password" ref={form} className="form-card" method="post" onSubmit={submit} noValidate>
      <h1>Sign in</h1>
      {notice && !formError && !mfaSetup ? <Notice tone={notice === SIGNED_OUT || notice === SIGNED_OUT_BROWSER ? 'success' : 'info'}>{notice}</Notice> : null}
      {formError ? <Notice tone="error">{formError}</Notice> : null}
      {mfaSetup ? (
        <Notice tone="error">
          {MFA_SETUP} {mfaSetup.url ? <>the clinic console: <a href={mfaSetup.url} target="_blank" rel="noopener noreferrer">{mfaSetup.url}</a> (opens a new tab).</> : 'the clinic console; ask your administrator.'}
        </Notice>
      ) : null}
      {leftOpen ? (
        <>
          <Notice tone="error">{STILL_SIGNED_IN}</Notice>
          <Button type="button" variant="secondary" disabled={busy} onClick={() => void retrySignOut()}>Try signing out again</Button>
        </>
      ) : null}
      <TextField label="Email or mobile number" autoComplete="username" autoCapitalize="none" spellCheck={false} value={identifier} onChange={(e) => setIdentifier(e.target.value)} error={errors.identifier} />
      <TextField label="Password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} error={errors.password} />
      <Button type="submit" loading={busy}>{busy ? 'Signing in…' : 'Sign in'}</Button>
      <p><Link href={withNext('/reset-password', window.location.search)}>Forgot your password?</Link></p>
      <p>New to MediConnect? <Link href={withNext('/register', window.location.search)}>Create an account</Link></p>
    </form>
  );
}
