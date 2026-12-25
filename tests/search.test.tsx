import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DoctorSearch } from '@/components/DoctorSearch';
import { apiQuery, dateRangeError, emptyFilters, filtersFromParams, formatDay, formatNextOpen, lastAvailabilityDate, latestOnly, manilaToday, pageUrl, paramsRecord, searchDoctors, validDate } from '@/lib/search';

describe('latestOnly', () => {
  it('aborts the request before when a new one starts', async () => {
    const runner = latestOnly();
    const signals: AbortSignal[] = [];
    void runner.run(async (s) => signals.push(s));
    void runner.run(async (s) => signals.push(s));
    expect(signals.map((s) => s.aborted)).toEqual([true, false]);
    runner.cancel();
    expect(signals[1].aborted).toBe(true);
  });
});

describe('search query and URL', () => {
  it('reads only known filters from the URL and never coordinates', () => {
    const f = filtersFromParams({ q: '  pedia ', mode: 'TELEPATHY', lat: '14.5', city: 'Makati' });
    expect(f).toEqual({ ...emptyFilters, q: 'pedia', city: 'Makati' });
    expect(pageUrl(f)).toBe('/search?q=pedia&city=Makati');
  });

  it('sends coordinates only for "near me", rounded to about 100 m', () => {
    expect(apiQuery({ ...emptyFilters, subspecialty: 'orphan' })).toEqual({}); // a subspecialty needs its specialty
    expect(apiQuery(emptyFilters, { coords: { lat: 14.55471, lng: 121.02441 } })).toEqual({ lat: 14.555, lng: 121.024, radius_km: 25, sort: 'distance' });
  });
});

import type { Data } from './contract';
const page = { doctors: [], found: 0, nextCursor: null, degraded: false };
const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

describe('DoctorSearch', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    vi.useFakeTimers();
    fetchMock = vi.fn(async () => reply({ success: true, data: [], meta: { found: 0, next_cursor: null, degraded: false } }));
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const urls = () => fetchMock.mock.calls.map(([u]) => new URL(String(u))).filter((u) => u.pathname.endsWith('/search/doctors'));

  it('does not repeat the server-rendered search, then sends one request per pause in typing', async () => {
    render(<DoctorSearch apiUrl="https://api.test/api/v1" specialties={[]} initialFilters={emptyFilters} initialPage={page} />);
    expect(urls()).toEqual([]);
    const field = screen.getByRole('combobox', { name: 'Search' });
    for (const value of ['r', 're', 'rey', 'reyes']) {
      fireEvent.change(field, { target: { value } });
      await act(async () => vi.advanceTimersByTime(100));
    }
    await act(async () => vi.advanceTimersByTime(300));
    expect(urls().map((u) => u.searchParams.get('q'))).toEqual(['reyes']);
  });

  it('uses the location only after the patient asks, keeps it out of the URL, and stops on request', async () => {
    const getCurrentPosition = vi.fn((ok: PositionCallback) => ok({ coords: { latitude: 14.55471, longitude: 121.02441 } } as GeolocationPosition));
    vi.stubGlobal('navigator', { ...navigator, geolocation: { getCurrentPosition } });
    render(<DoctorSearch apiUrl="https://api.test/api/v1" specialties={[]} initialFilters={emptyFilters} initialPage={page} />);
    expect(getCurrentPosition).not.toHaveBeenCalled();

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Doctors near me' })));
    const near = urls().at(-1)!;
    expect([near.searchParams.get('lat'), near.searchParams.get('lng'), near.searchParams.get('sort')]).toEqual(['14.555', '121.024', 'distance']);
    expect(window.location.href).not.toContain('14.5');
    expect(screen.getByText(/is not saved/)).toBeTruthy();

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Stop using my location' })));
    expect(urls().at(-1)!.searchParams.has('lat')).toBe(false);
  });

  it('sends a time of day as an open-time window, puts it in the URL, and clears it (4.11)', async () => {
    render(<DoctorSearch apiUrl="https://api.test/api/v1" specialties={[]} initialFilters={emptyFilters} initialPage={page} today="2026-11-22" />);
    expect(screen.getByLabelText('Date').getAttribute('min')).toBe('2026-11-22');
    expect(screen.getByLabelText('Date').getAttribute('max')).toBe('2026-12-21');
    await act(async () => fireEvent.change(screen.getByLabelText('Time of day'), { target: { value: 'morning' } }));
    const sent = urls().at(-1)!;
    expect([sent.searchParams.get('available_time_from'), sent.searchParams.get('available_time_to'), sent.searchParams.has('available_date')]).toEqual(['06:00', '12:00', false]);
    expect(window.location.search).toBe('?time=morning');
    expect(screen.getByText(/No doctors have open times that match/)).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Clear date and time' })));
    expect(urls().at(-1)!.searchParams.has('available_time_from')).toBe(false);
    expect(window.location.search).toBe('');
  });

  it('keeps a date outside the range out of the filters, the URL and the API, and says why (4.11)', async () => {
    render(<DoctorSearch apiUrl="https://api.test/api/v1" specialties={[]} initialFilters={emptyFilters} initialPage={page} today="2026-11-22" />);
    const field = screen.getByLabelText('Date');
    await act(async () => fireEvent.change(field, { target: { value: '2027-01-15' } }));
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Choose a date from today to Mon 21 Dec.').id).toBe('search-date-error');
    expect(field.getAttribute('aria-describedby')).toContain('search-date-error');
    expect(screen.queryByText(/^Open times:/)).toBeNull();
    expect(window.location.search).toBe('');
    expect(urls().some((u) => u.searchParams.has('available_date'))).toBe(false);
    await act(async () => fireEvent.change(field, { target: { value: '2026-11-30' } }));
    expect(field.getAttribute('aria-invalid')).toBeNull();
    expect(urls().at(-1)!.searchParams.get('available_date')).toBe('2026-11-30');
    expect(screen.getByText('Open times: Mon 30 Nov')).toBeTruthy();
  });
});

