'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Notice } from '@/components/ui';
import { ApiError, getPage, post, userMessage } from '@/lib/api';
import { formatWhen } from '@/lib/appointments';
import { notificationHref, type Notification } from '@/lib/notifications';
import { useSession } from '@/lib/session';
import { useUnread } from './unread';

type State = { items: Notification[]; next: string | null; loading: boolean; error: string | null; loaded: boolean };

const EMPTY: State = { items: [], next: null, loading: true, error: null, loaded: false };

/** GET /notifications: your own only, newest first. There is no "mark all as read" here yet. */
export function NotificationList() {
  const { account, refresh } = useSession();
  const { count, set: setCount } = useUnread();
  const [state, setState] = useState<State>(EMPTY);
  const [marking, setMarking] = useState<string | null>(null);
  const [markError, setMarkError] = useState<string | null>(null);
  const turn = useRef(0);
  const pages = useRef(0);
  const list = useRef<HTMLUListElement>(null);
  const isDoctor = Boolean(account?.roles.includes('DOCTOR'));

  const load = useCallback(async (cursor?: string) => {
    const mine = ++turn.current;
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const page = await getPage('/notifications', { query: { cursor } });
      if (mine !== turn.current) return;
      pages.current = cursor ? pages.current + 1 : 1;
      const items = page.data as Notification[];
      // A notice that arrived between two pages shifts the list; the same one is never shown twice.
      setState((s) => ({ items: cursor ? [...s.items, ...items.filter((n) => !s.items.some((o) => o.id === n.id))] : items, next: page.nextCursor, loading: false, error: null, loaded: true }));
      setCount(page.unreadCount);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) void refresh();
      if (mine === turn.current) setState((s) => ({ ...s, loading: false, error: userMessage(error) }));
    }
  }, [refresh, setCount]);

  useEffect(() => {
    void load();
    // Back online or back to the tab: ask again, but never throw away pages the person has opened.
    const again = () => { if (document.visibilityState === 'visible' && pages.current <= 1) void load(); };
    window.addEventListener('online', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      window.removeEventListener('online', again);
      document.removeEventListener('visibilitychange', again);
    };
  }, [load]);

  const markRead = async (id: string, focusItem: boolean) => {
    setMarking(id);
    setMarkError(null);
    try {
      const read = (await post('/notifications/{notificationId}/read', undefined, { params: { notificationId: id } })) as Notification;
      setState((s) => ({ ...s, items: s.items.map((n) => (n.id === id ? { ...n, read_at: read.read_at } : n)) }));
      if (count !== null) setCount(Math.max(0, count - 1));
      // The button goes away: keep the keyboard on the notice it belonged to.
      if (focusItem) list.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`)?.focus();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) void refresh();
      setMarkError(userMessage(error));
    } finally {
      setMarking(null);
    }
  };

  return (
    <>
      <h1>Notifications</h1>
      {count !== null && state.loaded ? <p role="status" className="muted">{count === 0 ? 'No unread notifications.' : `${count} unread.`}</p> : null}
      {state.loading && !state.loaded ? <p role="status" className="muted">Loading notifications…</p> : null}
      {state.error ? (
        <>
          <Notice tone="error">{state.error}</Notice>
          <Button variant="secondary" onClick={() => void load(state.items.length ? (state.next ?? undefined) : undefined)}>Try again</Button>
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
          const href = notificationHref(n, isDoctor);
          const unread = !n.read_at;
          return (
            <li key={n.id} data-id={n.id} tabIndex={-1} className="directory-card">
              <h2>{n.title}</h2>
              {unread ? <p className="badge">Unread</p> : null}
              <p>{n.body}</p>
              <p className="muted small">{formatWhen(n.created_at)}</p>
              <div className="actions">
                {href ? (
                  <Link href={href} onClick={() => { if (unread) void markRead(n.id, false); }} aria-label={`View appointment: ${n.title}`}>View appointment</Link>
                ) : null}
                {unread ? (
                  <Button variant="secondary" loading={marking === n.id} onClick={() => void markRead(n.id, true)} aria-label={`Mark as read: ${n.title}`}>Mark as read</Button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      {state.next && !state.error ? <Button variant="secondary" loading={state.loading} onClick={() => void load(state.next ?? undefined)}>Show more</Button> : null}
    </>
  );
}
