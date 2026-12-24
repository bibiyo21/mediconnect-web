import type { components, paths } from '@mediconnect/api-types';

/**
 * Doctor search (increment 3.6): GET /search/doctors and GET /search/specialties.
 * Used by the server for the first page and by the browser while typing.
 * Results are advisory; booking revalidates against PostgreSQL in later phases (§11.6).
 */
export type DoctorResult = components['schemas']['DoctorSearchResultResource'];
export type SpecialtySuggestion = components['schemas']['SpecialtySuggestionResource'];
export type HmoSuggestion = components['schemas']['HmoSuggestionResource'];
type DoctorQuery = NonNullable<paths['/search/doctors']['get']['parameters']['query']>;

export type Mode = '' | 'IN_PERSON' | 'ONLINE';
export type Coords = { lat: number; lng: number };

/** Time of day for open times (4.11), Philippine time. */
export type TimeOfDay = '' | 'morning' | 'afternoon' | 'evening';
export type Sort = '' | 'next_available';

export interface SearchFilters {
  q: string;
  city: string;
  mode: Mode;
  specialty: string;
  subspecialty: string;
  /** YYYY-MM-DD, Philippine date, today .. today + 29 days; '' for any day. */
  date: string;
  time: TimeOfDay;
  sort: Sort;
  /** Id of an HMO; only doctors with a checked acceptance of it. '' for any. */
  hmo: string;
}

export interface SearchPage {
  doctors: DoctorResult[];
  found: number;
  nextCursor: string | null;
  degraded: boolean;
  /** The API refused the date or time filter (422), so these results are for any day and time. */
  availabilityIgnored?: boolean;
}

/** Radius for "near me" (D-43). */
export const NEAR_ME_RADIUS_KM = 25;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const emptyFilters: SearchFilters = { q: '', city: '', mode: '', specialty: '', subspecialty: '', date: '', time: '', sort: '', hmo: '' };

/** The time-of-day choices and the window each sends (an open time starting at or after `from`, before `to`). */
export const TIMES_OF_DAY: { value: Exclude<TimeOfDay, ''>; label: string; short: string; from: string; to: string }[] = [
  { value: 'morning', label: 'Morning (6 AM to 12 noon)', short: 'morning, 6 AM to 12 noon', from: '06:00', to: '12:00' },
  { value: 'afternoon', label: 'Afternoon (12 noon to 5 PM)', short: 'afternoon, 12 noon to 5 PM', from: '12:00', to: '17:00' },
  { value: 'evening', label: 'Evening (5 PM to 9 PM)', short: 'evening, 5 PM to 9 PM', from: '17:00', to: '21:00' },
];

/**
 * How many days ahead open times can be searched (the API accepts today .. today + 29).
 * Coupled to the backend config `search.availability_days` (env SEARCH_AVAILABILITY_DAYS,
 * backend/config/search.php, used by SearchDoctorsRequest): change both together. If the
 * backend is shortened without this, a refused date is reported as ignored (see searchDoctors).
 */
export const AVAILABILITY_DAYS = 30;

const DAY_MS = 86400 * 1000;
/** Today's date in the Philippines (UTC+8, no daylight saving), YYYY-MM-DD. */
export const manilaToday = (now: Date = new Date()) => new Date(now.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
/** The last date the API accepts for open times. */
export const lastAvailabilityDate = (today: string) => new Date(Date.parse(`${today}T00:00:00Z`) + (AVAILABILITY_DAYS - 1) * DAY_MS).toISOString().slice(0, 10);

/**
 * A real calendar date within today .. today + 29, or '' for anything else. `today` is the
 * Philippine date the server rendered with, so browser and server agree whatever the device clock says.
 */
export function validDate(value: string, today: string = manilaToday()): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
  const at = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== value) return ''; // rejects 2026-02-31
  return value >= today && value <= lastAvailabilityDate(today) ? value : '';
}

const isTime = (v: string): v is Exclude<TimeOfDay, ''> => TIMES_OF_DAY.some((t) => t.value === v);

const one = (v: string | string[] | null | undefined) => ((Array.isArray(v) ? v[0] : v) ?? '').trim();

/** Filters from a page URL. Coordinates are never read from or written to the URL. */
export function filtersFromParams(params: Record<string, string | string[] | undefined>, today: string = manilaToday()): SearchFilters {
  const mode = one(params.mode);
  const time = one(params.time);
  return {
    q: one(params.q).slice(0, 100),
    city: one(params.city),
    mode: mode === 'IN_PERSON' || mode === 'ONLINE' ? mode : '',
    specialty: one(params.specialty),
    subspecialty: one(params.subspecialty),
    // Unknown or out-of-range values fall back to "any", never an error.
    date: validDate(one(params.date), today),
    time: isTime(time) ? time : '',
    sort: one(params.sort) === 'next_available' ? 'next_available' : '',
    hmo: UUID.test(one(params.hmo)) ? one(params.hmo) : '',
  };
}

