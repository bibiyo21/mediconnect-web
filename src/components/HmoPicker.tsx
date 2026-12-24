'use client';

/** Find a listed HMO by name or alias, then choose it. Used by the card form and the search filter. */
import { useEffect, useRef, useState } from 'react';
import { Button, SelectField, TextField } from '@/components/ui';
import { REGULATOR_WARNING } from '@/lib/hmo';
import { isAbort, latestOnly, suggestHmos, type HmoSuggestion } from '@/lib/search';
import { useDebouncedValue } from '@/lib/useDebouncedValue';

type Props = {
  apiUrl: string;
  value: string;
  onChange: (id: string, name: string) => void;
  emptyLabel: string;
  name?: string;
  error?: string;
  /** The name of `value`, when the caller already knows it. */
  valueName?: string;
  /** Called when the list shows the name of `value` (a page opened from a link knows only the id). */
  onName?: (name: string) => void;
};

export function HmoPicker({ apiUrl, value, onChange, emptyLabel, name, error, valueName, onName }: Props) {
  const [text, setText] = useState('');
  const q = useDebouncedValue(text.trim());
  const [list, setList] = useState<HmoSuggestion[] | 'loading' | 'error'>('loading');
  const [retry, setRetry] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const searches = useRef(latestOnly());
  // The chosen one stays selectable while the patient types another name.
  const [chosen, setChosen] = useState<HmoSuggestion | null>(null);

  useEffect(() => {
    searches.current
      .run((signal) => suggestHmos(apiUrl, q, signal))
      .then((next) => {
        setList(next);
        setRetrying(false);
      })
      .catch((e) => {
        if (isAbort(e)) return;
        setList('error');
        setRetrying(false);
      });
  }, [apiUrl, q, retry]);

  const found = Array.isArray(list) ? list : [];
  const listed = found.find((h) => h.id === value);
  // Keep the name once seen: a later search may not include it.
  if (listed && chosen?.id !== listed.id) setChosen(listed);
  const options = value && !listed ? [chosen?.id === value ? chosen : { id: value, name: valueName || 'Chosen HMO', organization_type: '', regulator_not_listed: false }, ...found] : found;

  const listedName = listed?.name;
  useEffect(() => {
    if (listedName) onName?.(listedName);
  }, [listedName, onName]);

  return (
    <>
      <TextField label="Find an HMO" type="search" value={text} maxLength={100} autoComplete="off" onChange={(e) => setText(e.target.value)} />
      <SelectField
        label="HMO"
        name={name}
        value={value}
        error={error}
        onChange={(e) => {
          const next = options.find((h) => h.id === e.target.value) ?? null;
          setChosen(next);
          onChange(e.target.value, next?.name ?? '');
        }}
      >
        <option value="">{list === 'loading' ? 'Loading HMOs…' : emptyLabel}</option>
        {options.map((h) => <option key={h.id} value={h.id}>{h.name}{h.regulator_not_listed ? ' (not on the regulator’s list)' : ''}</option>)}
      </SelectField>
      {options.find((h) => h.id === value)?.regulator_not_listed ? <p className="notice notice--warning" role="status">{REGULATOR_WARNING}</p> : null}
      {list === 'error' ? (
        <p role="alert" className="small">We could not load the HMO list. <Button type="button" variant="secondary" loading={retrying} onClick={() => { setRetrying(true); setRetry((n) => n + 1); }}>{retrying ? 'Trying again…' : 'Try again'}</Button></p>
      ) : Array.isArray(list) && list.length === 0 ? (
        <p role="status" className="muted small">No listed HMO matches that name.</p>
      ) : null}
    </>
  );
}
