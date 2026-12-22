'use client';

/** Find a listed HMO by name or alias, then choose it. Used by the card form and the search filter. */
import { useEffect, useRef, useState } from 'react';
import { SelectField, TextField } from '@/components/ui';
import { isAbort, latestOnly, suggestHmos, type HmoSuggestion } from '@/lib/search';
import { useDebouncedValue } from '@/lib/useDebouncedValue';

type Props = {
  apiUrl: string;
  value: string;
  onChange: (id: string, name: string) => void;
  emptyLabel: string;
  name?: string;
  error?: string;
};

export function HmoPicker({ apiUrl, value, onChange, emptyLabel, name, error }: Props) {
  const [text, setText] = useState('');
  const q = useDebouncedValue(text.trim());
  const [list, setList] = useState<HmoSuggestion[] | 'loading' | 'error'>('loading');
  const [retry, setRetry] = useState(0);
  const searches = useRef(latestOnly());
  // The chosen one stays selectable while the patient types another name.
  const [chosen, setChosen] = useState<HmoSuggestion | null>(null);

  useEffect(() => {
    searches.current
      .run((signal) => suggestHmos(apiUrl, q, signal))
      .then(setList)
      .catch((e) => { if (!isAbort(e)) setList('error'); });
  }, [apiUrl, q, retry]);

  const found = Array.isArray(list) ? list : [];
  const options = value && !found.some((h) => h.id === value) ? [chosen?.id === value ? chosen : { id: value, name: 'Chosen HMO', organization_type: '' }, ...found] : found;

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
        {options.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
      </SelectField>
      {list === 'error' ? (
        <p role="alert" className="small">We could not load the HMO list. <button type="button" className="button button--secondary" onClick={() => setRetry((n) => n + 1)}>Try again</button></p>
      ) : Array.isArray(list) && list.length === 0 ? (
        <p role="status" className="muted small">No listed HMO matches that name.</p>
      ) : null}
    </>
  );
}
