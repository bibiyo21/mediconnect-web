'use client';

/** Loading and failed states for a signed-in page's first read. A refused session is checked again. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, userMessage } from '@/lib/api';
import { REQUEST_TIMEOUT_MS, useSession } from '@/lib/session';

export type Loaded<T> = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; data: T; /** A later read failed: `data` is what the server said before. */ stale?: string };

export const NO_PROFILE = 'This account has no patient profile, so there is nothing to show here.';

export function useAccountData<T>(read: (signal: AbortSignal) => Promise<T>) {
  const { refresh } = useSession();
  const [loaded, setLoaded] = useState<Loaded<T>>({ state: 'loading' });
  const turn = useRef(0);

  /** Reads again without blanking what is on screen. */
  const reload = useCallback(async () => {
    const mine = ++turn.current;
    try {
      const data = await read(AbortSignal.timeout(REQUEST_TIMEOUT_MS));
      if (mine === turn.current) setLoaded({ state: 'ready', data });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) void refresh();
      const message = error instanceof ApiError && error.status === 404 ? NO_PROFILE : userMessage(error);
      // What is on screen, a half-filled form included, stays when a later read fails.
      if (mine === turn.current) setLoaded((prev) => (prev.state === 'ready' ? { ...prev, stale: message } : { state: 'error', message }));
    }
  }, [read, refresh]);

  useEffect(() => {
    // State is set after the request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void reload();
  }, [reload]);

  const retry = () => {
    setLoaded({ state: 'loading' });
    void reload();
  };

  /** For writes: the message to show; a 401 has the session checked. */
  const fail = useCallback((error: unknown) => {
    if (error instanceof ApiError && error.status === 401) void refresh();
    return userMessage(error);
  }, [refresh]);

  return { loaded, reload, retry, fail };
}
