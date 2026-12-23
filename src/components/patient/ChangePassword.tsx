'use client';

/**
 * Change the password while signed in (POST /auth/change-password). The server asks for the current password
 * again, keeps this device signed in and signs out the others. After a lost answer the current password may
 * already be the new one, so the form is emptied and nothing is sent again by itself.
 */
import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button, Notice, TextField, useFocusFirstError } from '@/components/ui';
import { ApiError, post, serverFieldErrors, SignInChanged, userMessage } from '@/lib/api';
import { outcomeUnknown } from '@/lib/appointments';
import { REQUEST_TIMEOUT_MS, useSession } from '@/lib/session';
import { passwordError, type Errors } from '@/lib/validation';

export const PASSWORD_UNKNOWN = 'We could not confirm whether your password was changed. It may have been. If you try again and your current password is refused, use the new one instead.';

export function ChangePassword() {
  const { refresh } = useSession();
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const form = useFocusFirstError(errors);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (done) heading.current?.focus();
  }, [done]);

  const clear = () => {
    setCurrent('');
    setPassword('');
    setConfirmation('');
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const found: Errors = {};
    if (!current) found.current_password = 'Enter your current password.';
    const weak = passwordError(password);
    if (weak) found.password = weak;
    if (password !== confirmation) found.password_confirmation = 'The passwords do not match.';
    setErrors(found);
    setFormError(null);
    if (Object.keys(found).length) return;
    setBusy(true);
    // Before this turns true nothing reached the server (the CSRF cookie is asked for first).
    let sent = false;
    try {
      await post('/auth/change-password', { current_password: current, password, password_confirmation: confirmation }, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), onSend: () => { sent = true; } });
      clear();
      setDone(true);
    } catch (error) {
      if (error instanceof SignInChanged) return;
      if (error instanceof ApiError && error.status === 401) void refresh();
      if (!sent && outcomeUnknown(error)) {
        setFormError('We could not reach MediConnect, so nothing was sent. Check your connection and try again.');
        return;
      }
      if (outcomeUnknown(error)) {
        clear();
        setFormError(PASSWORD_UNKNOWN);
        return;
      }
      const server = serverFieldErrors(error, { current_password: 'current_password', password: 'password', password_confirmation: 'password_confirmation' });
      setErrors(server);
      if (!Object.keys(server).length) setFormError(userMessage(error));
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <div className="wrap">
        <h1 ref={heading} tabIndex={-1}>Your password was changed</h1>
        <p>You are still signed in here. Your other devices were signed out.</p>
        <p><Link href="/account">Back to my account</Link></p>
      </div>
    );
  }

  return (
    <div className="wrap">
      <h1>Change your password</h1>
      <p className="muted">You stay signed in here. Your other devices are signed out.</p>
      <form ref={form} noValidate className="booking" method="post" onSubmit={(e) => void submit(e)}>
        {formError ? <Notice tone="error">{formError}</Notice> : null}
        <TextField label="Current password" type="password" autoComplete="current-password" maxLength={128} value={current} error={errors.current_password} onChange={(e) => setCurrent(e.target.value)} />
        <TextField label="New password" type="password" autoComplete="new-password" hint="At least 10 characters, with letters and numbers." maxLength={128} value={password} error={errors.password} onChange={(e) => setPassword(e.target.value)} />
        <TextField label="Confirm new password" type="password" autoComplete="new-password" maxLength={128} value={confirmation} error={errors.password_confirmation} onChange={(e) => setConfirmation(e.target.value)} />
        <div className="actions">
          <Button type="submit" loading={busy}>{busy ? 'Changing your password…' : 'Change password'}</Button>
          <Link href="/account">Back to my account</Link>
        </div>
      </form>
    </div>
  );
}
