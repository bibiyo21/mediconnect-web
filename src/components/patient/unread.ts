'use client';

/**
 * The unread notification count shown in the account navigation. Lives in memory, inside the per-account
 * subtree of AccountShell. Asked again on each account page and when the tab comes back; no polling and no
 * live connection, so an open tab does not keep a session alive by itself.
 */
import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { ApiError, get } from '@/lib/api';
import { REQUEST_TIMEOUT_MS, useSession } from '@/lib/session';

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
  const { refresh } = useSession();
  useEffect(() => {
    // The notification page reports the count from its own load.
    if (pathname === '/account/notifications') return;
    // Aborted, not just ignored, when replaced or left: a late answer could still set cookies.
    let current: AbortController | null = null;
    const load = () => {
      current?.abort();
      const mine = (current = new AbortController());
      const limit = setTimeout(() => mine.abort(), REQUEST_TIMEOUT_MS);
      get('/notifications/unread-count', { signal: mine.signal })
        .then((data) => { if (!mine.signal.aborted) setCount(data.unread_count); })
        .catch((error) => {
          if (current !== mine) return;
          // A count that cannot be read is left out; the page itself says what went wrong.
          setCount(null);
          if (error instanceof ApiError && error.status === 401) void refresh();
        })
        .finally(() => clearTimeout(limit));
    };
    const onVisible = () => { if (document.visibilityState === 'visible') load(); };
    load();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      const left = current;
      current = null;
      left?.abort();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [pathname, refresh]);
  return { count, set };
}
