import type { components } from '@mediconnect/api-types';
import { cache } from 'react';
import { SERVER_READ_LIMIT_MS } from '@/lib/search';
import { readSlots, type AvailabilitySlot } from '@/lib/availability';

/**
 * Server-side reads of the public directory (increment 2.11). Types come from
 * the generated OpenAPI schema (type-only import; the app does not bundle the
 * API client yet). Responses are cached for a minute; booking-critical data is
 * never trusted from here (Phase 4 revalidates against PostgreSQL).
 */
export type PublicDoctor = components['schemas']['PublicDoctorResource'];
export type PublicDoctorDetail = components['schemas']['PublicDoctorDetailResource'];
export type PublicClinicDetail = components['schemas']['PublicClinicDetailResource'];
export type PublicService = components['schemas']['DoctorServiceResource'];
export type PublicClinic = components['schemas']['PublicClinicResource'];
export type AcceptedHmo = components['schemas']['PublicAcceptedHmoResource'];
export type Page = { page: number; per_page: number; total: number; last_page: number };
export type ClinicDoctor = { id: string; display_name: string; professional_title: string | null; primary_specialty: string | null; location_ids: string[] };
export type Specialty = { id: string; name: string; slug: string };

const API_URL = process.env.MEDICONNECT_API_URL ?? process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8000/api/v1';

export class DirectoryUnavailable extends Error {}

type Envelope<T> = { success: boolean; data: T; meta?: Page };

/** GET a public endpoint. Returns null on 404; throws DirectoryUnavailable on anything else, a slow answer included. */
async function get<T>(path: string, query: Record<string, string | number | undefined> = {}): Promise<Envelope<T> | null> {
  const url = new URL(API_URL.replace(/\/$/, '') + path);
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
  return (await read(url.href)) as Envelope<T> | null;
}

/**
 * A fetch with a signal is not de-duplicated by Next, so `cache` keeps one request
 * per page view for the title and the page. It does not keep anything between views.
 */
const read = cache(async (url: string): Promise<unknown> => {
  try {
    const response = await fetch(url, { headers: { Accept: 'application/json' }, next: { revalidate: 60 }, signal: AbortSignal.timeout(SERVER_READ_LIMIT_MS) });
    if (response.status === 404) return null;
    if (!response.ok) throw new DirectoryUnavailable(`The directory answered ${response.status}.`);
    return await response.json();
  } catch (e) {
    if (e instanceof DirectoryUnavailable) throw e;
    throw new DirectoryUnavailable('The directory is unreachable.');
  }
});

export async function listDoctors(filters: { page?: number; city?: string; specialty_id?: string; consultation_type?: string }) {
  const result = await get<PublicDoctor[]>('/doctors', { page: filters.page, 'filter[city]': filters.city, 'filter[specialty_id]': filters.specialty_id, 'filter[consultation_type]': filters.consultation_type });
  return { doctors: result?.data ?? [], meta: result?.meta };
}

export const getDoctor = async (id: string) => (await get<PublicDoctorDetail>(`/doctors/${encodeURIComponent(id)}`))?.data ?? null;
export const getDoctorServices = async (id: string) => (await get<PublicService[]>(`/doctors/${encodeURIComponent(id)}/services`))?.data ?? [];

/** Checked, current acceptances. Optional like the open times: null (any failure) leaves the block out. */
export async function getAcceptedHmos(id: string): Promise<AcceptedHmo[] | null> {
  try {
    const result = await get<AcceptedHmo[]>(`/doctors/${encodeURIComponent(id)}/accepted-hmos`);
    return Array.isArray(result?.data) ? result.data : null;
  } catch {
    console.warn(JSON.stringify({ event: 'doctor_accepted_hmos_unavailable', doctor_id: id }));
    return null;
  }
}

/**
 * Open times for the profile's "Next open time" block (4.11). Optional and advisory: any failure
 * (network, timeout, 429, other non-2xx, bad body) gives null, so the profile renders without the
 * block, and one structured warning is logged (no query, no secrets; the doctor id is public).
 * Cached for a minute like the rest of this file: the API shares one per-IP rate limit across the
 * directory, so an uncached call per page view could starve the directory reads. The caller drops
 * any cached time that has since passed.
 */
export async function getDoctorAvailability(id: string, from: string, to: string): Promise<AvailabilitySlot[] | null> {
  const url = new URL(`${API_URL.replace(/\/$/, '')}/doctors/${encodeURIComponent(id)}/availability`);
  url.searchParams.set('from', from);
  url.searchParams.set('to', to);
  const fail = (reason: 'timeout' | 'network' | 'rate-limited' | 'http-error' | 'bad-body', status?: number) => {
    console.warn(JSON.stringify({ event: 'doctor_availability_unavailable', reason, ...(status ? { status } : {}), doctor_id: id }));
    return null;
  };
  let response: Response;
  try {
    response = await fetch(url, { headers: { Accept: 'application/json' }, next: { revalidate: 60 }, signal: AbortSignal.timeout(3000) });
  } catch (e) {
    return fail((e as Error).name === 'TimeoutError' ? 'timeout' : 'network');
  }
  if (response.status === 429) return fail('rate-limited', 429);
  if (!response.ok) return fail('http-error', response.status);
  let data: unknown;
  try {
    data = ((await response.json()) as { data?: unknown } | null)?.data;
  } catch {
    return fail('bad-body', response.status);
  }
  if (!Array.isArray(data)) return fail('bad-body', response.status);
  const slots = readSlots(data);
  // Entries came back but none is usable: the contract changed, so omit the block rather than say "none".
  if (data.length > 0 && slots.length === 0) return fail('bad-body', response.status);
  return slots;
}

export async function listClinics(filters: { page?: number; city?: string }) {
  const result = await get<PublicClinic[]>('/clinics', { page: filters.page, 'filter[city]': filters.city });
  return { clinics: result?.data ?? [], meta: result?.meta };
}

export const getClinic = async (id: string) => (await get<PublicClinicDetail>(`/clinics/${encodeURIComponent(id)}`))?.data ?? null;
export const getClinicDoctors = async (id: string) => (await get<ClinicDoctor[]>(`/clinics/${encodeURIComponent(id)}/doctors`))?.data ?? [];
export const listSpecialties = async () => (await get<Specialty[]>('/specialties'))?.data ?? [];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: string) => UUID.test(value);

const LANGUAGES: Record<string, string> = { en: 'English', fil: 'Filipino', ceb: 'Cebuano', ilo: 'Ilocano', hil: 'Hiligaynon', zh: 'Chinese', es: 'Spanish' };
export const languageName = (code: string) => LANGUAGES[code] ?? code.toUpperCase();

export const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** One statement of what can be booked, used by the home page and every directory page (CLAUDE.md §32.8). */
export const BOOKING_STATUS =
  "You can book in-person visits from a doctor's profile. A visit that needs online payment is confirmed only after you pay online, and online payment is still being set up and may not work yet. A time that is not paid for is released. If a doctor accepts your HMO you can choose it when you book; the clinic confirms coverage separately.";
