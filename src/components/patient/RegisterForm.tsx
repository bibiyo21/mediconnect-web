'use client';

import type { components } from '@mediconnect/api-types';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { RefusedAccount } from './RefusedAccount';
import { Button, Notice, PageState, TextField, useFocusFirstError } from '@/components/ui';
import { ApiError, newAttempt, post, serverFieldErrors, userMessage } from '@/lib/api';
import { afterSignIn, withNext } from '@/lib/next';
import { useSession } from '@/lib/session';
import { codeError, contactBody, contactError, detailsErrors, RESEND_SECONDS, type Details, type Errors } from '@/lib/validation';

type RegisterBody = components['schemas']['RegisterRequest'];

/** The legal versions shown here. Typed by the API contract: a new backend version fails the typecheck until updated here. */
export const LEGAL_VERSIONS: { privacyNotice: RegisterBody['accept_privacy_notice_version']; terms: RegisterBody['accept_terms_version'] } = {
  privacyNotice: 'draft-2026-11',
  terms: 'draft-2026-11',
};

const EMPTY_DETAILS: Details = { first_name: '', middle_name: '', last_name: '', date_of_birth: '', password: '', password_confirmation: '', accept: false };

const DETAIL_FIELDS = {
  first_name: 'first_name',
  middle_name: 'middle_name',
  last_name: 'last_name',
  date_of_birth: 'date_of_birth',
  password: 'password',
  password_confirmation: 'password_confirmation',
  accept_terms_version: 'accept',
  accept_privacy_notice_version: 'accept',
};

type Step = 'contact' | 'code' | 'details';

/**
 * Registration (docs/authentication.md §2): code request, code check, account details.
 * Everything typed here stays in memory only; a reload starts again.
 */
