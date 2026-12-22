'use client';

/**
 * The unread notification count shown in the account navigation. Lives in memory, inside the per-account
 * subtree of AccountShell. Asked again on each account page and when the tab comes back; no polling and no
 * live connection, so an open tab does not keep a session alive by itself.
 */
import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { getPage } from '@/lib/api';

export interface Unread {
  /** Null: not known, which is not the same as none. */
  count: number | null;
  set: (count: number | null) => void;
}

export const UnreadContext = createContext<Unread>({ count: null, set: () => {} });
export const useUnread = () => useContext(UnreadContext);

export function useUnreadCount(pathname: string): Unread {
  const [count, setCount] = useState<number | null>(null);
  const set = useCallback((next: number | null) => setCount(next), []);
  useEffect(() => {
    // The notification page reports the count from its own load.
    if (pathname === '/account/notifications') return;
    let stale = false;
    const load = () =>
      getPage('/notifications')
        .then((page) => { if (!stale) setCount(page.unreadCount); })
        // A count that cannot be read is left out; the page itself says what went wrong.
        .catch(() => { if (!stale) setCount(null); });
    const onVisible = () => { if (document.visibilityState === 'visible') void load(); };
    void load();
    document.addEventListener('visibilitychange', onVisible);
    return () => { stale = true; document.removeEventListener('visibilitychange', onVisible); };
  }, [pathname]);
  return { count, set };
}
