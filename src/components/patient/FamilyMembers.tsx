'use client';

/** The signed-in guardian's family members (/patients/me/dependents): list, add, edit, remove. */
import { useCallback, useRef, useState, type FormEvent } from 'react';
import { Button, Notice, SelectField, TextField, useFocusFirstError } from '@/components/ui';
import { del, get, patch, post, serverFieldErrors } from '@/lib/api';
import { inDoubt, keepsKey, useIdempotencyKey, type Dependent } from '@/lib/appointments';
import { manilaToday, type Errors } from '@/lib/validation';
import type { components } from '@mediconnect/api-types';
import { useAccountData } from './useAccountData';

type AddBody = components['schemas']['StoreDependentRequest'];
/** The confirmation shown here. Typed by the contract: a new backend version fails the typecheck until updated. */
const ATTESTATION_VERSION: AddBody['guardian_attestation_version'] = 'draft-2026-11';
const ATTESTATION = 'I am this person’s parent, legal guardian, or otherwise authorised to manage their health information and to share it with their doctors.';

const RELATIONSHIPS: Record<Dependent['relationship'], string> = { CHILD: 'Child', PARENT: 'Parent', SPOUSE: 'Spouse or partner', SIBLING: 'Sibling', GRANDPARENT: 'Grandparent', GRANDCHILD: 'Grandchild', LEGAL_WARD: 'Legal ward', OTHER: 'Other' };

const UNKNOWN = 'We do not know whether they were added. Press "Try again"; it will not add them twice. Check the list below before adding them again.';

const FIELDS = { first_name: 'first_name', middle_name: 'middle_name', last_name: 'last_name', date_of_birth: 'date_of_birth', sex: 'sex', relationship: 'relationship', guardian_attestation: 'guardian_attestation', guardian_attestation_version: 'guardian_attestation' };

const fullName = (d: Dependent) => [d.first_name, d.last_name].join(' ');

