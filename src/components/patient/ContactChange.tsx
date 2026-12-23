'use client';

/**
 * Add or change the email address or mobile number used to sign in (POST /auth/contact/otp,
 * POST /auth/otp/verify, PUT /auth/contact). The server asks for the password again, sends the code to
 * the new address and signs out the other devices.
 */
import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button, Notice, TextField, useFocusFirstError } from '@/components/ui';
import { ApiError, post, put, serverFieldErrors, SignInChanged, userMessage } from '@/lib/api';
import { outcomeUnknown } from '@/lib/appointments';
import { REQUEST_TIMEOUT_MS, useSession } from '@/lib/session';
import { codeError, contactBody, mobileError, RESEND_SECONDS, type Errors } from '@/lib/validation';

export type ContactKind = 'email' | 'mobile';

export const CONTACT_UNKNOWN = 'We could not confirm whether it was changed. Check what your account shows above before trying again.';

export function ContactChange({ kind }: { kind: ContactKind }) {
  const { account, refresh } = useSession();
  const noun = kind === 'email' ? 'email address' : 'mobile number';
  const current = kind === 'email' ? account?.email : account?.mobile_masked;
  const [step, setStep] = useState<'request' | 'code' | 'done'>('request');
  const [contact, setContact] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [challenge, setChallenge] = useState<{ id: string; destination: string } | null>(null);
  // A code is verified once; a retry of the change reuses its token.
  const verified = useRef<{ for: string; token: string } | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [resent, setResent] = useState(false);
  const [wait, setWait] = useState(0);
  const [busy, setBusy] = useState(false);
  // The change was sent and got no answer.
  const [unsure, setUnsure] = useState(false);
  // It was saved after all, as the account read again shows (only an email address is shown whole).
  const saved = unsure && kind === 'email' && current?.toLowerCase() === contact.trim().toLowerCase();
  const shown = saved ? 'done' : step;
  // Kept until the change is known to be saved, so "Send a new code" still works (review-6w9 m-5).
  if (saved && password) setPassword('');
  const form = useFocusFirstError(errors);
  const heading = useRef<HTMLHeadingElement>(null);
  const firstStep = useRef(true);

  useEffect(() => {
    if (firstStep.current) firstStep.current = false;
    else heading.current?.focus();
  }, [shown]);

  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  const go = (next: typeof step) => {
    setUnsure(false);
    setErrors({});
    setFormError(null);
    setResent(false);
    setStep(next);
  };

  const run = async (action: () => Promise<void>, fields: Record<string, string>) => {
    setBusy(true);
    setErrors({});
    setFormError(null);
    setResent(false);
    try {
      await action();
    } catch (error) {
      if (error instanceof SignInChanged) return;
      if (error instanceof ApiError && error.status === 401) void refresh();
      const found = serverFieldErrors(error, fields);
      setErrors(found);
      if (Object.keys(found).length === 0) setFormError(userMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const fields = { email: 'contact', mobile: 'contact', current_password: 'current_password' };
  const body = () => (kind === 'email' ? { email: contact.trim() } : contactBody(contact));
  const limit = () => ({ signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });

  const requestCode = async () => {
    const sent = await post('/auth/contact/otp', { ...body(), current_password: password }, limit());
    setChallenge({ id: sent.challenge_id, destination: sent.destination_masked });
    setCode('');
    verified.current = null;
    setWait(RESEND_SECONDS);
  };

  const submitRequest = (e: FormEvent) => {
    e.preventDefault();
    const found: Errors = {};
    const value = contact.trim();
    if (!value) found.contact = `Enter your new ${noun}.`;
    else if (kind === 'email' && !('email' in contactBody(value))) found.contact = 'Enter a valid email address.';
    else if (kind === 'mobile') {
      const invalid = mobileError(value);
      if (invalid) found.contact = invalid;
    }
    if (!password) found.current_password = 'Enter your password.';
    if (Object.keys(found).length) return setErrors(found);
    void run(async () => {
      await requestCode();
      go('code');
    }, fields);
  };

  const submitCode = (e: FormEvent) => {
    e.preventDefault();
    const invalid = codeError(code);
    if (invalid) return setErrors({ code: invalid });
    void run(async () => {
      const key = `${challenge!.id}:${code.trim()}`;
      if (verified.current?.for !== key) {
        const data = await post('/auth/otp/verify', { challenge_id: challenge!.id, code: code.trim() }, limit());
        verified.current = { for: key, token: data.verification_token };
      }
      try {
        await put('/auth/contact', { ...body(), verification_token: verified.current.token }, limit());
      } catch (error) {
        if (error instanceof ApiError && 'verification_token' in error.errors) verified.current = null;
        if (!outcomeUnknown(error) || error instanceof SignInChanged) throw error;
        // It may have been saved: show what the server has now.
        await refresh();
        setUnsure(true);
        setFormError(CONTACT_UNKNOWN);
        return;
      }
      setPassword('');
      await refresh();
      go('done');
    }, { code: 'code', verification_token: 'code', email: 'code', mobile: 'code' });
  };

  const resend = () =>
    void run(async () => {
      await requestCode();
      setResent(true);
    }, fields);

  return (
    <div className="wrap">
      <h1>Your {noun}</h1>
      <p className="muted">On your account now: {current ? `${current}. You sign in with it.` : 'none.'}</p>
      {shown === 'done' ? (
        <>
          <h2 ref={heading} tabIndex={-1}>Your {noun} was changed</h2>
          <p>Your other devices were signed out.</p>
          <p><Link href="/account">Back to my account</Link></p>
        </>
      ) : (
        <form key={step} ref={form} noValidate className="booking" method="post" onSubmit={step === 'request' ? submitRequest : submitCode}>
          <h2 ref={heading} tabIndex={-1}>{step === 'request' ? `Step 1 of 2: New ${noun}` : 'Step 2 of 2: Enter your code'}</h2>
          {formError ? <Notice tone="error">{formError}</Notice> : null}
          {resent ? <Notice tone="success">A new code has been requested.</Notice> : null}
          {step === 'request' ? (
            <>
              <p>We send a 6-digit code to the new {noun}. Your other devices are signed out after the change.</p>
              <TextField label={`New ${noun}`} type={kind === 'email' ? 'email' : 'tel'} autoComplete={kind === 'email' ? 'email' : 'tel'} autoCapitalize="none" spellCheck={false} hint={kind === 'mobile' ? 'For example 0917 123 4567' : undefined} value={contact} error={errors.contact} onChange={(e) => setContact(e.target.value)} />
              <TextField label="Password" type="password" autoComplete="current-password" hint="Enter your password to confirm it is you." value={password} error={errors.current_password} onChange={(e) => setPassword(e.target.value)} />
              <div className="actions">
                <Button type="submit" loading={busy}>{busy ? 'Sending…' : 'Send code'}</Button>
                <Link href="/account">Back to my account</Link>
              </div>
            </>
          ) : (
            <>
              <p>If {challenge?.destination} can receive a code, we have sent one. It expires in a few minutes.</p>
              <TextField label="6-digit code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} error={errors.code} onChange={(e) => setCode(e.target.value)} />
              {errors.current_password ? <p className="field-error" role="alert">{errors.current_password}</p> : null}
              <div className="actions">
                {/* A mobile number is shown masked, so only the person can tell whether it was saved. */}
                {unsure && kind === 'mobile' ? <Link className="button" href="/account">Check your account</Link> : <Button type="submit" loading={busy}>{busy ? 'Saving…' : `Save new ${noun}`}</Button>}
                <Button type="button" variant="secondary" disabled={busy || wait > 0} onClick={resend}>{wait > 0 ? `Send a new code (in ${wait} s)` : 'Send a new code'}</Button>
                <Button type="button" variant="secondary" disabled={busy} onClick={() => go('request')}>Change what you entered</Button>
              </div>
            </>
          )}
        </form>
      )}
    </div>
  );
}
