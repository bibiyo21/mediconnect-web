'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { Button, Notice, PageState } from '@/components/ui';
import { userMessage } from '@/lib/api';
import { useSession } from '@/lib/session';

const SECTIONS = [
  { href: '/account', label: 'Profile' },
  { href: '/account/appointments', label: 'My appointments' },
];

/** Signed-in shell. The redirect is a convenience: the API authorizes every request itself. */
export function AccountShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { status, refresh, signOut } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (status === 'signedOut') router.replace('/sign-in');
  }, [status, router]);

  if (status === 'unavailable') return <PageState title="My account" message="We could not load your account. Check your connection and try again." onRetry={() => void refresh()} />;
  if (status !== 'signedIn') return <PageState title="My account" message="Loading your account…" />;

  const leave = async () => {
    setBusy(true);
    setError(null);
    try {
      await signOut();
    } catch (e) {
      setError(`You are still signed in. ${userMessage(e)}`);
      setBusy(false);
    }
  };

  return (
    <>
      <div className="account-bar">
        <nav aria-label="My account">
          <ul className="nav-links">
            {SECTIONS.map((s) => (
              <li key={s.href}>
                <Link href={s.href} aria-current={pathname === s.href ? 'page' : undefined}>{s.label}</Link>
              </li>
            ))}
          </ul>
        </nav>
        <Button variant="secondary" loading={busy} onClick={() => void leave()}>{busy ? 'Signing out…' : 'Sign out'}</Button>
      </div>
      {error ? <Notice tone="error">{error}</Notice> : null}
      {children}
    </>
  );
}
