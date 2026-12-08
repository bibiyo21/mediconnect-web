import { describe, expect, it } from 'vitest';
import { earliestByType, NEXT_OPEN_NONE, nextOpenLines, nextOpenWindow, readSlots, type AvailabilitySlot } from '@/lib/availability';

// 2026-11-22 10:00 in Manila.
const now = new Date('2026-11-22T02:00:00Z');
const slot = (starts_at: string, over: Partial<AvailabilitySlot> = {}): AvailabilitySlot => ({
  slot_id: starts_at, starts_at, ends_at: starts_at, local_date: starts_at.slice(0, 10), timezone: 'Asia/Manila',
  clinic_location_id: 'loc1', doctor_service_id: 's1', service_name: 'Consultation', consultation_type: 'IN_PERSON', doctor_service_mode_id: 'm1', ...over,
});
const places = [{ clinic_location_id: 'loc1', clinic_name: 'Santos Family Clinic', location_name: 'Makati branch' }];

describe('nextOpenWindow', () => {
  it('covers 14 Philippine days including today', () => {
    expect(nextOpenWindow(now)).toEqual({ from: '2026-11-22', to: '2026-12-05' });
  });
  it('uses the Philippine date late in the evening UTC', () => {
    expect(nextOpenWindow(new Date('2026-11-22T17:00:00Z'))).toEqual({ from: '2026-11-23', to: '2026-12-06' });
  });
});

describe('readSlots', () => {
  it('drops malformed entries and non-arrays', () => {
    expect(readSlots(null)).toEqual([]);
    expect(readSlots({})).toEqual([]);
    expect(readSlots([slot('2026-11-24T01:00:00Z'), { starts_at: 'nope', consultation_type: 'ONLINE' }, { starts_at: '2026-11-24T01:00:00Z', consultation_type: 'HOME' }, null])).toHaveLength(1);
  });
});

describe('earliestByType', () => {
  it('picks the earliest per type without relying on order, and ignores times already past', () => {
    const slots = [
      slot('2026-11-27T02:00:00Z'),
      slot('2026-11-24T01:00:00Z'),
      slot('2026-11-22T01:00:00Z'), // 9:00 AM today, already past at 10:00
      slot('2026-11-23T07:00:00Z', { consultation_type: 'ONLINE', clinic_location_id: null }),
    ];
    const result = earliestByType(slots, now);
    expect(result.IN_PERSON?.starts_at).toBe('2026-11-24T01:00:00Z');
    expect(result.ONLINE?.starts_at).toBe('2026-11-23T07:00:00Z');
  });
  it('excludes a time starting exactly now, includes one a second later', () => {
    expect(earliestByType([slot('2026-11-22T02:00:00Z')], now)).toEqual({});
    expect(earliestByType([slot('2026-11-22T02:00:01Z')], now).IN_PERSON).toBeDefined();
  });
  it('leaves a type out when it has no time', () => {
    expect(earliestByType([], now)).toEqual({});
  });
});

describe('nextOpenLines', () => {
  it('formats in Philippine time with the place for in-person times, in-person first', () => {
    const lines = nextOpenLines([slot('2026-11-23T07:00:00Z', { consultation_type: 'ONLINE', clinic_location_id: null }), slot('2026-11-24T01:00:00Z')], places, now);
    expect(lines).toEqual([
      { type: 'IN_PERSON', label: 'In person', iso: '2026-11-24T01:00:00Z', when: 'Tue 24 Nov, 9:00 AM', where: 'Santos Family Clinic, Makati branch' },
      { type: 'ONLINE', label: 'Online', iso: '2026-11-23T07:00:00Z', when: 'Tomorrow, 3:00 PM', where: null },
    ]);
  });
  it('says Today for a later time today and omits the place when the location is unknown', () => {
    const lines = nextOpenLines([slot('2026-11-22T07:00:00Z', { clinic_location_id: 'elsewhere' })], places, now);
    expect(lines).toEqual([{ type: 'IN_PERSON', label: 'In person', iso: '2026-11-22T07:00:00Z', when: 'Today, 3:00 PM', where: null }]);
  });
  it('flips to the next Philippine day at 16:00:00Z', () => {
    const at = (iso: string) => nextOpenLines([slot(iso)], places, now)[0].when;
    expect(at('2026-11-22T15:59:59Z')).toBe('Today, 11:59 PM');
    expect(at('2026-11-22T16:00:00Z')).toBe('Tomorrow, 12:00 AM');
  });
  it('words "none" as appointment times only, so walk-in doctors do not look closed', () => {
    expect(NEXT_OPEN_NONE).toBe('No appointment times listed for the next 2 weeks. The clinic may have other times or walk-ins.');
  });
  it('returns no lines when nothing is open', () => {
    expect(nextOpenLines([], places, now)).toEqual([]);
  });
});