/** URLSearchParams as the record filtersFromParams reads, keeping every value so the first wins, as on the server. */
export function paramsRecord(params: URLSearchParams): Record<string, string[]> {
  const record: Record<string, string[]> = {};
  for (const key of new Set(params.keys())) record[key] = params.getAll(key);
  return record;
}

/** The shareable page URL for a set of filters (no coordinates, no cursor). */
export function pageUrl(filters: SearchFilters): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(filters)) if (v) params.set(k, v);
  const query = params.toString();
  return query ? `/search?${query}` : '/search';
}

/** The API query: blank values left out; coordinates only when the patient chose "near me". */
export function apiQuery(filters: SearchFilters, options: { cursor?: string; coords?: Coords | null; today?: string } = {}): DoctorQuery {
  const query: DoctorQuery = {};
  if (filters.q) query.q = filters.q.slice(0, 100);
  if (filters.city.length >= 2) query.city = filters.city;
  if (filters.hmo) query.hmo_id = filters.hmo;
  if (filters.mode) query.consultation_type = filters.mode;
  if (filters.specialty) query.specialty = filters.specialty;
  if (filters.specialty && filters.subspecialty) query.subspecialty = filters.subspecialty;
  if (options.coords) {
    query.lat = Number(options.coords.lat.toFixed(3));
    query.lng = Number(options.coords.lng.toFixed(3));
    query.radius_km = NEAR_ME_RADIUS_KM;
    query.sort = 'distance';
  }
  // Open times (4.11). A time of day alone means any day in the next 30; a date is checked again here
  // because a date typed into the field can fall outside the range the field suggests.
  const date = validDate(filters.date, options.today);
  if (date) query.available_date = date;
  const slot = TIMES_OF_DAY.find((t) => t.value === filters.time);
  if (slot) {
    query.available_time_from = slot.from;
    query.available_time_to = slot.to;
  }
  // An explicit "Soonest available" wins over "near me", which otherwise sorts nearest first.
  if (filters.sort === 'next_available') query.sort = 'next_available';
  if (options.cursor) query.cursor = options.cursor;
  return query;
}

/**
 * How long a read may take before the patient is told it failed. The server reads
 * a nearby API; the browser may be on a slow mobile connection, so it waits longer.
 */
export const SERVER_READ_LIMIT_MS = 5000;
export const BROWSER_SEARCH_LIMIT_MS = 10_000;

export class SearchFailed extends Error {
  constructor(readonly status: number) {
    super(`Search answered ${status}.`);
  }
}

function url(base: string, path: string, query: Record<string, string | number | boolean | null | undefined>): URL {
  const u = new URL(base.replace(/\/$/, '') + path);
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
  return u;
}

async function getJson(target: URL, init: RequestInit): Promise<{ data: unknown; meta: unknown }> {
  let response: Response;
  try {
    response = await fetch(target, { ...init, headers: { Accept: 'application/json' }, credentials: 'omit' });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new SearchFailed(0);
  }
  if (!response.ok) throw new SearchFailed(response.status);
  return (await response.json()) as { data: unknown; meta: unknown };
}

/** meta is typed loosely by the generator (`string | {...}`); read only what we need. */
function readMeta(meta: unknown): Omit<SearchPage, 'doctors'> {
  const m = typeof meta === 'object' && meta !== null ? (meta as Record<string, unknown>) : {};
  return { found: Number(m.found ?? 0) || 0, nextCursor: typeof m.next_cursor === 'string' ? m.next_cursor : null, degraded: m.degraded === true };
}

/**
 * A signal that ends a browser search after the limit, or when the caller cancels it.
 * Not AbortSignal.any: older phone browsers lack it.
 */
async function withBrowserLimit<T>(outer: AbortSignal | undefined, task: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const cancel = () => controller.abort(outer?.reason);
  if (outer?.aborted) cancel();
  else outer?.addEventListener('abort', cancel);
  const timer = setTimeout(() => controller.abort(new DOMException('The search took too long.', 'TimeoutError')), BROWSER_SEARCH_LIMIT_MS);
  try {
    return await task(controller.signal);
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', cancel);
  }
}

export async function searchDoctors(base: string, filters: SearchFilters, options: SearchOptions = {}): Promise<SearchPage> {
  if (options.server) return readSearch(base, filters, options, AbortSignal.timeout(SERVER_READ_LIMIT_MS));
  return withBrowserLimit(options.signal, (signal) => readSearch(base, filters, options, signal));
}

type SearchOptions = { cursor?: string; coords?: Coords | null; signal?: AbortSignal; server?: boolean; today?: string };

