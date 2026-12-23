'use client';

/** Edit the patient's own details (GET and PATCH /patients/me). The server validates and stays authoritative. */
import Link from 'next/link';
import { useCallback, useState, type FormEvent } from 'react';
import { Button, Notice, SelectField, TextField, useFocusFirstError } from '@/components/ui';
import { get, patch, serverFieldErrors } from '@/lib/api';
import { useSession } from '@/lib/session';
import { birthDateError, manilaToday, mobileError, type Errors } from '@/lib/validation';
import type { components } from '@mediconnect/api-types';
import { useAccountData } from './useAccountData';

type Profile = components['schemas']['MyPatientProfileResource'];
type Body = components['schemas']['UpdateMyPatientProfileRequest'];

const ADDRESS = ['line1', 'line2', 'barangay', 'city', 'province', 'postal_code'] as const;
type Values = Record<'first_name' | 'middle_name' | 'last_name' | 'date_of_birth' | 'sex' | 'preferred_language' | 'emergency_name' | 'emergency_phone' | (typeof ADDRESS)[number], string>;

const FIELDS: Record<string, keyof Values> = {
  first_name: 'first_name', middle_name: 'middle_name', last_name: 'last_name', date_of_birth: 'date_of_birth', sex: 'sex', preferred_language: 'preferred_language',
  'emergency_contact.name': 'emergency_name', 'emergency_contact.phone': 'emergency_phone',
  ...Object.fromEntries(ADDRESS.map((key) => [`address.${key}`, key])),
};

const toValues = (p: Profile): Values => ({
  first_name: p.first_name, middle_name: p.middle_name ?? '', last_name: p.last_name, date_of_birth: p.date_of_birth ?? '',
  sex: p.sex && p.sex !== 'UNKNOWN' ? p.sex : '', preferred_language: p.preferred_language,
  emergency_name: p.emergency_contact?.name ?? '', emergency_phone: p.emergency_contact?.phone ?? '',
  line1: p.address?.line1 ?? '', line2: p.address?.line2 ?? '', barangay: p.address?.barangay ?? '', city: p.address?.city ?? '', province: p.address?.province ?? '', postal_code: p.address?.postal_code ?? '',
});

const hasAddress = (v: Values) => ADDRESS.some((key) => v[key].trim());
const hasContact = (v: Values) => Boolean(v.emergency_name.trim() || v.emergency_phone.trim());

function check(v: Values, before: Values): Errors {
  const errors: Record<string, string | undefined> = {
    first_name: v.first_name.trim() ? undefined : 'Enter your first name.',
    last_name: v.last_name.trim() ? undefined : 'Enter your last name.',
    date_of_birth: v.date_of_birth ? birthDateError(v.date_of_birth) : before.date_of_birth ? 'Enter your date of birth.' : undefined,
    emergency_name: hasContact(v) && !v.emergency_name.trim() ? 'Enter their name, or clear the mobile number.' : undefined,
    emergency_phone: hasContact(v) ? mobileError(v.emergency_phone) : undefined,
    line1: hasAddress(v) && !v.line1.trim() ? 'Enter the house number and street, or clear the whole address.' : undefined,
    city: hasAddress(v) && !v.city.trim() ? 'Enter the city or municipality, or clear the whole address.' : undefined,
    postal_code: v.postal_code.trim() && !/^\d{4}$/.test(v.postal_code.trim()) ? 'Enter a 4-digit postal code.' : undefined,
  };
  return Object.fromEntries(Object.entries(errors).filter((e): e is [string, string] => Boolean(e[1])));
}

/** Only what this form changed, so a change made meanwhile elsewhere (the phone) is not overwritten. */
function changes(v: Values, before: Values): Body {
  const was: Record<string, unknown> = toBody(before, before);
  return Object.fromEntries(Object.entries(toBody(v, before)).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(was[key]))) as Body;
}

function toBody(v: Values, before: Values): Body {
  const optional = (value: string) => value.trim() || null;
  return {
    first_name: v.first_name.trim(),
    middle_name: optional(v.middle_name),
    last_name: v.last_name.trim(),
    preferred_language: v.preferred_language as Body['preferred_language'],
    // Sent only when changed: an untouched value the form cannot show is left as it is.
    ...(v.date_of_birth && v.date_of_birth !== before.date_of_birth ? { date_of_birth: v.date_of_birth } : {}),
    ...(v.sex !== before.sex ? { sex: (v.sex || null) as Body['sex'] } : {}),
    emergency_contact: hasContact(v) ? { name: v.emergency_name.trim(), phone: v.emergency_phone.trim() } : null,
    address: hasAddress(v) ? { line1: v.line1.trim(), line2: optional(v.line2), barangay: optional(v.barangay), city: v.city.trim(), province: optional(v.province), postal_code: optional(v.postal_code) } : null,
  };
}

