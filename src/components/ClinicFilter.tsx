'use client';

import { useRouter } from 'next/navigation';
import { useTransition, type FormEvent } from 'react';
import { Button } from '@/components/ui';

/** The city filter. A plain GET form without JavaScript; with it, the button stays busy until the clinics arrive. */
export function ClinicFilter({ city }: { city: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const value = String(new FormData(e.currentTarget).get('city') ?? '').trim();
    startTransition(() => router.push(value ? `/clinics?${new URLSearchParams({ city: value })}` : '/clinics'));
  }

  return (
    <form className="directory-filters" method="get" action="/clinics" role="search" aria-label="Filter clinics" onSubmit={onSubmit}>
      <label>
        City
        <input name="city" defaultValue={city} placeholder="For example Makati" />
      </label>
      <Button type="submit" loading={pending}>{pending ? 'Loading clinics…' : 'Show clinics'}</Button>
    </form>
  );
}
