'use client';

/**
 * Who is signed in. The source of truth is the server session: GET /auth/me answers 200
 * (signed in) or 401 (signed out, or an account that still owes MFA setup).
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button, Notice, PageState } from '@/components/ui';
import { ApiError, fetchAccount, notConfirmed, post, setSessionCheck, SignInChanged, startSignIn, type Account } from './api';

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
  /** The server accepted a sign-in: tell other windows now, not after the check, which may fail. */
  announce: () => void;
  /** The server has already ended the session (account deletion): show signed out, with why. */
  endSession: (notice: string) => void;
}

const Ctx = createContext<SessionValue | null>(null);

/** Waits for `promise`, but no longer than the request's own signal allows. */
function unlessAborted(promise: Promise<void> | undefined, signal?: AbortSignal): Promise<void> | undefined {
  if (!signal || !promise) return promise;
  return new Promise<void>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    void promise.then(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    });
  });
}

export const MOVED_ACCOUNT = 'Another account is now signed in here. Your last action was not carried out.';

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ status: SessionStatus; account: Account | null; notice: string | null }>({ status: 'loading', account: null, notice: null });
  // Every check and sign-out takes a new number, so a slow older answer can never bring a session back.
  const latest = useRef(0);
  const inFlight = useRef<AbortController | null>(null);
  const newest = useRef<Promise<SessionStatus> | null>(null);

  // Another window of this browser shares the session cookie, so it must hear when who is signed in changes
  // here (A signs out, B signs in). Only a signal is sent, never who it is.
  const channel = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const opened = (channel.current = new BroadcastChannel('mediconnect-session'));
    return () => {
      opened.close();
      channel.current = null;
    };
  }, []);

  // Who the server last said is signed in here (undefined: not known). A change starts a new sign-in number.
  const who = useRef<string | null | undefined>(undefined);
  const became = useCallback((id: string | null, quiet = false) => {
    if (who.current !== undefined && who.current !== id) {
      startSignIn();
      // Not when another window told us: an echo would cover the window where somebody has just signed in.
      if (!quiet) channel.current?.postMessage('changed');
    }
    who.current = id;
  }, []);

  const announce = useCallback(() => {
    channel.current?.postMessage('changed');
    if (who.current) startSignIn();
    who.current = undefined;
  }, []);

  // The cover: the page stays mounted, hidden and unusable, until the check says whose it is.
  const [cover, setCover] = useState<'checking' | 'failed' | null>(null);
  const lifted = useRef<{ promise: Promise<void>; done: () => void } | null>(null);
  // Goes up when the covered page turns out to be somebody else's: everything on it is built again.
  const [page, setPage] = useState(0);
  // A save or sign-out of this window was turned away because of who is signed in: said once, after the rebuild.
  const refused = useRef(false);
  const [moved, setMoved] = useState(false);
  const running = useRef<Promise<SessionStatus> | null>(null);
  const failed = useRef(false);

  // Where the keyboard was when the page was covered; given back if the same page comes back.
  const focusBack = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (cover || !focusBack.current) return;
    if (focusBack.current.isConnected) focusBack.current.focus();
    focusBack.current = null;
  }, [cover]);

  const uncover = useCallback(() => {
    const held = lifted.current;
    if (!held) return;
    lifted.current = null;
    setCover(null);
    held.done();
  }, []);

  // A replaced request is aborted, not just ignored: a late answer would still set its cookies.
  const cancelCheck = useCallback(() => {
    latest.current += 1;
    inFlight.current?.abort();
    newest.current = null;
    running.current = null;
  }, []);

  const refresh = useCallback((): Promise<SessionStatus> => {
    cancelCheck();
    const turn = latest.current;
    const controller = (inFlight.current = new AbortController());
    // A timer, not AbortSignal.any: Safari before 17.4 lacks it.
    const limit = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    if (lifted.current) setCover('checking');
    const check = (async (): Promise<SessionStatus> => {
      let next: { status: SessionStatus; account: Account | null };
      try {
        const account = await fetchAccount(controller.signal);
        // An answer without an account says nothing.
        if (!account?.id) throw new Error('No account in the answer.');
        next = { status: 'signedIn', account };
      } catch (error) {
        next = { status: error instanceof ApiError && error.status === 401 ? 'signedOut' : 'unavailable', account: null };
      } finally {
        clearTimeout(limit);
      }
      // Replaced: whoever awaits this one gets the newer check's answer.
      if (turn !== latest.current) return newest.current ?? next.status;
      running.current = null;
      failed.current = next.status === 'unavailable';
      if (next.status === 'unavailable') {
        if (lifted.current) setCover('failed');
      } else {
        const id = next.account?.id ?? null;
        const covered = lifted.current !== null;
        if (covered && who.current !== id) {
          setPage((n) => n + 1);
          setMoved(refused.current && id !== null);
        }
        refused.current = false;
        became(id, covered);
      }
      setState((prev) => {
        // A passing network or server error changes nothing once the answer is known:
        // it neither ends a working session nor takes away a half-filled form.
        if (next.status === 'unavailable' && (prev.status === 'signedIn' || prev.status === 'signedOut')) return prev;
        const notice = next.status === 'signedIn' ? null : prev.status === 'signedIn' ? SESSION_ENDED : prev.notice;
        return { ...next, notice };
      });
      if (next.status !== 'unavailable') uncover();
      return next.status;
    })();
    newest.current = check;
    running.current = check;
    return check;
  }, [cancelCheck, became, uncover]);

  const signOut = useCallback(async () => {
    try {
      await post('/auth/logout', undefined, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (error) {
      // 401: there is no session left to end.
      if (!(error instanceof ApiError && error.status === 401)) throw error;
    }
    cancelCheck();
    became(null);
    setMoved(false);
    setState({ status: 'signedOut', account: null, notice: SIGNED_OUT });
    uncover();
  }, [cancelCheck, became, uncover]);

  const endSession = useCallback((notice: string) => {
    cancelCheck();
    became(null);
    setMoved(false);
    setState({ status: 'signedOut', account: null, notice });
    uncover();
  }, [cancelCheck, became, uncover]);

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
  // Another window, or the server (409), says who is signed in changed. A page that is up is covered until
  // the check answers; if it fails the cover stays ("Try again"), unlike a focus or tab-return check.
  const statusNow = useRef(status);
  useEffect(() => {
    statusNow.current = status;
  }, [status]);
  const changed = useCallback((refusedWrite?: boolean) => {
    if (refusedWrite) refused.current = true;
    // `who`, not the rendered status: React may not have caught up with the last check yet (review-6w9 m-2).
    if (typeof who.current === 'string') {
      if (!lifted.current) {
        focusBack.current = document.activeElement as HTMLElement | null;
        let done!: () => void;
        lifted.current = { promise: new Promise<void>((resolve) => (done = resolve)), done };
      }
    } else {
      who.current = undefined;
    }
    void refresh();
  }, [refresh]);

  // Before the pages' own effects can send anything on a rebuild; the first check is exempt.
  useEffect(() => {
    setSessionCheck({
      account: () => (lifted.current ? null : (who.current ?? null)),
      confirm: (write, signal) => {
        const mine = who.current;
        const covered = lifted.current;
        const unsure = running.current !== null || failed.current;
        // Signed in but the account not known: a write waits for the check too.
        const unknown = mine === undefined && statusNow.current === 'signedIn';
        if (!covered && !(write && ((typeof mine === 'string' && unsure) || unknown))) return undefined;
        return (async () => {
          if (write) {
            if (!running.current) void refresh();
            while (running.current) await running.current;
            if (failed.current || lifted.current) throw notConfirmed();
          } else {
            // A read keeps its own time limit while it waits (review-6w9 m-3).
            await unlessAborted(covered?.promise, signal);
          }
          if (who.current !== mine) {
            if (write) refused.current = true;
            throw new SignInChanged();
          }
        })();
      },
      changed,
    });
    return () => setSessionCheck(null);
  }, [refresh, changed]);

  useEffect(() => {
    // Not while signed out: a check then could replace the session a sign-in is about to use.
    if (status === 'signedOut') return;
    const check = () => void refresh();
    const opened = channel.current;
    if (status === 'signedIn') window.addEventListener('focus', check);
    const heard = () => changed();
    opened?.addEventListener('message', heard);
    return () => {
      window.removeEventListener('focus', check);
      opened?.removeEventListener('message', heard);
    };
  }, [status, refresh, changed]);

  const value = useMemo(() => ({ ...state, refresh, signOut, announce, endSession, clearNotice, cancelCheck }), [state, refresh, signOut, announce, endSession, clearNotice, cancelCheck]);
  // The cover takes the keyboard, and keeps it when "Try again" goes away (review-6w9 n-2).
  const coverBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (cover) coverBox.current?.focus();
  }, [cover]);

  return (
    <Ctx.Provider value={value}>
      {cover ? (
        <div ref={coverBox} tabIndex={-1}>
          <PageState
            title="Checking your sign-in"
            message={cover === 'failed' ? 'We could not check who is signed in. Nothing is shown or saved until we can.' : 'Checking who is signed in…'}
            onRetry={cover === 'failed' ? () => void refresh() : undefined}
          />
        </div>
      ) : null}
      {moved && !cover ? (
        <div className="wrap">
          <Notice tone="error">{MOVED_ACCOUNT}</Notice>
          <div className="actions"><Button variant="secondary" onClick={() => setMoved(false)}>Dismiss</Button></div>
        </div>
      ) : null}
      <div key={page} hidden={cover !== null} inert={cover !== null} style={cover ? undefined : { display: 'contents' }}>
        {children}
      </div>
    </Ctx.Provider>
  );
}

export function useSession(): SessionValue {
  const value = useContext(Ctx);
  if (!value) throw new Error('useSession outside SessionProvider');
  return value;
}