export function ProfileForm() {
  const read = useCallback((signal: AbortSignal) => get('/patients/me', { signal }), []);
  const { loaded, retry, fail } = useAccountData(read);
  if (loaded.state !== 'ready') {
    return (
      <>
        <h1>Edit your details</h1>
        {loaded.state === 'loading' ? <p role="status" className="muted">Loading your details…</p> : (
          <>
            <Notice tone="error">{loaded.message}</Notice>
            <Button variant="secondary" onClick={retry}>Try again</Button>
          </>
        )}
      </>
    );
  }
  return <Fields profile={loaded.data as Profile} fail={fail} />;
}

function Fields({ profile, fail }: { profile: Profile; fail: (error: unknown) => string }) {
  const { refresh } = useSession();
  const [before, setBefore] = useState(() => toValues(profile));
  const [values, setValues] = useState(before);
  const [errors, setErrors] = useState<Errors>({});
  const [message, setMessage] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const form = useFocusFirstError(errors);

  const field = (name: keyof Values) => ({
    value: values[name],
    error: errors[name],
    onChange: (e: { target: { value: string } }) => { setValues((v) => ({ ...v, [name]: e.target.value })); setMessage(null); },
  });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const found = check(values, before);
    setErrors(found);
    setMessage(null);
    if (Object.keys(found).length) return;
    setBusy(true);
    try {
      const saved = toValues((await patch('/patients/me', changes(values, before))) as Profile);
      setBefore(saved);
      setValues(saved);
      setMessage({ tone: 'success', text: 'Your details were saved.' });
      // The name shown on the account comes from the session.
      void refresh();
    } catch (error) {
      const server = serverFieldErrors(error, FIELDS);
      setErrors(server);
      setMessage({ tone: 'error', text: fail(error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="wrap">
      <h1>Edit your details</h1>
      <p className="muted">Use your name as it appears on your ID. Doctors and HMOs will see it.</p>
      <form ref={form} noValidate className="booking" onSubmit={(e) => void submit(e)}>
        <h2>Personal details</h2>
        <TextField label="First name" autoComplete="given-name" {...field('first_name')} />
        <TextField label="Middle name (optional)" autoComplete="additional-name" {...field('middle_name')} />
        <TextField label="Last name" autoComplete="family-name" {...field('last_name')} />
        <TextField label="Date of birth" type="date" autoComplete="bday" min="1900-01-02" max={manilaToday()} {...field('date_of_birth')} />
        <SelectField label="Sex (optional)" {...field('sex')}>
          <option value="">Prefer not to say</option>
          <option value="FEMALE">Female</option>
          <option value="MALE">Male</option>
          <option value="OTHER">Other</option>
        </SelectField>
        <SelectField label="Preferred language" {...field('preferred_language')}>
          <option value="en">English</option>
          <option value="fil">Filipino</option>
        </SelectField>
        <h2>Emergency contact (optional)</h2>
        <TextField label="Contact name" {...field('emergency_name')} />
        <TextField label="Contact mobile number" type="tel" hint="For example 0917 123 4567" {...field('emergency_phone')} />
        <h2>Address (optional)</h2>
        <TextField label="House number and street" autoComplete="address-line1" {...field('line1')} />
        <TextField label="Building, unit or subdivision (optional)" autoComplete="address-line2" {...field('line2')} />
        <TextField label="Barangay (optional)" {...field('barangay')} />
        <TextField label="City or municipality" autoComplete="address-level2" {...field('city')} />
        <TextField label="Province (optional)" autoComplete="address-level1" {...field('province')} />
        <TextField label="Postal code (optional)" inputMode="numeric" maxLength={4} autoComplete="postal-code" {...field('postal_code')} />
        {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
        <div className="actions">
          <Button type="submit" loading={busy}>{busy ? 'Saving…' : 'Save changes'}</Button>
          <Link href="/account">Back to my account</Link>
        </div>
      </form>
    </div>
  );
}