describe('formatNextOpen (4.10)', () => {
  // 23:30 in Manila is 15:30 UTC: "today" follows Manila.
  const now = new Date('2026-11-22T15:30:00Z');
  it('formats in Philippine time and never invents a time', () => {
    expect(formatNextOpen('2026-11-22T15:45:00Z', now)).toBe('Today, 11:45 PM');
    expect(formatNextOpen('2026-11-23T01:00:00Z', now)).toBe('Tomorrow, 9:00 AM');
    expect(formatNextOpen('2026-11-30T06:30:00Z', now)).toBe('Mon 30 Nov, 2:30 PM');
    expect(formatNextOpen(null, now)).toBeNull();
    expect(formatNextOpen('soon', now)).toBeNull();
  });
});

describe('open-time filters (4.11)', () => {
  // 23:30 on 22 Nov in Manila is 15:30Z: "today" is the Manila date, not the UTC one.
  const now = new Date('2026-11-22T15:30:00Z');
  const today = manilaToday(now);

  it('accepts only real dates from today to today + 29, Philippine time', () => {
    expect(today).toBe('2026-11-22');
    expect(manilaToday(new Date('2026-11-22T16:30:00Z'))).toBe('2026-11-23');
    expect(lastAvailabilityDate('2026-11-22')).toBe('2026-12-21');
    expect(validDate('2026-11-22', today)).toBe('2026-11-22');
    expect(validDate('2026-12-21', today)).toBe('2026-12-21'); // today + 29
    expect(validDate('2026-12-22', today)).toBe(''); // today + 30: the API refuses it
    expect(validDate('2026-11-21', today)).toBe(''); // yesterday
    expect(validDate('2026-02-31', '2026-02-10')).toBe(''); // not a real date
    expect(validDate('22/11/2026', today)).toBe('');
    expect(validDate('', today)).toBe('');
  });

  it('reads date, time of day and sort from the URL, and drops anything unknown', () => {
    const f = filtersFromParams({ date: '2026-11-25', time: 'morning', sort: 'next_available' }, today);
    expect(f).toEqual({ ...emptyFilters, date: '2026-11-25', time: 'morning', sort: 'next_available' });
    expect(pageUrl(f)).toBe('/search?date=2026-11-25&time=morning&sort=next_available');
    expect(filtersFromParams({ date: '2027-01-30', time: 'midnight', sort: 'price' }, today)).toEqual(emptyFilters);
    expect(filtersFromParams({ date: ['2026-11-24', '2026-11-25'], time: ['evening'] }, today)).toEqual({ ...emptyFilters, date: '2026-11-24', time: 'evening' });
  });

  it('maps a time of day to the API window, with or without a date', () => {
    expect(apiQuery({ ...emptyFilters, time: 'morning' }, { today })).toEqual({ available_time_from: '06:00', available_time_to: '12:00' });
    expect(apiQuery({ ...emptyFilters, date: '2026-11-24', time: 'afternoon' }, { today })).toEqual({ available_date: '2026-11-24', available_time_from: '12:00', available_time_to: '17:00' });
    expect(apiQuery({ ...emptyFilters, time: 'evening' }, { today })).toMatchObject({ available_time_from: '17:00', available_time_to: '21:00' });
    expect(apiQuery({ ...emptyFilters, date: '2030-01-01' }, { today })).toEqual({}); // typed outside the range: left out, not sent
  });

  it('sorts by soonest open time when asked, even with "near me"', () => {
    expect(apiQuery({ ...emptyFilters, sort: 'next_available' })).toEqual({ sort: 'next_available' });
    expect(apiQuery({ ...emptyFilters, sort: 'next_available' }, { coords: { lat: 14.5, lng: 121 } }).sort).toBe('next_available');
    expect(apiQuery(emptyFilters, { coords: { lat: 14.5, lng: 121 } }).sort).toBe('distance');
  });

  it('formats a chosen day and the range error', () => {
    expect(formatDay('2026-11-30')).toBe('Mon 30 Nov');
    expect(dateRangeError('2026-11-22')).toBe('Choose a date from today to Mon 21 Dec.');
  });

  it('validates against the given today, not the device clock', () => {
    expect(validDate('2026-11-22', '2026-11-22')).toBe('2026-11-22');
    expect(validDate('2026-11-22', '2026-11-23')).toBe('');
    expect(apiQuery({ ...emptyFilters, date: '2026-12-21' }, { today: '2026-11-22' })).toEqual({ available_date: '2026-12-21' });
  });

  it('takes the first value of a repeated URL parameter, as the server does', () => {
    const params = paramsRecord(new URLSearchParams('time=morning&time=evening&date=2026-11-24&date=2026-11-25'));
    expect(filtersFromParams(params, today)).toEqual(filtersFromParams({ time: ['morning', 'evening'], date: ['2026-11-24', '2026-11-25'] }, today));
    expect(filtersFromParams(params, today)).toMatchObject({ time: 'morning', date: '2026-11-24' });
  });

  it('searches again without the open-time filter when the API refuses it, and says so', async () => {
    const calls: URL[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: URL) => {
      calls.push(new URL(String(u)));
      if (new URL(String(u)).searchParams.has('available_date')) return new Response('{}', { status: 422 });
      return reply({ success: true, data: [], meta: { found: 3, next_cursor: null, degraded: false } });
    }));
    const result = await searchDoctors('https://api.test/api/v1', { ...emptyFilters, date: '2026-12-01', time: 'morning', sort: 'next_available' }, { today });
    expect(result).toMatchObject({ found: 3, availabilityIgnored: true });
    expect(calls.at(-1)!.searchParams.has('available_time_from')).toBe(false);
    expect(calls.at(-1)!.searchParams.get('sort')).toBe('next_available');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 422 })));
    await expect(searchDoctors('https://api.test/api/v1', { ...emptyFilters, q: 'x' })).rejects.toMatchObject({ status: 422 }); // no open-time filter: a real error
    vi.unstubAllGlobals();
  });
});

describe('DoctorSearch opened from an HMO link', () => {
  const HMO = '01a1ed01-0000-7000-8000-0000000000b1';
  afterEach(() => vi.unstubAllGlobals());

  it('names the HMO in the filter, not "the chosen HMO"', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL) => new Response(JSON.stringify({ success: true, data: String(url).includes('/search/hmos') ? ([{ id: HMO, name: 'Test HMO', organization_type: 'HMO', regulator_not_listed: false }] satisfies Data<'/search/hmos'>) : [], meta: { found: 0, next_cursor: null, degraded: false } }), { status: 200 })));
    render(<DoctorSearch apiUrl="https://api.test/api/v1" specialties={[]} initialFilters={{ ...emptyFilters, hmo: HMO }} initialPage={page} />);
    expect(await screen.findByText(/Doctors listed as accepting Test HMO\./)).toBeTruthy();
  });
});