export function RegisterForm() {
  const router = useRouter();
  const { status, refresh, clearNotice, cancelCheck, announce } = useSession();
  const [step, setStep] = useState<Step>('contact');
  const [contact, setContact] = useState('');
  const [challenge, setChallenge] = useState<{ id: string; destination: string } | null>(null);
  const [code, setCode] = useState('');
  const [token, setToken] = useState('');
  const [details, setDetails] = useState<Details>(EMPTY_DETAILS);
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [resent, setResent] = useState(false);
  const [wait, setWait] = useState(0);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState(false);
  const form = useFocusFirstError(errors);
  const heading = useRef<HTMLHeadingElement>(null);
  const firstStep = useRef(true);

  useEffect(() => {
    if (status === 'signedIn') router.replace(afterSignIn(window.location.search));
  }, [status, router]);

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

  if (status === 'refused') return <RefusedAccount title="Create your account" />;
  if (status === 'unavailable') return <PageState title="Create your account" message="We could not reach MediConnect. Check your connection and try again." onRetry={() => void refresh()} />;
  if (status !== 'signedOut') return <PageState title="Create your account" message="Loading…" />;

  const go = (next: Step) => {
    setErrors({});
    setFormError(null);
    setResent(false);
    setStep(next);
  };

  const run = async (action: () => Promise<void>, fields: Record<string, string>) => {
    cancelCheck();
    setBusy(true);
    setErrors({});
    setFormError(null);
    setResent(false);
    try {
      await action();
    } catch (error) {
      // An expired verification cannot be retried: a new code is needed.
      if (error instanceof ApiError && 'verification_token' in error.errors) {
        setStep('contact');
        setFormError(userMessage(error));
        return;
      }
      const found = serverFieldErrors(error, fields);
      setErrors(found);
      if (Object.keys(found).length === 0) setFormError(userMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const requestCode = async () => {
    const sent = await post('/auth/otp', { purpose: 'REGISTER', ...contactBody(contact) });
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
      go('details');
    }, { code: 'code' });
  };

  const resend = () =>
    void run(async () => {
      await requestCode();
      setResent(true);
    }, {});

  const submitDetails = (event: FormEvent) => {
    event.preventDefault();
    const invalid = detailsErrors(details);
    if (Object.keys(invalid).length > 0) return setErrors(invalid);
    void run(async () => {
      const { first_name, middle_name, last_name, date_of_birth, password, password_confirmation } = details;
      await post('/auth/register', {
        ...contactBody(contact),
        first_name,
        middle_name: middle_name.trim() || null,
        last_name,
        date_of_birth,
        password,
        password_confirmation,
        verification_token: token,
        accept_privacy_notice_version: LEGAL_VERSIONS.privacyNotice,
        accept_terms_version: LEGAL_VERSIONS.terms,
      }, { signal: newAttempt() });
      announce();
      // Signed in: the effect above moves to the account page.
      const result = await refresh();
      if (result !== 'signedIn') setCreated(true);
      if (result === 'signedOut') setFormError('Your account was created, but this browser did not keep you signed in. Allow cookies, then sign in.');
      if (result === 'unavailable') setFormError('Your account was created, but we could not load it. Check your connection, then sign in.');
    }, DETAIL_FIELDS);
  };

  const field = (name: Exclude<keyof Details, 'accept'>) => ({
    value: details[name],
    onChange: (e: { target: { value: string } }) => setDetails((d) => ({ ...d, [name]: e.target.value })),
    error: errors[name],
  });

  const title = { contact: 'Step 1 of 3: Your contact', code: 'Step 2 of 3: Enter your code', details: 'Step 3 of 3: About you' }[step];

  return (
    <form key={step} ref={form} className="form-card" method="post" onSubmit={{ contact: submitContact, code: submitCode, details: submitDetails }[step]} noValidate>
      <h1>Create your account</h1>
      <h2 ref={heading} tabIndex={-1}>{title}</h2>
      {formError ? <Notice tone="error">{formError}</Notice> : null}
      {resent ? <Notice tone="success">A new code has been requested.</Notice> : null}

      {step === 'contact' ? (
        <>
          <TextField label="Email or mobile number" hint="We send a 6-digit code to confirm it is yours." autoComplete="username" autoCapitalize="none" spellCheck={false} value={contact} onChange={(e) => setContact(e.target.value)} error={errors.contact} />
          <Button type="submit" loading={busy}>{busy ? 'Sending…' : 'Send code'}</Button>
          <p>Already have an account? <Link href={withNext('/sign-in', window.location.search)}>Sign in</Link></p>
        </>
      ) : null}

      {step === 'code' ? (
        <>
          <p>If {challenge?.destination} can receive a code, we have sent one. It expires in a few minutes.</p>
          <TextField label="6-digit code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} error={errors.code} />
          <Button type="submit" loading={busy}>{busy ? 'Checking…' : 'Verify'}</Button>
          <Button type="button" variant="secondary" disabled={busy || wait > 0} onClick={resend}>{wait > 0 ? `Send a new code (in ${wait} s)` : 'Send a new code'}</Button>
          <Button type="button" variant="secondary" onClick={() => go('contact')}>Change email or mobile number</Button>
        </>
      ) : null}

      {step === 'details' ? (
        <>
          <p>Use your name as it appears on your ID.</p>
          <TextField label="First name" autoComplete="given-name" maxLength={100} {...field('first_name')} />
          <TextField label="Middle name (optional)" autoComplete="additional-name" maxLength={100} {...field('middle_name')} />
          <TextField label="Last name" autoComplete="family-name" maxLength={100} {...field('last_name')} />
          <TextField label="Date of birth" type="date" autoComplete="bday" hint="You must be 18 or older." min="1900-01-02" {...field('date_of_birth')} />
          <TextField label="Password" type="password" autoComplete="new-password" hint="At least 10 characters, with letters and numbers." maxLength={128} {...field('password')} />
          <TextField label="Confirm password" type="password" autoComplete="new-password" maxLength={128} {...field('password_confirmation')} />
          <p className="small">
            Read the <a href="/terms" target="_blank">Terms of use</a> (version {LEGAL_VERSIONS.terms}) and the <a href="/privacy" target="_blank">Privacy notice</a> (version {LEGAL_VERSIONS.privacyNotice}). Both open in a new tab. The final documents are pending legal review.
          </p>
          <div className="field">
            <label className="checkbox">
              <input type="checkbox" checked={details.accept} onChange={(e) => setDetails((d) => ({ ...d, accept: e.target.checked }))} aria-invalid={errors.accept ? true : undefined} aria-describedby={errors.accept ? 'accept-error' : undefined} />
              <span>I agree to the Terms of use and the Privacy notice</span>
            </label>
            {errors.accept ? <p id="accept-error" className="field-error">{errors.accept}</p> : null}
          </div>
          {created ? (
            <p><Link href={withNext('/sign-in', window.location.search)}>Sign in</Link></p>
          ) : (
            <Button type="submit" loading={busy}>{busy ? 'Creating your account…' : 'Create account'}</Button>
          )}
        </>
      ) : null}
    </form>
  );
}
