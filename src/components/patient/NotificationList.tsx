'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Notice } from '@/components/ui';
import { ApiError, getPage, postNotification, userMessage } from '@/lib/api';
import { formatWhen } from '@/lib/appointments';
import { INVITATIONS_PATH, notificationHref, type Notification } from '@/lib/notifications';
import { REQUEST_TIMEOUT_MS, useSession } from '@/lib/session';
import { useUnread } from './unread';

type State = { items: Notification[]; next: string | null; loading: boolean; error: string | null; loaded: boolean };

const EMPTY: State = { items: [], next: null, loading: true, error: null, loaded: false };

type Request = { cursor?: string; /** Page 1 again, keeping the older pages already open. */ top?: boolean };

/** GET /notifications: your own only, newest first. */
export function NotificationList() {
  const { account, refresh } = useSession();
  const { count, set: setCount } = useUnread();
  const [state, setState] = useState<State>(EMPTY);
  const [marking, setMarking] = useState<ReadonlySet<string>>(new Set());
  const [markError, setMarkError] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const turn = useRef(0);
  const pages = useRef(0);
  const loading = useRef(false);
  const last = useRef<Request>({});
  const shown = useRef<Notification[]>([]);
  const inFlight = useRef(new Set<string>());
  // Answers to marks made together can arrive in either order: the smallest count is the latest.
  const lowest = useRef(Infinity);
  const focusNext = useRef<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const hasOtherSide = Boolean(account?.roles.some((r) => r === 'DOCTOR' || r === 'CLINIC_MANAGER' || r === 'CLINIC_STAFF'));

  const focusNotice = (id: string) => list.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`)?.focus();

  const load = useCallback(async (request: Request = {}) => {
    const mine = ++turn.current;
    const { cursor, top } = request;
    last.current = request;
    loading.current = true;
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const page = await getPage('/notifications', { query: { cursor }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      if (mine !== turn.current) return;
      loading.current = false;
      const items = page.data as Notification[];
      const old = shown.current;
      // Without an overlap there may be a gap between page 1 and what is open: start again from page 1.
      const keep = Boolean(top) && items.some((n) => old.some((o) => o.id === n.id));
      pages.current = cursor ? pages.current + 1 : keep ? pages.current : 1;
      // A notice that arrived between two pages shifts the list; the same one is never shown twice.
      const added = cursor ? items.filter((n) => !old.some((o) => o.id === n.id)) : [];
      shown.current = cursor ? [...old, ...added] : keep ? [...items, ...old.filter((o) => !items.some((n) => n.id === o.id))] : items;
      // "Show more" goes away after the last page: the keyboard moves to what it loaded.
      if (cursor && !page.nextCursor) focusNext.current = added[0]?.id ?? null;
      const next = shown.current;
      setState((s) => ({ items: next, next: keep ? s.next : page.nextCursor, loading: false, error: null, loaded: true }));
      setCount(page.unreadCount);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) void refresh();
      if (mine !== turn.current) return;
      loading.current = false;
      setState((s) => ({ ...s, loading: false, error: userMessage(error) }));
    }
  }, [refresh, setCount]);

  useEffect(() => {
    void load();
    // Back online or back to the tab: ask again, but never throw away pages the person has opened.
    const again = () => { if (document.visibilityState === 'visible' && !loading.current) void load({ top: pages.current > 1 }); };
    window.addEventListener('online', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      window.removeEventListener('online', again);
      document.removeEventListener('visibilitychange', again);
    };
  }, [load]);

  useEffect(() => {
    if (!focusNext.current) return;
    focusNotice(focusNext.current);
    focusNext.current = null;
  }, [state.items]);

  const change = (update: (items: Notification[]) => Notification[]) => {
    shown.current = update(shown.current);
    const items = shown.current;
    setState((s) => ({ ...s, items }));
  };

  const failedMark = (error: unknown) => {
    // 404: not this account's notice any more, so find out who is signed in now.
    if (error instanceof ApiError && (error.status === 401 || error.status === 404)) void refresh();
    setMarkError(userMessage(error));
  };

  const markRead = async (id: string, focusItem: boolean) => {
    if (inFlight.current.size === 0) lowest.current = Infinity;
    inFlight.current.add(id);
    setMarking(new Set(inFlight.current));
    setMarkError(null);
    try {
      const { data, unreadCount } = await postNotification('/notifications/{notificationId}/read', undefined, { params: { notificationId: id } });
      change((items) => items.map((n) => (n.id === id ? { ...n, read_at: (data as Notification).read_at } : n)));
      if (unreadCount !== null) setCount((lowest.current = Math.min(lowest.current, unreadCount)));
      // A list asked for before this mark would show the notice unread again: ask once more instead.
      if (loading.current) void load(last.current);
      // The button goes away: keep the keyboard on the notice it belonged to.
      if (focusItem) focusNotice(id);
    } catch (error) {
      failedMark(error);
    } finally {
      inFlight.current.delete(id);
      setMarking(new Set(inFlight.current));
    }
  };

  // Up to the newest notice on screen: one that arrived since stays unread.
  const markAllRead = async () => {
    const newest = shown.current[0]?.id;
    if (!newest) return;
    // Only what is on screen now is shown as read: a notice loaded while this runs may be newer than `newest`.
    const onScreen = new Set(shown.current.map((n) => n.id));
    setMarkingAll(true);
    setMarkError(null);
    try {
      const { data } = await postNotification('/notifications/read-all', { up_to_id: newest });
      const unread = (data as { unread_count: number }).unread_count;
      const at = new Date().toISOString();
      change((items) => items.map((n) => (onScreen.has(n.id) ? { ...n, read_at: n.read_at ?? at } : n)));
      lowest.current = unread;
      setCount(unread);
      // Something newer is unread: fetch it, so it can be seen.
      if (loading.current) void load(last.current);
      else if (unread > 0) void load({ top: pages.current > 1 });
      heading.current?.focus();
    } catch (error) {
      failedMark(error);
      // 422: that notice is gone, so the list on screen is out of date.
      if (error instanceof ApiError && error.status === 422) void load();
    } finally {
      setMarkingAll(false);
    }
  };

  return (
    <>
      <h1 ref={heading} tabIndex={-1}>Notifications</h1>
      {count !== null && state.loaded ? <p role="status" className="muted">{count === 0 ? 'No unread notifications.' : `${count} unread.`}</p> : null}
      {count && state.items.length ? <div className="actions"><Button variant="secondary" loading={markingAll} onClick={() => void markAllRead()}>Mark all as read</Button></div> : null}
      {state.loading && !state.loaded ? <p role="status" className="muted">Loading notifications…</p> : null}
      {state.error ? (
        <>
          <Notice tone="error">{state.error}</Notice>
          <Button variant="secondary" onClick={() => void load(last.current)}>Try again</Button>
        </>
      ) : null}
      {markError ? <Notice tone="error">{markError}</Notice> : null}
      {state.loaded && !state.error && state.items.length === 0 ? (
        <div className="empty">
          <p>You have no notifications.</p>
        </div>
      ) : null}
      <ul className="directory-list wrap" ref={list}>
        {state.items.map((n) => {
          const href = notificationHref(n, hasOtherSide);
          const unread = !n.read_at;
          const view = href === INVITATIONS_PATH ? 'View invitations' : 'View appointment';
          return (
            <li key={n.id} data-id={n.id} tabIndex={-1} className="directory-card">
              <h2>{n.title}</h2>
              {unread ? <p className="badge">Unread</p> : null}
              <p>{n.body}</p>
              <p className="muted small">{formatWhen(n.created_at)}</p>
              <div className="actions">
                {href ? (
                  <Link href={href} onClick={() => { if (unread) void markRead(n.id, false); }} aria-label={`${view}: ${n.title}, ${formatWhen(n.created_at)}`}>{view}</Link>
                ) : null}
                {unread ? (
                  <Button variant="secondary" loading={marking.has(n.id)} onClick={() => void markRead(n.id, true)} aria-label={`Mark as read: ${n.title}, ${formatWhen(n.created_at)}`}>Mark as read</Button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      {state.next && !state.error ? <Button variant="secondary" loading={state.loading} onClick={() => void load({ cursor: state.next ?? undefined })}>Show more</Button> : null}
    </>
  );
}
