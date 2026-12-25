import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDoctorAvailability } from '@/lib/directory';
import type { Schema } from './contract';

const ID = '01a1ed01-0000-7000-8000-00000000d001';
const goodSlot: Schema<'AvailabilitySlotResource'> = { slot_id: 's', starts_at: '2026-11-24T01:00:00Z', ends_at: '2026-11-24T01:20:00Z', local_date: '2026-11-24', timezone: 'Asia/Manila', clinic_location_id: 'l', doctor_service_id: 'd', service_name: 'Consultation', consultation_type: 'IN_PERSON', doctor_service_mode_id: 'm' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('getDoctorAvailability', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let warn: { mock: { calls: unknown[][] }; mockRestore: () => void };
  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {}) as unknown as typeof warn;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    warn.mockRestore();
  });
  const warned = () => warn.mock.calls.map((c) => JSON.parse(String(c[0])) as Record<string, unknown>);

  it('asks for the window, is cached for a minute and has a timeout', async () => {
    fetchMock.mockResolvedValue(json({ success: true, data: [goodSlot] }));
    expect(await getDoctorAvailability(ID, '2026-11-22', '2026-12-05')).toHaveLength(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(new RegExp(`/doctors/${ID}/availability\\?from=2026-11-22&to=2026-12-05$`));
    expect(init.next).toEqual({ revalidate: 60 });
    expect(init.cache).toBeUndefined();
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(warn).not.toHaveBeenCalled();
  });

  it('returns an empty list for an empty answer (a real "none")', async () => {
    fetchMock.mockResolvedValue(json({ success: true, data: [] }));
    expect(await getDoctorAvailability(ID, 'a', 'b')).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('returns null and warns once on a timeout', async () => {
    fetchMock.mockRejectedValue(new DOMException('timed out', 'TimeoutError'));
    expect(await getDoctorAvailability(ID, 'a', 'b')).toBeNull();
    expect(warned()).toEqual([{ event: 'doctor_availability_unavailable', reason: 'timeout', doctor_id: ID }]);
  });

  it('returns null on a network failure', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    expect(await getDoctorAvailability(ID, 'a', 'b')).toBeNull();
    expect(warned()[0]).toMatchObject({ reason: 'network' });
  });

  it('tells a 429 apart from other errors', async () => {
    fetchMock.mockResolvedValueOnce(json({ message: 'Too many' }, 429)).mockResolvedValueOnce(json({}, 500)).mockResolvedValueOnce(json({}, 404));
    for (let i = 0; i < 3; i++) expect(await getDoctorAvailability(ID, 'a', 'b')).toBeNull();
    expect(warned().map((w) => [w.reason, w.status])).toEqual([['rate-limited', 429], ['http-error', 500], ['http-error', 404]]);
  });

  it('returns null for invalid JSON, non-array data, and all-malformed entries', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('<html>', { status: 200 }))
      .mockResolvedValueOnce(json({ success: true, data: { not: 'a list' } }))
      .mockResolvedValueOnce(json({ success: true, data: [{ starts_at: 'nope' }, null] }));
    for (let i = 0; i < 3; i++) expect(await getDoctorAvailability(ID, 'a', 'b')).toBeNull();
    expect(warned().map((w) => w.reason)).toEqual(['bad-body', 'bad-body', 'bad-body']);
  });

  it('keeps the good entries when only some are malformed', async () => {
    fetchMock.mockResolvedValue(json({ success: true, data: [goodSlot, { starts_at: 'nope' }] }));
    expect(await getDoctorAvailability(ID, 'a', 'b')).toHaveLength(1);
  });

  it('never logs the query or URL', async () => {
    fetchMock.mockResolvedValue(json({}, 500));
    await getDoctorAvailability(ID, '2026-11-22', '2026-12-05');
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/2026-11-22|https?:|localhost|from=/);
  });
});
