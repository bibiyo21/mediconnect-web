'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { Button, Notice, PageState } from '@/components/ui';
import { ApiError, userMessage } from '@/lib/api';
import { signInHref } from '@/lib/next';
import { SIGNED_OUT, useSession } from '@/lib/session';

const SECTIONS = [
  { href: '/account', label: 'Profile' },
  { href: '/account/appointments', label: 'My appointments' },
  { href: '/account/hmo-cards', label: 'HMO cards' },
];

/** Signed-in shell. The redirect is a convenience: the API authorizes every request itself. */
export function AccountShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { status, account, notice, refresh, signOut } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // A deep link comes back after sign-in; signing out on purpose does not.
    // Only from an account page: this shell can see the new path before it unmounts, and must not redirect twice.
    if (status === 'signedOut' && pathname.startsWith('/account')) router.replace(notice !== SIGNED_OUT && pathname !== '/account' ? signInHref(pathname) : '/sign-in');
  }, [status, notice, pathname, router]);

  if (status === 'unavailable') return <PageState title="My account" message="We could not load your account. Check your connection and try again." onRetry={() => void refresh()} />;
  if (status !== 'signedIn') return <PageState title="My account" message="Loading your account…" />;

  const leave = async () => {
    setBusy(true);
    setError(null);
    try {
      await signOut();
    } catch (e) {
      // Without an answer (network, time limit) the logout may or may not have reached the server.
      setError(`${e instanceof ApiError ? 'You are still signed in.' : 'We could not confirm that you are signed out.'} ${userMessage(e)}`);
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
      {/* Remounts if another account takes over the session, so one person's data never stays on screen. */}
      <Fragment key={account?.id}>{children}</Fragment>
    </>
  );
}
