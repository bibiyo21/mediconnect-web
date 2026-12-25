/**
 * The patient account's API calls, made from the browser. Cookie session + CSRF
 * (docs/authentication.md, D-04): the session cookie is HttpOnly, so no token ever
 * reaches page script or browser storage.
 *
 * Paths and request bodies are checked against the generated schema (type-only import, as
 * lib/directory.ts does). Replace this transport with @mediconnect/api-client once the app
 * depends on it; the CSRF steps below mirror that package.
 */
import type { components, paths } from '@mediconnect/api-types';

export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8000/api/v1').replace(/\/$/, '');

export type Account = components['schemas']['AccountResource'];

type PostPath = { [P in keyof paths]: paths[P] extends { post: object } ? P : never }[keyof paths];
type PostBody<P extends PostPath> = paths[P] extends { post: { requestBody?: { content: { 'application/json': infer B } } } } ? B : never;

/** The envelope's `data` for a successful POST, as the generated schema describes it. */
export type PostData<P extends PostPath> = paths[P] extends { post: { responses: infer R } }
  ? R[keyof R & (200 | 201 | 202)] extends { content: { 'application/json': { data: infer D } } }
    ? D
    : unknown
  : never;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly errors: Record<string, string[]> = {},
    /** The envelope's `code` (SLOT_UNAVAILABLE, ...) and finer `reason_code`. */
    readonly code?: string,
    readonly reasonCode?: string,
    /** The answer was the API's own envelope, not a firewall's or a proxy's page. */
    readonly fromApi = false,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Only the API's own 404 with code NOT_FOUND means "there is none". A proxy's or another 404 says nothing. */
export const isNotFound = (error: unknown) => error instanceof ApiError && error.status === 404 && error.fromApi && error.code === 'NOT_FOUND';

/**
 * The sign-in number: it goes up on every sign-in, sign-out and account change (lib/session.tsx calls
 * `startSignIn`). Nothing sent or answered under an earlier number reaches the app: a write compares it after
 * its CSRF request, every answer is compared again, and requests still open are aborted.
 */
let signIn = 0;
const open = new Set<AbortController>();

export const signInNumber = () => signIn;

export function startSignIn(): void {
  signIn += 1;
  open.forEach((c) => c.abort());
  open.clear();
}

let attempt: AbortController | null = null;

/**
 * One press of Sign in, Verify or Create account: the most recent press wins. The signal of the press before it is
 * aborted, so its answer, and its cookie, never arrive, whether the newer press is then accepted or refused.
 */
export function newAttempt(): AbortSignal {
  attempt?.abort();
  attempt = new AbortController();
  return attempt.signal;
}

export class SignInChanged extends Error {
  constructor() {
    super('Who is signed in changed, so this was stopped.');
    this.name = 'SignInChanged';
  }
}

/** Writes that have not left yet: a change of person now means they are dropped (review-6w10 m-3). */
let unsent = 0;
export const writesUnsent = () => unsent;

const stillSignIn = (number: number) => {
  if (number !== signIn) throw new SignInChanged();
};

/** What lib/session.tsx knows about who is signed in here. */
export interface SessionCheck {
  /** The last confirmed account, sent as X-Account-Id: a safety check, never a sign-in. Null: leave it out. */
  account: () => string | null;
  /** Nothing when the request may go now; a write waits for a running session check, any request for the cover. */
  confirm: (write: boolean, signal?: AbortSignal) => Promise<void> | undefined;
  /** The server says another account is signed in (409 ACCOUNT_CHANGED). */
  changed: (refusedWrite?: boolean) => void;
}

let session: SessionCheck | null = null;
export const setSessionCheck = (check: SessionCheck | null) => {
  session = check;
};

/** The check failed, so nothing was sent. Not an unknown outcome: the request never left. */
export const notConfirmed = () => new ApiError(0, 'We could not confirm who is signed in, so nothing was sent. Check your connection and try again.', {}, 'SESSION_UNCONFIRMED');

/**
 * For the page that takes over when the whole site fails (app/global-error.tsx). The session provider is gone with
 * the rest, so nobody is watching who is signed in: whatever was on its way is dropped, and no write leaves until a
 * provider is back. Without this a waiting write would go out naming no account (lib/session.tsx removes its check).
 */
export function stopWrites(): void {
  startSignIn();
  setSessionCheck({ account: () => null, confirm: (write) => (write ? Promise.reject(notConfirmed()) : undefined), changed: () => {} });
}

/** How far the server's clock is ahead of this device's, from the last answer that carried its `Date`. */
let skew = 0;
export const clockSkew = () => skew;
/** Deadlines are the server's, so they are judged by its clock: a device clock can be hours wrong. */
export const serverNow = () => new Date(Date.now() + skew);

