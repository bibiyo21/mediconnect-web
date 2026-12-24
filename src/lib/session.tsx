'use client';

/**
 * Who is signed in. The source of truth is the server session: GET /auth/me answers 200
 * (signed in) or 401: signed out, or (code MFA_REQUIRED) a session that now owes two-step sign-in. The
 * latter shows one explanation in place of every page under this provider, and nothing more is asked.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { TwoStepRequired } from '@/components/patient/TwoStepRequired';
import { Button, Notice, PageState } from '@/components/ui';
import { ApiError, fetchAccount, notConfirmed, owesTwoStep, post, setSessionCheck, SignInChanged, signInNumber, startSignIn, writesUnsent, type Account } from './api';
import { DELETION_ELSEWHERE, DELETION_NOT_CONFIRMED, deletion, deletionScheduled, forgetDeletion, type DeletionNews } from './deletion';

/** `refused`: the server has a session here but will not let the account use it (403, a suspension). `twoStep`: not without two-step sign-in. */
export type SessionStatus = 'loading' | 'signedOut' | 'signedIn' | 'unavailable' | 'refused' | 'twoStep';

export const SESSION_ENDED = 'Your session ended. Please sign in again.';
export const SIGNED_OUT = 'You have signed out.';
export const SIGNED_OUT_BROWSER = 'You are signed out of this browser.';
/** Time limit for a session check, a sign-out and other requests a person waits on. */
export const REQUEST_TIMEOUT_MS = 10_000;

