'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { RefusedAccount } from './RefusedAccount';
import { Button, Notice, PageState } from '@/components/ui';
import { ApiError, userMessage } from '@/lib/api';
import { UnreadContext, useUnreadCount } from './unread';
import { signInHref } from '@/lib/next';
import { SESSION_ENDED, TWO_STEP_NEEDED, useSession } from '@/lib/session';

const SECTIONS = [
  { href: '/account', label: 'Profile' },
  { href: '/account/appointments', label: 'My appointments' },
  { href: '/account/family', label: 'Family members' },
  { href: '/account/hmo-cards', label: 'HMO cards' },
  { href: '/account/clinic-invitations', label: 'Clinic invitations' },
  { href: '/account/notifications', label: 'Notifications' },
  { href: '/account/phone-alerts', label: 'Phone alerts' },
  { href: '/account/devices', label: 'Devices' },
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
    if (status === 'signedOut' && pathname.startsWith('/account')) router.replace((notice === null || notice === SESSION_ENDED || notice === TWO_STEP_NEEDED) && pathname !== '/account' ? signInHref(window.location.search === '?kind=mobile' ? `${pathname}?kind=mobile` : pathname) : '/sign-in');
  }, [status, notice, pathname, router]);

  if (status === 'refused') return <RefusedAccount title="My account" />;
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

  // Keyed by account: if another account takes over the session, nothing loaded for the previous person stays on screen.
  return (
    <SignedIn key={account?.id} pathname={pathname} busy={busy} error={error} leave={() => void leave()}>{children}</SignedIn>
  );
}

function SignedIn({ children, pathname, busy, error, leave }: { children: ReactNode; pathname: string; busy: boolean; error: string | null; leave: () => void }) {
  const unread = useUnreadCount(pathname);
  return (
    <UnreadContext.Provider value={unread}>
      <div className="account-bar">
        <nav aria-label="My account">
          <ul className="nav-links">
            {SECTIONS.map((s) => (
              <li key={s.href}>
                <Link href={s.href} aria-current={pathname === s.href ? 'page' : undefined}>
                  {s.label}
                  {s.href === '/account/notifications' && unread.count ? ` (${unread.count} unread)` : ''}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <Button variant="secondary" loading={busy} onClick={leave}>{busy ? 'Signing out…' : 'Sign out'}</Button>
      </div>
      {error ? <Notice tone="error">{error}</Notice> : null}
      {children}
    </UnreadContext.Provider>
  );
}