/** One time limit covers the whole read, the second request after a refused date included. */
async function readSearch(base: string, filters: SearchFilters, options: SearchOptions, signal: AbortSignal): Promise<SearchPage> {
  // Free-text queries are not cached by Next on the server: the keys are unbounded (the API caches in Redis).
  const init = { signal, ...(options.server ? { cache: 'no-store' as const } : {}) };
  const query = apiQuery(filters, options);
  try {
    const body = await getJson(url(base, '/search/doctors', query), init);
    return { doctors: (body.data as DoctorResult[]) ?? [], ...readMeta(body.meta) };
  } catch (e) {
    // The API refused the open-time filter (for example its date range changed): search without it and say so.
    const { available_date, available_time_from, available_time_to, ...rest } = query;
    const hadAvailability = available_date !== undefined || available_time_from !== undefined || available_time_to !== undefined;
    if (!(e instanceof SearchFailed && e.status === 422 && hadAvailability)) throw e;
    const body = await getJson(url(base, '/search/doctors', rest), init);
    return { doctors: (body.data as DoctorResult[]) ?? [], ...readMeta(body.meta), availabilityIgnored: true };
  }
}

export const AVAILABILITY_IGNORED_NOTICE = 'We could not use the date or time of day for this search, so these results are for any day and time.';

/** The inline error for a date outside the searchable range. */
export const dateRangeError = (today: string) => `Choose a date from today to ${formatDay(lastAvailabilityDate(today))}.`;

export async function suggestSpecialties(base: string, q: string, signal?: AbortSignal): Promise<SpecialtySuggestion[]> {
  const body = await withBrowserLimit(signal, (limited) => getJson(url(base, '/search/specialties', { q: q.trim(), limit: 6 }), { signal: limited }));
  return (body.data as SpecialtySuggestion[]) ?? [];
}

/** Verified organizations only, matched on names and aliases. An empty `q` lists them by name. */
export async function suggestHmos(base: string, q: string, signal?: AbortSignal): Promise<HmoSuggestion[]> {
  const body = await withBrowserLimit(signal, (limited) => getJson(url(base, '/search/hmos', { q: q.trim(), limit: 20 }), { signal: limited }));
  return (body.data as HmoSuggestion[]) ?? [];
}

export const suggestionLabel = (s: SpecialtySuggestion) => (s.kind === 'SUBSPECIALTY' && s.parent_name ? `${s.name} (${s.parent_name})` : s.name);

/** What the patient sees when a search fails: never raw server detail. */
export function failureMessage(error: unknown): string {
  if (error instanceof SearchFailed && error.status === 429) return 'You searched very quickly. Wait a moment, then try again.';
  if (error instanceof SearchFailed && error.status === 0) return 'We could not reach MediConnect. Check your connection and try again.';
  return 'Search is not working right now. Please try again in a moment.';
}

export const DEGRADED_NOTICE = 'Search is running in a simpler mode right now, so results may be less complete. Check spelling, or try again in a few minutes.';

/**
 * Runs one request at a time: starting a new one aborts the one before, so a
 * slow, stale answer can never replace a newer one.
 */
export function latestOnly() {
  let current: AbortController | null = null;
  return {
    run<T>(task: (signal: AbortSignal) => Promise<T>): Promise<T> {
      current?.abort();
      const controller = new AbortController();
      current = controller;
      return task(controller.signal);
    },
    cancel() {
      current?.abort();
      current = null;
    },
  };
}

export const isAbort = (e: unknown) => (e as Error | undefined)?.name === 'AbortError';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const manilaDate = manilaToday;

/** "Mon 30 Nov" for a YYYY-MM-DD date. */
export function formatDay(date: string): string {
  const at = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(at.getTime())) return date;
  return `${WEEKDAYS[at.getUTCDay()]} ${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]}`;
}

/**
 * The next open time in Philippine time (4.10): "Today, 2:30 PM", "Tomorrow,
 * 9:00 AM" or "Mon 30 Nov, 9:00 AM". Advisory: the clinic confirms every
 * booking. Null stays null; nothing is invented.
 */
export function formatNextOpen(iso: string | null | undefined, now: Date = new Date()): string | null {
  if (!iso) return null;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  const manila = new Date(at.getTime() + 8 * 3600 * 1000);
  const h = manila.getUTCHours();
  const time = `${h % 12 === 0 ? 12 : h % 12}:${String(manila.getUTCMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
  const day = manilaDate(at);
  if (day === manilaDate(now)) return `Today, ${time}`;
  if (day === manilaDate(new Date(now.getTime() + 86400 * 1000))) return `Tomorrow, ${time}`;
  return `${WEEKDAYS[manila.getUTCDay()]} ${manila.getUTCDate()} ${MONTHS[manila.getUTCMonth()]}, ${time}`;
}