interface SessionValue {
  status: SessionStatus;
  account: Account | null;
  /** One-time message for the sign-in page (signed out, or session ended). When refused: the server's reason. */
  notice: string | null;
  refresh: () => Promise<SessionStatus>;
  /** What has just succeeded, said again if the two-step explanation replaces the page that said it. */
  keepForTwoStep: (done: string) => void;
  clearNotice: () => void;
  /** Drops a check in flight. Call before signing in: its late answer could replace the new session. */
  cancelCheck: () => void;
  /** Throws when the server could not end the session: the cookie is HttpOnly, so only the server can. */
  signOut: () => Promise<void>;
  /** For a refused account: ends whatever session this browser holds, so that somebody else can sign in. */
  signOutBrowser: () => Promise<void>;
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
    deletion.tell = (news: DeletionNews) => opened.postMessage(news);
    return () => {
      deletion.tell = null;
      opened.close();
      channel.current = null;
    };
  }, []);

  /** Another window of this browser asked for a deletion: an ended session here must not say "sign in again". */
  const elsewhere = useRef(false);
  const signedInAgain = useCallback(() => {
    forgetDeletion();
    elsewhere.current = false;
  }, []);
  const deletionWarning = useCallback(() => (deletion.receipt ? DELETION_NOT_CONFIRMED : elsewhere.current ? DELETION_ELSEWHERE : null), []);

  /** "Sign out of this browser" on its way: aborted as soon as somebody may have signed in (review-6w11 m-1). */
  const leaving = useRef<AbortController | null>(null);
  const stopLeaving = useCallback(() => leaving.current?.abort(), []);
  const startLeaving = useCallback(() => (leaving.current = new AbortController()), []);

  // Who the server last said is signed in here (undefined: not known). A change starts a new sign-in number.
  const who = useRef<string | null | undefined>(undefined);
  const became = useCallback((id: string | null, quiet = false) => {
    // Somebody signed in: an earlier deletion question is over (signing in cancels one).
    if (id !== null && who.current !== id) signedInAgain();
    if (id !== null) stopLeaving();
    if (who.current !== undefined && who.current !== id) {
      startSignIn();
      // Not when another window told us: an echo would cover the window where somebody has just signed in.
      if (!quiet) channel.current?.postMessage('changed');
    }
    who.current = id;
  }, [stopLeaving, signedInAgain]);

  /** The server's reason while the account is refused: nothing is written then, except a sign-out. */
  const refusedAccount = useRef<string | null>(null);

  /** The server asks this session for two-step sign-in: no request leaves but the check and a sign-out. */
  const owes = useRef(false);
  const [done, setDone] = useState<string | null>(null);
  const settled = useCallback(() => {
    owes.current = false;
    setDone(null);
  }, []);

  const announce = useCallback(() => {
    settled();
    channel.current?.postMessage('changed');
    stopLeaving();
    if (who.current) startSignIn();
    who.current = undefined;
    refusedAccount.current = null;
    signedInAgain();
  }, [settled, stopLeaving, signedInAgain]);

  // The cover: the page stays mounted, hidden and unusable, until the check says whose it is.
  const [cover, setCover] = useState<'checking' | 'failed' | null>(null);
  const lifted = useRef<{ promise: Promise<void>; done: () => void } | null>(null);
  // Goes up when the covered page turns out to be somebody else's: everything on it is built again.
  const [page, setPage] = useState(0);
  // A save or sign-out of this window was held or turned away over who is signed in. Said once, if it turns out
  // to be somebody else.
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

  // The session ended with a deletion unanswered: ask once. Without a yes, the warning stays.
  const settleDeletion = useCallback(async (receipt: string) => {
    deletion.asked = true;
    const number = signInNumber();
    const answer = await post('/auth/account/deletion-status', { receipt }, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }).catch(() => null);
    if (!answer?.received || !answer.deletion_scheduled_for || deletion.receipt !== receipt || number !== signInNumber()) return;
    const notice = deletionScheduled(answer.deletion_scheduled_for);
    forgetDeletion();
    setState((prev) => (prev.status === 'signedOut' ? { ...prev, notice } : prev));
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
      let reason = '';
      try {
        const account = await fetchAccount(controller.signal);
        // An answer without an account says nothing.
        if (!account?.id) throw new Error('No account in the answer.');
        next = { status: 'signedIn', account };
      } catch (error) {
        const answered = error instanceof ApiError ? error.status : 0;
        // A 403 from a firewall or a proxy is no answer about the account (review-6w11 n-1).
        const barred = answered === 403 && (error as ApiError).fromApi;
        if (barred) reason = (error as ApiError).message;
        next = { status: owesTwoStep(error) ? 'twoStep' : answered === 401 ? 'signedOut' : barred ? 'refused' : 'unavailable', account: null };
      } finally {
        clearTimeout(limit);
      }
      // Replaced: whoever awaits this one gets the newer check's answer.
      if (turn !== latest.current) return newest.current ?? next.status;
      running.current = null;
      failed.current = next.status === 'unavailable';
      if (next.status === 'unavailable') {
        if (lifted.current) setCover('failed');
      } else if (next.status === 'twoStep') {
        // Still the same sign-in, so `who` stays: a write refused this way is still answered to its form.
        owes.current = true;
        refused.current = false;
        refusedAccount.current = null;
        setMoved(false);
      } else {
        settled();
        const id = next.account?.id ?? null;
        const covered = lifted.current !== null;
        // A refused account keeps nothing on screen that was read while it was allowed.
        if (covered && (who.current !== id || next.status === 'refused')) setPage((n) => n + 1);
        if (id === null) setMoved(false);
        else if (typeof who.current === 'string' && who.current !== id) setMoved(refused.current || writesUnsent() > 0);
        refused.current = false;
        refusedAccount.current = next.status === 'refused' ? reason : null;
        became(id, covered);
      }
      const warning = next.status === 'signedOut' ? deletionWarning() : null;
      setState((prev) => {
        // A passing network or server error changes nothing once the answer is known:
        // it neither ends a working session nor takes away a half-filled form.
        if (next.status === 'unavailable' && (prev.status === 'signedIn' || prev.status === 'signedOut' || prev.status === 'refused' || prev.status === 'twoStep')) return prev;
        const notice = next.status === 'signedIn' || next.status === 'twoStep' ? null : next.status === 'refused' ? reason : warning ?? (prev.status === 'signedIn' ? SESSION_ENDED : prev.status === 'refused' ? null : prev.notice);
        return { ...next, notice };
      });
      if (next.status !== 'unavailable') uncover();
      if (warning && deletion.receipt && !deletion.asked) void settleDeletion(deletion.receipt);
      return next.status;
    })();
    newest.current = check;
    running.current = check;
    return check;
  }, [cancelCheck, became, uncover, deletionWarning, settleDeletion, settled]);

  // A page's own request was refused for want of two-step sign-in.
  const twoStep = useCallback(() => {
    if (owes.current) return;
    cancelCheck();
    owes.current = true;
    refused.current = false;
    refusedAccount.current = null;
    failed.current = false;
    setMoved(false);
    setState({ status: 'twoStep', account: null, notice: null });
    uncover();
  }, [cancelCheck, uncover]);

  // For the pages: a refused request must not start another round of checks.
  const recheck = useCallback((): Promise<SessionStatus> => (owes.current ? Promise.resolve<SessionStatus>('twoStep') : refresh()), [refresh]);

  const signOut = useCallback(async () => {
    try {
      await post('/auth/logout', undefined, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (error) {
      // 401: there is no session left to end.
      if (!(error instanceof ApiError && error.status === 401)) throw error;
    }
    cancelCheck();
    settled();
    became(null);
    setMoved(false);
    setState({ status: 'signedOut', account: null, notice: deletionWarning() ?? SIGNED_OUT });
    uncover();
  }, [cancelCheck, settled, became, uncover, deletionWarning]);

  // The request names nobody, so it first asks whose session this is: it goes only while that is still refused.
  const signOutBrowser = useCallback(async () => {
    const mine = startLeaving();
    const found = await refresh();
    // Somebody else is here (or is arriving): their page shows, and their session stays.
    if (mine.signal.aborted || found === 'signedIn') return;
    if (found === 'unavailable') throw notConfirmed();
    if (found === 'refused' || found === 'twoStep') {
      let late = false;
      const limit = setTimeout(() => {
        late = true;
        mine.abort();
      }, REQUEST_TIMEOUT_MS);
      try {
        await post('/auth/logout', undefined, { signal: mine.signal, anySession: true });
        if (mine.signal.aborted) return;
      } catch (error) {
        if (mine.signal.aborted && !late) return;
        // 401: there is no session left to end.
        if (!(error instanceof ApiError && error.status === 401)) throw error;
      } finally {
        clearTimeout(limit);
      }
    }
    cancelCheck();
    settled();
    refusedAccount.current = null;
    became(null);
    channel.current?.postMessage('changed');
    setMoved(false);
    setState({ status: 'signedOut', account: null, notice: SIGNED_OUT_BROWSER });
    uncover();
  }, [startLeaving, refresh, cancelCheck, settled, became, uncover]);

  const endSession = useCallback((notice: string) => {
    cancelCheck();
    settled();
    became(null);
    setMoved(false);
    setState({ status: 'signedOut', account: null, notice });
    uncover();
  }, [cancelCheck, settled, became, uncover]);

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
      if (document.visibilityState === 'visible' && !owes.current) void refresh();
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
    stopLeaving();
    setDone(null);
    // `who`, not the rendered status: React may not have caught up with the last check yet (review-6w9 m-2).
    // The two-step explanation shows nobody's data, so it needs no cover.
    if (typeof who.current === 'string' && !owes.current) {
      if (!lifted.current) {
        focusBack.current = document.activeElement as HTMLElement | null;
        let done!: () => void;
        lifted.current = { promise: new Promise<void>((resolve) => (done = resolve)), done };
      }
    } else {
      who.current = undefined;
    }
    void refresh();
  }, [stopLeaving, refresh]);

  // Before the pages' own effects can send anything on a rebuild; the first check is exempt.
  useEffect(() => {
    setSessionCheck({
      account: () => (lifted.current ? null : (who.current ?? null)),
      confirm: (write, signal, signingOut) => {
        if (owes.current && !signingOut) return Promise.reject(new ApiError(401, 'This account needs two-step sign-in.', {}, 'MFA_REQUIRED', undefined, true));
        // Nothing is written for a refused account; signing out does not come here.
        if (write && refusedAccount.current !== null) return Promise.reject(new ApiError(403, refusedAccount.current));
        const mine = who.current;
        const covered = lifted.current;
        const unsure = running.current !== null || failed.current;
        // Signed in but the account not known: a write waits for the check too.
        const unknown = mine === undefined && statusNow.current === 'signedIn';
        if (!covered && !(write && ((typeof mine === 'string' && unsure) || unknown))) return undefined;
        return (async () => {
          if (write) {
            // Marked before the wait: the check that drops this write is the one that says so.
            refused.current = true;
            if (!running.current) void refresh();
            while (running.current) await running.current;
            if (refusedAccount.current !== null) throw new ApiError(403, refusedAccount.current);
            if (failed.current || lifted.current) throw notConfirmed();
          } else {
            // A read keeps its own time limit while it waits (review-6w9 m-3).
            await unlessAborted(covered?.promise, signal);
          }
          if (who.current !== mine) throw new SignInChanged();
        })();
      },
      changed,
      twoStep,
    });
    return () => setSessionCheck(null);
  }, [refresh, changed, twoStep]);

  useEffect(() => {
    // Not while signed out: a check then could replace the session a sign-in is about to use.
    if (status === 'signedOut') return;
    const check = () => void refresh();
    const opened = channel.current;
    if (status === 'signedIn') window.addEventListener('focus', check);
    const heard = (event: MessageEvent) => {
      if (event.data === 'deleting') elsewhere.current = true;
      else if (event.data === 'kept') elsewhere.current = false;
      else changed();
    };
    opened?.addEventListener('message', heard);
    return () => {
      window.removeEventListener('focus', check);
      opened?.removeEventListener('message', heard);
    };
  }, [status, refresh, changed]);

  const value = useMemo(() => ({ ...state, refresh: recheck, keepForTwoStep: setDone, signOut, signOutBrowser, announce, endSession, clearNotice, cancelCheck }), [state, recheck, signOut, signOutBrowser, announce, endSession, clearNotice, cancelCheck]);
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
        {status === 'twoStep' ? <TwoStepRequired done={done} onSignOut={signOutBrowser} /> : children}
      </div>
    </Ctx.Provider>
  );
}

export function useSession(): SessionValue {
  const value = useContext(Ctx);
  if (!value) throw new Error('useSession outside SessionProvider');
  return value;
}
