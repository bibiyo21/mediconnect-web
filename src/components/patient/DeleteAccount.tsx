'use client';

/**
 * Ask to delete the account (POST /auth/account/deletion-request, D-38). The server asks for the password
 * again, signs out every device and waits 30 days; signing in before then cancels the request.
 */
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { Button, Notice, TextField, useFocusFirstError } from '@/components/ui';
import { ApiError, post, serverFieldErrors, SignInChanged, signInNumber, userMessage } from '@/lib/api';
import { outcomeUnknown } from '@/lib/appointments';
import { DELETION_NOT_CONFIRMED as NOT_CONFIRMED, deletion, deletionScheduled as scheduled, forgetDeletion, openDeletion, refuseDeletion } from '@/lib/deletion';
import { REQUEST_TIMEOUT_MS, useSession } from '@/lib/session';
import type { Errors } from '@/lib/validation';

const CONFIRM = 'I understand my account will be deleted after 30 days unless I sign in again.';

export function DeleteAccount() {
  const { refresh, endSession } = useSession();
  const [understood, setUnderstood] = useState(false);
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const form = useFocusFirstError(errors);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const found: Errors = {};
    if (!understood) found.understood = 'Confirm that you understand what happens to your account.';
    if (!password) found.current_password = 'Enter your password.';
    setErrors(found);
    setFormError(null);
    if (Object.keys(found).length) return;
    setBusy(true);
    const number = signInNumber();
    // Kept while a request has had no answer: only the server's answer about it says whether it arrived.
    const first = !deletion.receipt;
    const receipt = deletion.receipt ?? crypto.randomUUID();
    let sent = false;
    const done = (on: string) => {
      forgetDeletion();
      endSession(scheduled(on));
    };
    try {
      const { deletion_scheduled_for: on } = await post('/auth/account/deletion-request', { current_password: password, receipt }, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), onSend: () => { sent = true; openDeletion(receipt); } });
      done(on);
    } catch (error) {
      // Somebody else may be signed in by now: this answer is not theirs to read.
      if (error instanceof SignInChanged || number !== signInNumber()) return;
      setBusy(false);
      const server = serverFieldErrors(error, { current_password: 'current_password' });
      setErrors(server);
      const unknown = sent && outcomeUnknown(error);
      // A repeat refused with 401 or 429 says nothing about the request before it; a wrong password (422) does.
      if (!unknown && sent && (first || (error instanceof ApiError && error.status === 422))) refuseDeletion();
      if (error instanceof ApiError && error.status === 401) void refresh();
      if (unknown) {
        // Asked before the session check, which would find the person signed out and take this page away.
        const status = await post('/auth/account/deletion-status', { receipt }, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }).catch(() => null);
        if (number !== signInNumber()) return;
        if (status?.received && status.deletion_scheduled_for) return done(status.deletion_scheduled_for);
        setFormError(`${userMessage(error)} ${NOT_CONFIRMED}`);
        // Signed out after a lost answer: this page goes away, so the sign-in page has to say why.
        if ((await refresh()) === 'signedOut') endSession(NOT_CONFIRMED);
      } else if (!server.current_password) {
        setFormError(userMessage(error));
      }
    }
  };

  return (
    <div className="wrap">
      <h1>Delete your account</h1>
      <ul>
        <li>Visits you have booked are not cancelled by this. <Link href="/account/appointments">Cancel upcoming visits</Link> first.</li>
        <li>You are signed out on every device right away.</li>
        <li>Your account is deleted after 30 days. Signing in before then cancels the deletion.</li>
        <li>After that, your name, contact details, address and the family members only you manage are removed for good.</li>
        <li>Records the law requires us to keep, such as consent records, are kept without your contact details.</li>
      </ul>
      <form ref={form} noValidate className="booking" onSubmit={(e) => void submit(e)}>
        <div className="field">
          <label className="checkbox">
            <input type="checkbox" checked={understood} aria-invalid={errors.understood ? true : undefined} aria-describedby={errors.understood ? 'understood-error' : undefined} onChange={(e) => setUnderstood(e.target.checked)} />
            <span>{CONFIRM}</span>
          </label>
          {errors.understood ? <p id="understood-error" className="field-error">{errors.understood}</p> : null}
        </div>
        <TextField label="Password" type="password" autoComplete="current-password" hint="Enter your password to confirm it is you." value={password} error={errors.current_password} onChange={(e) => setPassword(e.target.value)} />
        {formError ? <Notice tone="error">{formError}</Notice> : null}
        <div className="actions">
          <Button type="submit" loading={busy}>{busy ? 'Sending…' : 'Delete my account'}</Button>
          <Link href="/account">Keep my account</Link>
        </div>
      </form>
    </div>
  );
}