export function FamilyMembers() {
  const read = useCallback((signal: AbortSignal) => get('/patients/me/dependents', { signal }), []);
  const { loaded, reload, retry, fail } = useAccountData(read);
  const [editing, setEditing] = useState<'new' | Dependent | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // While a save is on its way, another member cannot be opened: its form would be closed by the answer.
  const [saving, setSaving] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  const done = async (text: string) => {
    await reload();
    setEditing(null);
    setRemoving(null);
    setMessage({ tone: 'success', text });
    heading.current?.focus();
  };

  const remove = async (d: Dependent) => {
    setBusy(true);
    setMessage(null);
    try {
      await del('/patients/me/dependents/{dependentId}', { params: { dependentId: d.id } });
      await done(`${fullName(d)} was removed from your account. Their records are kept.`);
    } catch (error) {
      setMessage({ tone: 'error', text: fail(error) });
      heading.current?.focus();
      await reload();
    } finally {
      setBusy(false);
    }
  };

  const family = loaded.state === 'ready' ? (loaded.data as Dependent[]) : [];

  return (
    <div className="wrap">
      <h1 ref={heading} tabIndex={-1}>Family members</h1>
      <p className="muted">People whose care you manage, such as your children. Their details are private: only you and the doctors you book with see them.</p>
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      {loaded.state === 'loading' ? <p role="status" className="muted">Loading family members…</p> : null}
      {loaded.state === 'error' ? (
        <>
          <Notice tone="error">{loaded.message}</Notice>
          <Button variant="secondary" onClick={retry}>Try again</Button>
        </>
      ) : null}
      {loaded.state === 'ready' ? (
        <>
          {loaded.stale ? (
            <>
              <Notice tone="error">{loaded.stale} The list below may be out of date.</Notice>
              <Button variant="secondary" onClick={() => void reload()}>Load the list again</Button>
            </>
          ) : null}
          {editing ? (
            <MemberForm
              key={editing === 'new' ? 'new' : editing.id}
              member={editing === 'new' ? null : editing}
              fail={fail}
              onUnknown={reload}
              onBusy={setSaving}
              onDone={done}
              onClose={() => { setEditing(null); heading.current?.focus(); }}
            />
          ) : (
            <p><Button onClick={() => { setEditing('new'); setMessage(null); }}>Add a family member</Button></p>
          )}
          {family.length === 0 ? <p className="empty">You have not added any family members yet.</p> : null}
          <ul className="directory-list">
            {family.map((d) => (
              <li key={d.id} className="directory-card">
                <h2>{fullName(d)}</h2>
                <p className="muted">{RELATIONSHIPS[d.relationship]}{d.date_of_birth ? ` · born ${d.date_of_birth}` : ''}</p>
                {removing === d.id ? (
                  <div role="group" aria-labelledby={`remove-${d.id}`}>
                    <p id={`remove-${d.id}`}>Remove {fullName(d)}? You will no longer manage their care in MediConnect. Their records are kept and are not deleted.</p>
                    <div className="actions">
                      <Button loading={busy} onClick={() => void remove(d)} autoFocus>{busy ? 'Removing…' : 'Yes, remove'}</Button>
                      <Button variant="secondary" disabled={busy} onClick={() => { setRemoving(null); heading.current?.focus(); }}>Keep</Button>
                    </div>
                  </div>
                ) : (
                  <div className="actions">
                    <Button variant="secondary" disabled={saving} onClick={() => { setEditing(d); setMessage(null); }}>Edit<span className="sr-only"> {fullName(d)}</span></Button>
                    <Button variant="secondary" disabled={saving} onClick={() => { setRemoving(d.id); setMessage(null); }}>Remove<span className="sr-only"> {fullName(d)}</span></Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}

function MemberForm({ member, fail, onUnknown, onBusy, onDone, onClose }: {
  member: Dependent | null;
  fail: (error: unknown) => string;
  onUnknown: () => Promise<void>;
  onBusy: (busy: boolean) => void;
  onDone: (text: string) => Promise<void>;
  onClose: () => void;
}) {
  const [values, setValues] = useState({
    first_name: member?.first_name ?? '', middle_name: member?.middle_name ?? '', last_name: member?.last_name ?? '', date_of_birth: member?.date_of_birth ?? '',
    sex: member?.sex && member.sex !== 'UNKNOWN' ? member.sex : '', relationship: member?.relationship ?? '',
  });
  const [attested, setAttested] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Sent without a final answer: these values, and no others, may be sent again with the same key.
  const [unknown, setUnknown] = useState<AddBody | null>(null);
  const key = useIdempotencyKey();
  const form = useFocusFirstError(errors);

  const field = (name: keyof typeof values) => ({
    value: values[name],
    error: errors[name],
    disabled: unknown !== null,
    onChange: (e: { target: { value: string } }) => setValues((v) => ({ ...v, [name]: e.target.value })),
  });

  const person = () => ({
    first_name: values.first_name.trim(),
    middle_name: values.middle_name.trim() || null,
    last_name: values.last_name.trim(),
    date_of_birth: values.date_of_birth,
    relationship: values.relationship as Dependent['relationship'],
  });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const found: Errors = {};
    if (!unknown) {
      if (!values.first_name.trim()) found.first_name = 'Enter their first name.';
      if (!values.last_name.trim()) found.last_name = 'Enter their last name.';
      if (!values.date_of_birth) found.date_of_birth = 'Enter the date of birth.';
      else if (values.date_of_birth <= '1900-01-01') found.date_of_birth = 'Enter a real date.';
      else if (values.date_of_birth > manilaToday()) found.date_of_birth = 'The date of birth cannot be in the future.';
      if (!values.relationship) found.relationship = 'Choose how they are related to you.';
      if (!member && !attested) found.guardian_attestation = 'Confirm that you are authorised to manage this person’s health information.';
    }
    setErrors(found);
    setFormError(null);
    if (Object.keys(found).length) return;
    setBusy(true);
    onBusy(true);
    const sex = (values.sex || null) as AddBody['sex'];
    const body: AddBody = unknown ?? { ...person(), sex, guardian_attestation: true, guardian_attestation_version: ATTESTATION_VERSION };
    try {
      if (member) {
        const unchanged = values.sex === (member.sex && member.sex !== 'UNKNOWN' ? member.sex : '');
        await patch('/patients/me/dependents/{dependentId}', { ...person(), ...(unchanged ? {} : { sex }) }, { params: { dependentId: member.id } });
        await onDone('Their details were saved.');
      } else {
        await post('/patients/me/dependents', body, { idempotencyKey: key.keyFor(JSON.stringify(body)) });
        key.settle();
        await onDone(`${body.first_name} ${body.last_name} was added.`);
      }
    } catch (error) {
      key.settle(error);
      const text = fail(error);
      if (!member && (inDoubt(error) || unknown !== null) && keepsKey(error)) {
        setUnknown(body);
        setFormError(`${text} ${UNKNOWN}`);
        await onUnknown();
      } else {
        setUnknown(null);
        setErrors(serverFieldErrors(error, FIELDS));
        setFormError(text);
      }
    } finally {
      setBusy(false);
      onBusy(false);
    }
  };

  return (
    <form ref={form} noValidate className="booking" onSubmit={(e) => void submit(e)} aria-labelledby="member-form">
      <h2 id="member-form">{member ? `Edit ${fullName(member)}` : 'Add a family member'}</h2>
      <TextField label="First name" autoFocus {...field('first_name')} />
      <TextField label="Middle name (optional)" {...field('middle_name')} />
      <TextField label="Last name" {...field('last_name')} />
      <TextField label="Date of birth" type="date" min="1900-01-02" max={manilaToday()} {...field('date_of_birth')} />
      <SelectField label="Relationship to you" {...field('relationship')}>
        <option value="">Choose one</option>
        {Object.entries(RELATIONSHIPS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </SelectField>
      <SelectField label="Sex (optional)" {...field('sex')}>
        <option value="">Prefer not to say</option>
        <option value="FEMALE">Female</option>
        <option value="MALE">Male</option>
        <option value="OTHER">Other</option>
      </SelectField>
      {member ? null : (
        <div className="field">
          <label className="checkbox">
            <input type="checkbox" checked={attested} disabled={unknown !== null} aria-invalid={errors.guardian_attestation ? true : undefined} aria-describedby={errors.guardian_attestation ? 'attestation-error' : undefined} onChange={(e) => setAttested(e.target.checked)} />
            <span>{ATTESTATION}</span>
          </label>
          {errors.guardian_attestation ? <p id="attestation-error" className="field-error">{errors.guardian_attestation}</p> : null}
        </div>
      )}
      {formError ? <Notice tone="error">{formError}</Notice> : null}
      <div className="actions">
        <Button type="submit" loading={busy}>{busy ? 'Saving…' : unknown ? 'Try again' : member ? 'Save changes' : 'Add family member'}</Button>
        <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
      </div>
    </form>
  );
}
