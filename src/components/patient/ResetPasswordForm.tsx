'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { RefusedAccount } from './RefusedAccount';
import { Button, Notice, PageState, TextField, useFocusFirstError } from '@/components/ui';
import { ApiError, post, serverFieldErrors, userMessage } from '@/lib/api';
import { withNext } from '@/lib/next';
import { useSession } from '@/lib/session';
import { codeError, contactBody, contactError, passwordError, RESEND_SECONDS, type Errors } from '@/lib/validation';

const TITLE = 'Reset your password';

/** No answer, or a server fault, after sending the new password: it may or may not have been saved. */
export const UNKNOWN_OUTCOME = 'We could not confirm whether your password was changed. Try signing in with the new password. If that does not work, try again here.';

/** The retry after UNKNOWN_OUTCOME: the first attempt used the token, so the retry finds it spent. */
export const MAY_HAVE_CHANGED = 'Your password may already have been changed. Try signing in with it. If that does not work, request a new code here.';

type Step = 'contact' | 'code' | 'password' | 'done';

const HEADINGS: Record<Step, string> = { contact: 'Step 1 of 3: Your contact', code: 'Step 2 of 3: Enter your code', password: 'Step 3 of 3: New password', done: 'Password changed' };

/**
 * Password reset (docs/authentication.md §2): code request, code check, new password. The
 * wording never says whether an account exists, as the API answers both cases the same way.
 * The contact, code and verification token stay in memory only; a reload starts again.
 */
