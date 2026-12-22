'use client';

/**
 * Who is signed in. The source of truth is the server session: GET /auth/me answers 200
 * (signed in) or 401 (signed out, or an account that still owes MFA setup).
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ApiError, fetchAccount, post, type Account } from './api';

export type SessionStatus = 'loading' | 'signedOut' | 'signedIn' | 'unavailable';

export const SESSION_ENDED = 'Your session ended. Please sign in again.';
export const SIGNED_OUT = 'You have signed out.';

interface SessionValue {
  status: SessionStatus;
  account: Account | null;
  /** One-time message for the sign-in page (signed out, or session ended). */
  notice: string | null;
  refresh: () => Promise<SessionStatus>;
  clearNotice: () => void;
  /** Throws when the server could not end the session: the cookie is HttpOnly, so only the server can. */
  signOut: () => Promise<void>;
}

const Ctx = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ status: SessionStatus; account: Account | null; notice: string | null }>({ status: 'loading', account: null, notice: null });
  // Every check and sign-out takes a new number, so a slow older answer can never bring a session back.
  const latest = useRef(0);

  const refresh = useCallback(async (): Promise<SessionStatus> => {
    const turn = ++latest.current;
    let next: { status: SessionStatus; account: Account | null };
    try {
      next = { status: 'signedIn', account: await fetchAccount() };
    } catch (error) {
      next = { status: error instanceof ApiError && error.status === 401 ? 'signedOut' : 'unavailable', account: null };
    }
    if (turn !== latest.current) return next.status;
    setState((prev) => {
      // A passing network or server error changes nothing once the answer is known:
      // it neither ends a working session nor takes away a half-filled form.
      if (next.status === 'unavailable' && (prev.status === 'signedIn' || prev.status === 'signedOut')) return prev;
      const notice = next.status === 'signedIn' ? null : prev.status === 'signedIn' ? SESSION_ENDED : prev.notice;
      return { ...next, notice };
    });
    return next.status;
  }, []);

  const signOut = useCallback(async () => {
    try {
      await post('/auth/logout');
    } catch (error) {
      // 401: there is no session left to end.
      if (!(error instanceof ApiError && error.status === 401)) throw error;
    }
    latest.current += 1;
    setState({ status: 'signedOut', account: null, notice: SIGNED_OUT });
  }, []);

  const clearNotice = useCallback(() => setState((prev) => (prev.notice ? { ...prev, notice: null } : prev)), []);

  // One check per page load, even when React runs the effect twice (development): a second answer
  // that arrives late can replace the session the CSRF token belongs to.
  const checked = useRef(false);
  useEffect(() => {
    // Initial check against the server; state is set after the request resolves.
    if (!checked.current) void refresh();
    checked.current = true;
    // Coming back to the tab re-checks: the session may have expired or been ended elsewhere.
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refresh]);

  const value = useMemo(() => ({ ...state, refresh, signOut, clearNotice }), [state, refresh, signOut, clearNotice]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionValue {
  const value = useContext(Ctx);
  if (!value) throw new Error('useSession outside SessionProvider');
  return value;
}