type Envelope<T> = { data?: T; meta?: { next_cursor?: string | null; unread_count?: number; last_page?: number }; message?: string; errors?: Record<string, string[]>; code?: string; reason_code?: string };

/** Returns the envelope; throws ApiError for any refusal. Network failures reject as they are. */
interface Send {
  /** The request is about to leave: before this, nothing reached the server. */
  onSend?: () => void;
  /** "Sign out of this browser": means whatever session the browser holds, so it names no account and waits for no check. */
  anySession?: boolean;
}

async function request<T>(url: string, init: RequestInit, { onSend, anySession }: Send = {}): Promise<Envelope<T>> {
  const number = signIn;
  // Its own controller, aborted by `startSignIn` and by the caller's signal (no AbortSignal.any: Safari before 17.4).
  const controller = new AbortController();
  const stop = () => controller.abort(init.signal?.reason);
  if (init.signal?.aborted) stop();
  init.signal?.addEventListener('abort', stop);
  open.add(controller);
  let response: Response;
  let body: Envelope<T> | null;
  try {
    const path = new URL(url).pathname;
    // Not on the check itself (it must be able to learn who is signed in) or the CSRF cookie.
    // Nor on the deletion lookup: it is asked after the server has already signed the person out.
    const exempt = path.endsWith('/auth/me') || path.endsWith('/sanctum/csrf-cookie') || path.endsWith('/auth/account/deletion-status');
    let headers = init.headers as Record<string, string> | undefined;
    // Only a sign-out may go without naming the account, whatever a caller passes (review-6w11 n-6).
    if (!exempt && !(anySession && path.endsWith('/auth/logout')) && session) {
      // Signing out is never held back: the header already stops it from ending somebody else's session.
      const wait = session.confirm((init.method ?? 'GET') !== 'GET' && !path.endsWith('/auth/logout'), controller.signal);
      if (wait) await wait;
      stillSignIn(number);
      const account = session.account();
      if (account) headers = { ...headers, 'X-Account-Id': account };
    }
    onSend?.();
    response = await fetch(url, { ...init, headers, signal: controller.signal, credentials: 'include', cache: 'no-store' });
    const at = Date.parse(response.headers.get('Date') ?? '');
    if (!Number.isNaN(at)) skew = at - Date.now();
    body = (await response.json().catch((error) => {
      // Cut off by a time limit or a sign-in change is not an empty answer.
      if (controller.signal.aborted) throw error;
      return null;
    })) as Envelope<T> | null;
  } catch (error) {
    stillSignIn(number);
    throw error;
  } finally {
    open.delete(controller);
    init.signal?.removeEventListener('abort', stop);
  }
  stillSignIn(number);
  if (response.status === 409 && body?.code === 'ACCOUNT_CHANGED') {
    session?.changed((init.method ?? 'GET') !== 'GET');
    throw new SignInChanged();
  }
  if (!response.ok) throw new ApiError(response.status, body?.message ?? 'The request failed.', body?.errors, body?.code, body?.reason_code, (body as { success?: boolean } | null)?.success === false);
  return body ?? {};
}

export function fetchAccount(signal?: AbortSignal): Promise<Account> {
  return get('/auth/me', { signal }) as Promise<Account>;
}

type GetPath = { [P in keyof paths]: paths[P] extends { get: object } ? P : never }[keyof paths];
type DeletePath = { [P in keyof paths]: paths[P] extends { delete: object } ? P : never }[keyof paths];

/** The envelope's `data` for a successful GET, as the generated schema describes it. */
export type GetData<P extends GetPath> = paths[P] extends { get: { responses: { 200: { content: { 'application/json': { data: infer D } } } } } } ? D : unknown;

export interface CallOptions {
  /** Values for `{name}` parts of the path. */
  params?: Record<string, string>;
  query?: Record<string, string | undefined>;
  /** Same key to retry the same request, a new one for a new request (lib/appointments.ts). */
  idempotencyKey?: string;
  /** Aborts the request: a time limit, or a newer request that replaces it. */
  signal?: AbortSignal;
  /** A write only: see `Send`. */
  onSend?: () => void;
  anySession?: boolean;
}

function urlFor(path: string, { params = {}, query = {} }: CallOptions): string {
  const filled = path.replace(/\{(\w+)\}/g, (_, name: string) => {
    if (!params[name]) throw new Error(`Missing path parameter: ${name}`);
    return encodeURIComponent(params[name]);
  });
  const search = new URLSearchParams(Object.entries(query).filter((e): e is [string, string] => Boolean(e[1]))).toString();
  return `${API_URL}${filled}${search ? `?${search}` : ''}`;
}

const readInit: RequestInit = { headers: { Accept: 'application/json' } };

export async function get<P extends GetPath>(path: P, options: CallOptions = {}): Promise<GetData<P>> {
  return (await request<GetData<P>>(urlFor(path, options), { ...readInit, signal: options.signal })).data as GetData<P>;
}