export function ResetPasswordForm() {
  const { status, refresh, clearNotice } = useSession();
  const [step, setStep] = useState<Step>('contact');
  const [contact, setContact] = useState('');
  const [challenge, setChallenge] = useState<{ id: string; destination: string } | null>(null);
  const [code, setCode] = useState('');
  const [token, setToken] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [resent, setResent] = useState(false);
  const [mayHaveChanged, setMayHaveChanged] = useState(false);
  const [wait, setWait] = useState(0);
  const [busy, setBusy] = useState(false);
  const form = useFocusFirstError(errors);
  const heading = useRef<HTMLHeadingElement>(null);
  const firstStep = useRef(true);

  // A "signed out" message is for the visit it happened on, not the next one.
  useEffect(clearNotice, [clearNotice]);

  useEffect(() => {
    // Announce each new step; not the first render, so page load keeps normal focus order.
    if (firstStep.current) firstStep.current = false;
    else heading.current?.focus();
  }, [step]);

  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  // Not rendered before the browser takes over, so a form is never submitted natively.
  if (status === 'loading') return <PageState title={TITLE} message="Loading…" />;
  if (status === 'refused') return <RefusedAccount title={TITLE} />;
  if (status === 'unavailable') return <PageState title={TITLE} message="We could not reach MediConnect. Check your connection and try again." onRetry={() => void refresh()} />;

  const go = (next: Step) => {
    setErrors({});
    setFormError(null);
    setResent(false);
    setStep(next);
  };

  const run = async (action: () => Promise<void>, fields: Record<string, string>, failure: (error: unknown) => string = userMessage) => {
    setBusy(true);
    setErrors({});
    setFormError(null);
    setResent(false);
    try {
      await action();
    } catch (error) {
      // An expired verification cannot be retried: a new code is needed.
      if (error instanceof ApiError && 'verification_token' in error.errors) {
        setToken('');
        setPassword('');
        setConfirmation('');
        setStep('contact');
        setFormError(mayHaveChanged ? MAY_HAVE_CHANGED : userMessage(error));
        return;
      }
      const found = serverFieldErrors(error, fields);
      setErrors(found);
      if (Object.keys(found).length === 0) setFormError(failure(error));
    } finally {
      setBusy(false);
    }
  };

  const requestCode = async () => {
    const sent = await post('/auth/forgot-password', contactBody(contact));
    setChallenge({ id: sent.challenge_id, destination: sent.destination_masked });
    setCode('');
    setWait(RESEND_SECONDS);
  };

  const submitContact = (event: FormEvent) => {
    event.preventDefault();
    const invalid = contactError(contact);
    if (invalid) return setErrors({ contact: invalid });
    void run(async () => {
      await requestCode();
      go('code');
    }, { email: 'contact', mobile: 'contact' });
  };

  const submitCode = (event: FormEvent) => {
    event.preventDefault();
    const invalid = codeError(code);
    if (invalid) return setErrors({ code: invalid });
    void run(async () => {
      const data = await post('/auth/otp/verify', { challenge_id: challenge!.id, code: code.trim() });
      setToken(data.verification_token);
      go('password');
    }, { code: 'code' });
  };

  const resend = () =>
    void run(async () => {
      await requestCode();
      setResent(true);
    }, {});

  const submitPassword = (event: FormEvent) => {
    event.preventDefault();
    const invalid: Errors = {};
    const weak = passwordError(password);
    if (weak) invalid.password = weak;
    if (password !== confirmation) invalid.password_confirmation = 'The passwords do not match.';
    if (Object.keys(invalid).length > 0) return setErrors(invalid);
    void run(
      async () => {
        await post('/auth/reset-password', { ...contactBody(contact), verification_token: token, password, password_confirmation: confirmation });
        setContact('');
        setCode('');
        setToken('');
        setPassword('');
        setConfirmation('');
        setMayHaveChanged(false);
        go('done');
        // The server ended every session of the account, perhaps this browser's too.
        await refresh();
      },
      { password: 'password', password_confirmation: 'password_confirmation' },
      (error) => {
        if (error instanceof ApiError && error.status < 500) return userMessage(error);
        setMayHaveChanged(true);
        return UNKNOWN_OUTCOME;
      },
    );
  };

  const signInLink = <Link href={withNext('/sign-in', window.location.search)}>Sign in</Link>;
  const submit = { contact: submitContact, code: submitCode, password: submitPassword, done: undefined }[step];

  return (
    <form key={step} ref={form} className="form-card" method="post" onSubmit={submit} noValidate>
      <h1>{TITLE}</h1>
      <h2 ref={heading} tabIndex={-1}>{HEADINGS[step]}</h2>
      {formError ? <Notice tone="error">{formError}</Notice> : null}
      {resent ? <Notice tone="success">A new code has been requested.</Notice> : null}

      {step === 'contact' ? (
        <>
          <TextField label="Email or mobile number" hint="The one you use to sign in." autoComplete="username" autoCapitalize="none" spellCheck={false} value={contact} onChange={(e) => setContact(e.target.value)} error={errors.contact} />
          <Button type="submit" loading={busy}>{busy ? 'Sending…' : 'Send code'}</Button>
          {mayHaveChanged && formError ? <p>{signInLink}</p> : null}
          <p>Remembered it? {signInLink}</p>
        </>
      ) : null}

      {step === 'code' ? (
        <>
          <p>If an account uses {challenge?.destination}, we have sent it a 6-digit code. It expires in a few minutes.</p>
          <TextField label="6-digit code" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} error={errors.code} />
          <Button type="submit" loading={busy}>{busy ? 'Checking…' : 'Verify'}</Button>
          <Button type="button" variant="secondary" disabled={busy || wait > 0} onClick={resend}>{wait > 0 ? `Send a new code (in ${wait} s)` : 'Send a new code'}</Button>
          <Button type="button" variant="secondary" onClick={() => go('contact')}>Change email or mobile number</Button>
        </>
      ) : null}

      {step === 'password' ? (
        <>
          <p>Changing your password signs you out on all devices.</p>
          {/* Hidden so password managers can link the new password to the account. */}
          <input type="text" hidden autoComplete="username" readOnly value={contact} />
          <TextField label="New password" type="password" autoComplete="new-password" hint="At least 10 characters, with letters and numbers." maxLength={128} value={password} onChange={(e) => setPassword(e.target.value)} error={errors.password} />
          <TextField label="Confirm new password" type="password" autoComplete="new-password" maxLength={128} value={confirmation} onChange={(e) => setConfirmation(e.target.value)} error={errors.password_confirmation} />
          <Button type="submit" loading={busy}>{busy ? 'Changing your password…' : 'Change password'}</Button>
          {formError ? <p>{signInLink}</p> : null}
        </>
      ) : null}

      {step === 'done' ? (
        <>
          <Notice tone="success">Your password was changed. You have been signed out on all devices.</Notice>
          <p>{signInLink} with your new password.</p>
        </>
      ) : null}
    </form>
  );
}
