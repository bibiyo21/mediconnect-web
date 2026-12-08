import type { components } from '@mediconnect/api-types';
import { formatNextOpen, manilaToday } from '@/lib/search';

/**
 * "Next open time" on the doctor profile (4.11). Reads the public, advisory
 * GET /doctors/{doctorId}/availability. Times can change until a patient
 * reserves one (on /book/[id]), so the page shows a
 * guide only (CLAUDE.md §32.8).
 */
export type AvailabilitySlot = components['schemas']['AvailabilitySlotResource'];
export type ConsultationType = 'IN_PERSON' | 'ONLINE';

/** How far ahead the profile looks, in days including today (the API allows up to 31). */
export const NEXT_OPEN_DAYS = 14;

const DAY_MS = 86400 * 1000;

/** The `from` and `to` dates (Philippine, inclusive) for the look-ahead window. */
export function nextOpenWindow(now: Date = new Date()): { from: string; to: string } {
  const from = manilaToday(now);
  const to = new Date(Date.parse(`${from}T00:00:00Z`) + (NEXT_OPEN_DAYS - 1) * DAY_MS).toISOString().slice(0, 10);
  return { from, to };
}

/**
 * Keeps only well-formed slots, so a changed or odd response never breaks the page.
 * Note: times are shown in Philippine time (+8 h, see formatNextOpen) and `slot.timezone` is
 * ignored. That is correct while the platform is Philippines-only (CLAUDE.md §1.2); revisit
 * with multi-country support.
 */
export function readSlots(data: unknown): AvailabilitySlot[] {
  if (!Array.isArray(data)) return [];
  return data.filter(
    (s): s is AvailabilitySlot =>
      typeof s === 'object' && s !== null && typeof s.starts_at === 'string' && !Number.isNaN(Date.parse(s.starts_at)) && (s.consultation_type === 'IN_PERSON' || s.consultation_type === 'ONLINE'),
  );
}

/** Listed times still ahead of `now`, earliest first. */
export const openSlots = (data: unknown, now: number = Date.now()) =>
  readSlots(data).filter((s) => Date.parse(s.starts_at) > now).sort((a, b) => a.starts_at.localeCompare(b.starts_at));

/**
 * The earliest slot still ahead of `now` for each consultation type. Does not
 * assume the API sorts its answer. A type with no slot is left out.
 */
export function earliestByType(slots: AvailabilitySlot[], now: Date = new Date()): Partial<Record<ConsultationType, AvailabilitySlot>> {
  const result: Partial<Record<ConsultationType, AvailabilitySlot>> = {};
  for (const slot of slots) {
    if (Date.parse(slot.starts_at) <= now.getTime()) continue;
    const type = slot.consultation_type as ConsultationType;
    const best = result[type];
    if (!best || Date.parse(slot.starts_at) < Date.parse(best.starts_at)) result[type] = slot;
  }
  return result;
}

export interface NextOpenLine {
  type: ConsultationType;
  /** UTC ISO start, for the <time> element. */
  iso: string;
  label: string;
  /** "Tue 24 Nov, 9:00 AM" in Philippine time. */
  when: string;
  /** The place, for in-person times, when the page knows it. */
  where: string | null;
}

/** One line per consultation type that has a time, in-person first. */
export function nextOpenLines(
  slots: AvailabilitySlot[],
  locations: { clinic_location_id: string; clinic_name: string; location_name: string }[],
  now: Date = new Date(),
): NextOpenLine[] {
  const earliest = earliestByType(slots, now);
  const lines: NextOpenLine[] = [];
  for (const [type, label] of [['IN_PERSON', 'In person'], ['ONLINE', 'Online']] as const) {
    const slot = earliest[type];
    const when = slot ? formatNextOpen(slot.starts_at, now) : null;
    if (!slot || !when) continue;
    const place = type === 'IN_PERSON' ? locations.find((l) => l.clinic_location_id === slot.clinic_location_id) : undefined;
    lines.push({ type, label, iso: slot.starts_at, when, where: place ? `${place.clinic_name}, ${place.location_name}` : null });
  }
  return lines;
}

/**
 * The API lists appointment times only (walk-in windows are not exposed), so "none" must not
 * read as "closed" (CLAUDE.md §32.8). "2 weeks" follows NEXT_OPEN_DAYS (14).
 */
export const NEXT_OPEN_NONE = `No appointment times listed for the next ${NEXT_OPEN_DAYS / 7} weeks. The clinic may have other times or walk-ins.`;
export const NEXT_OPEN_GUIDE = 'Philippine time. These times are a guide and can change. A time is yours only once you hold it, and a booking with a fee is not confirmed yet.';