/** A cursor-paginated GET: the page and the cursor for the next one. */
export async function getPage<P extends GetPath>(path: P, options: CallOptions = {}): Promise<{ data: GetData<P>; nextCursor: string | null; /** Notification pages only. Null: the server did not say, which is not the same as none. */ unreadCount: number | null; /** Numbered pages only. */ lastPage: number | null }> {
  const body = await request<GetData<P>>(urlFor(path, options), { ...readInit, signal: options.signal });
  return { data: body.data as GetData<P>, nextCursor: body.meta?.next_cursor ?? null, unreadCount: body.meta?.unread_count ?? null, lastPage: body.meta?.last_page ?? null };
}

/** A state-changing call: fetches Sanctum's CSRF cookie first, then echoes it back in X-XSRF-TOKEN. */
async function write<T>(method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body: unknown, { idempotencyKey, signal, onSend, anySession }: CallOptions = {}): Promise<Envelope<T>> {
  const number = signIn;
  let waiting = true;
  const left = () => {
    if (waiting) unsent -= 1;
    waiting = false;
  };
  unsent += 1;
  try {
    await request(new URL('/sanctum/csrf-cookie', API_URL).toString(), { signal });
    // The CSRF cookie belongs to whoever is signed in now, so it cannot stop an earlier person's form.
    stillSignIn(number);
    const token = document.cookie.split('; ').find((c) => c.startsWith('XSRF-TOKEN='));
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (token) headers['X-XSRF-TOKEN'] = decodeURIComponent(token.slice('XSRF-TOKEN='.length));
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    return await request<T>(url, { method, headers, signal, body: body === undefined ? undefined : JSON.stringify(body) }, { anySession, onSend: () => { left(); onSend?.(); } });
  } finally {
    left();
  }
}

export function post<P extends PostPath>(path: P, body?: PostBody<P>, options: CallOptions = {}): Promise<PostData<P>> {
  return write<PostData<P>>('POST', urlFor(path, options), body, options).then((r) => r.data as PostData<P>);
}

/** A notification POST whose answer also carries how many are still unread (null: the server did not say). */
export async function postNotification<P extends PostPath>(path: P, body?: PostBody<P>, options: CallOptions = {}): Promise<{ data: PostData<P>; unreadCount: number | null }> {
  const result = await write<PostData<P>>('POST', urlFor(path, options), body, { signal: options.signal });
  return { data: result.data as PostData<P>, unreadCount: result.meta?.unread_count ?? null };
}

type PatchPath = { [P in keyof paths]: paths[P] extends { patch: object } ? P : never }[keyof paths];
type PatchBody<P extends PatchPath> = paths[P] extends { patch: { requestBody?: { content: { 'application/json': infer B } } } } ? B : never;

export function patch<P extends PatchPath>(path: P, body: PatchBody<P>, options: CallOptions = {}): Promise<unknown> {
  return write('PATCH', urlFor(path, options), body, { signal: options.signal }).then((r) => r.data);
}

type PutPath = { [P in keyof paths]: paths[P] extends { put: object } ? P : never }[keyof paths];
type PutBody<P extends PutPath> = paths[P] extends { put: { requestBody?: { content: { 'application/json': infer B } } } } ? B : never;

export function put<P extends PutPath>(path: P, body: PutBody<P>, options: CallOptions = {}): Promise<unknown> {
  return write('PUT', urlFor(path, options), body, { signal: options.signal }).then((r) => r.data);
}

export function del<P extends DeletePath>(path: P, options: CallOptions = {}): Promise<unknown> {
  return write('DELETE', urlFor(path, options), undefined, { signal: options.signal }).then((r) => r.data);
}

/** A message that is safe to show: never server internals. */
export function userMessage(error: unknown): string {
  if (error instanceof SignInChanged) return error.message;
  if (error instanceof ApiError) {
    if (error.status >= 500) return 'Something went wrong on our side. Please try again.';
    if (error.status === 429) return 'Too many attempts. Please wait a few minutes and try again.';
    if (error.status === 419) return 'Our security check did not pass, so your request was not accepted. Reload the page and try again. If it keeps happening, your browser may be blocking cookies, or the fault is on our side.';
    return Object.values(error.errors)[0]?.[0] ?? error.message;
  }
  return 'We could not reach MediConnect. Check your connection and try again.';
}

/** The server's 422 messages, keyed by the form field that should show them. */
export function serverFieldErrors(error: unknown, fields: Record<string, string>): Record<string, string> {
  if (!(error instanceof ApiError)) return {};
  const out: Record<string, string> = {};
  for (const [key, messages] of Object.entries(error.errors)) {
    const field = fields[key];
    if (field && messages[0]) out[field] = messages[0];
  }
  return out;
}
