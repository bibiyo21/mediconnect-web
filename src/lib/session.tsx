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
/** Time limit for a session check, a sign-out and other requests a person waits on. */
export const REQUEST_TIMEOUT_MS = 10_000;

interface SessionValue {
  status: SessionStatus;
  account: Account | null;
  /** One-time message for the sign-in page (signed out, or session ended). */
  notice: string | null;
  refresh: () => Promise<SessionStatus>;
  clearNotice: () => void;
  /** Drops a check in flight. Call before signing in: its late answer could replace the new session. */
  cancelCheck: () => void;
  /** Throws when the server could not end the session: the cookie is HttpOnly, so only the server can. */
  signOut: () => Promise<void>;
  /** The server has already ended the session (account deletion): show signed out, with why. */
  endSession: (notice: string) => void;
}

const Ctx = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ status: SessionStatus; account: Account | null; notice: string | null }>({ status: 'loading', account: null, notice: null });
  // Every check and sign-out takes a new number, so a slow older answer can never bring a session back.
  const latest = useRef(0);
  const inFlight = useRef<AbortController | null>(null);
  const newest = useRef<Promise<SessionStatus> | null>(null);

  // A replaced request is aborted, not just ignored: a late answer would still set its cookies.
  const cancelCheck = useCallback(() => {
    latest.current += 1;
    inFlight.current?.abort();
    newest.current = null;
  }, []);

  const refresh = useCallback((): Promise<SessionStatus> => {
    cancelCheck();
    const turn = latest.current;
    const controller = (inFlight.current = new AbortController());
    // A timer, not AbortSignal.any: Safari before 17.4 lacks it.
    const limit = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    const check = (async (): Promise<SessionStatus> => {
      let next: { status: SessionStatus; account: Account | null };
      try {
        next = { status: 'signedIn', account: await fetchAccount(controller.signal) };
      } catch (error) {
        next = { status: error instanceof ApiError && error.status === 401 ? 'signedOut' : 'unavailable', account: null };
      } finally {
        clearTimeout(limit);
      }
      // Replaced: whoever awaits this one gets the newer check's answer.
      if (turn !== latest.current) return newest.current ?? next.status;
      setState((prev) => {
        // A passing network or server error changes nothing once the answer is known:
        // it neither ends a working session nor takes away a half-filled form.
        if (next.status === 'unavailable' && (prev.status === 'signedIn' || prev.status === 'signedOut')) return prev;
        const notice = next.status === 'signedIn' ? null : prev.status === 'signedIn' ? SESSION_ENDED : prev.notice;
        return { ...next, notice };
      });
      return next.status;
    })();
    newest.current = check;
    return check;
  }, [cancelCheck]);

  const signOut = useCallback(async () => {
    try {
      await post('/auth/logout', undefined, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (error) {
      // 401: there is no session left to end.
      if (!(error instanceof ApiError && error.status === 401)) throw error;
    }
    cancelCheck();
    setState({ status: 'signedOut', account: null, notice: SIGNED_OUT });
  }, [cancelCheck]);

  const endSession = useCallback((notice: string) => {
    cancelCheck();
    setState({ status: 'signedOut', account: null, notice });
  }, [cancelCheck]);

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

  const { status } = state;
  const identity = state.status === 'signedIn' ? (state.account?.id ?? null) : state.status === 'signedOut' ? null : undefined;
  // Another window of this browser shares the session cookie, so it must hear when who is signed in changes
  // here (A signs out, B signs in) and drop what it holds. Only a signal is sent, never who it is.
  const channel = useRef<BroadcastChannel | null>(null);
  const known = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const opened = (channel.current = new BroadcastChannel('mediconnect-session'));
    return () => {
      opened.close();
      channel.current = null;
    };
  }, []);
  useEffect(() => {
    if (identity === undefined) return;
    if (known.current !== undefined && known.current !== identity) channel.current?.postMessage('changed');
    known.current = identity;
  }, [identity]);
  // Only a signed-in window holds anything to drop, and a check while signed out could replace a sign-in.
  useEffect(() => {
    if (status !== 'signedIn') return;
    const check = () => void refresh();
    const opened = channel.current;
    window.addEventListener('focus', check);
    opened?.addEventListener('message', check);
    return () => {
      window.removeEventListener('focus', check);
      opened?.removeEventListener('message', check);
    };
  }, [status, refresh]);

  const value = useMemo(() => ({ ...state, refresh, signOut, endSession, clearNotice, cancelCheck }), [state, refresh, signOut, endSession, clearNotice, cancelCheck]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionValue {
  const value = useContext(Ctx);
  if (!value) throw new Error('useSession outside SessionProvider');
  return value;
}
