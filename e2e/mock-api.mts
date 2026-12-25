// Mock of the public directory API for Playwright (test fixtures only, no real data).
// The site fetches on the server, so browser-side route mocks cannot reach it.
// TypeScript, so that `pnpm typecheck` holds every answer against the contract; Node strips the types when it runs.
import { createServer } from 'node:http';
import type { ClinicDoctor } from '../src/lib/directory';
import type { Data, Schema } from '../tests/contract';

const PORT = Number(process.env.MOCK_API_PORT ?? 3999);
const DOCTOR = '01a1ed01-0000-7000-8000-00000000d001';
const CLINIC = '01a1ec01-0000-7000-8000-00000000c001';
const LOCATION = '01a1ec01-0000-7000-8000-00000000l001';

const HMO = '01a1ed01-0000-7000-8000-0000000000b1';

const doctor: Data<'/doctors/{doctorId}'> = {
  id: DOCTOR, display_name: 'Dr. Ana Reyes', professional_title: 'MD', licence_verified: true, primary_specialty: 'Pediatrics',
  specialties: [{ specialty_id: 'sp1', name: 'Pediatrics', subspecialty: null, board_certified: true }], languages: ['en', 'fil'], years_experience: 8,
  practice_locations: [{ clinic_id: CLINIC, clinic_name: 'Santos Family Clinic', clinic_location_id: LOCATION, location_name: 'Makati branch', city: 'Makati' }],
  biography: 'Pediatrician caring for children in Makati.', medical_school: 'Example College of Medicine', gender: null, education: [],
};
const fee = (amount: number) => ({ amount, currency: 'PHP', formatted: `₱${(amount / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}` });
const services: Data<'/doctors/{doctorId}/services'> = [
  { id: 'sv1', name: 'Consultation', consultation_type: 'IN_PERSON', clinic_location_id: LOCATION, location_name: 'Makati branch', clinic_service_id: null, is_follow_up: false, duration_minutes: 20, buffer_minutes: 5, fee: fee(65000), is_hmo_eligible: false, status: 'ACTIVE', effective_from: '2026-11-19T02:00:00Z', effective_until: null },
  { id: 'sv2', name: 'Teleconsultation', consultation_type: 'ONLINE', clinic_location_id: null, location_name: null, clinic_service_id: null, is_follow_up: false, duration_minutes: 15, buffer_minutes: 0, fee: fee(50000), is_hmo_eligible: false, status: 'ACTIVE', effective_from: '2026-11-19T02:00:00Z', effective_until: null },
];
const clinic: Data<'/clinics/{clinicId}'> = {
  id: CLINIC, name: 'Santos Family Clinic', slug: 'santos-family-clinic', description: 'Family care in Makati.', organization_name: 'Santos Medical Group',
  locations: [{ id: LOCATION, name: 'Makati branch', address_line1: 'Mabini St', address_line2: null, barangay: 'Poblacion', city: 'Makati', province: null, postal_code: null, latitude: null, longitude: null, timezone: 'Asia/Manila', phone: null, hospital_name: null,
    operating_hours: [{ day_of_week: 1, opens_at: '08:00', closes_at: '12:00' }, { day_of_week: 1, opens_at: '13:00', closes_at: '17:00' }, { day_of_week: 3, opens_at: '08:00', closes_at: '12:00' }],
    services: [{ id: 'cs1', name: 'Laboratory', description: null }] }],
  upcoming_closures: [{ clinic_location_id: null, date: '2026-12-25', name: 'Christmas Day', is_closed: true, special_opens_at: null, special_closes_at: null }],
};
const page = (total: number) => ({ page: 1, per_page: 20, total, last_page: 1 });
/** Every answer names its type: `ok<Data<'/path'>>(...)`. With none it accepts nothing. */
const ok = <T = never,>(data: NoInfer<T>, meta: object = {}) => ({ success: true, data, meta, message: null });

// Doctor search (3.6). Sentinel queries give the other states: nobody (empty), slow (degraded), broken (500), flood (429).
type Hit = Schema<'DoctorSearchResultResource'>;
const hit = (overrides: Partial<Hit> = {}): Hit => ({
  doctor_id: DOCTOR, display_name: 'Dr. Ana Reyes', professional_title: 'MD', specialties: ['Pediatrics'], languages: ['en', 'fil'], years_experience: 8,
  is_verified: true, offers_online: true, fee_from: fee(50000),
  locations: [{ clinic_id: CLINIC, clinic_name: 'Santos Family Clinic', clinic_location_id: LOCATION, location_name: 'Makati branch', city: 'Makati', fee_min: 65000, fee_max: 65000, next_available_at: null, distance_km: null }],
  // Next open time (4.10): three days ahead at 09:00 Manila (01:00Z). Test fixture only.
  next_available_at: `${new Date(Date.now() + 8 * 3600 * 1000 + 3 * 86400 * 1000).toISOString().slice(0, 10)}T01:00:00Z`,
  ...overrides,
});
const second = hit({ doctor_id: '01a1ed01-0000-7000-8000-00000000d002', display_name: 'Dr. Ben Cruz', specialties: ['Cardiology'], offers_online: false, fee_from: fee(80000), next_available_at: null });
const searchMeta = (found: number, extra: object = {}) => ({ found, next_cursor: null, took_ms: 4, cache_hit: false, degraded: false, facets: {}, ...extra });
const manilaDay = (offset: number) => new Date(Date.now() + 8 * 3600 * 1000 + offset * 86400 * 1000).toISOString().slice(0, 10);
const realDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
const hhmm = (t: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
function validSearch(params: URLSearchParams) {
  const date = params.get('available_date');
  const from = params.get('available_time_from');
  const to = params.get('available_time_to');
  const sort = params.get('sort');
  if (date !== null && !(realDate(date) && date >= manilaDay(0) && date <= manilaDay(29))) return false;
  if ((from !== null && !hhmm(from)) || (to !== null && !hhmm(to))) return false;
  if (from !== null && to !== null && to <= from) return false;
  return sort === null || ['relevance', 'distance', 'fee', 'rating', 'next_available'].includes(sort);
}
type Found = Data<'/search/doctors'>;
/** A status with its body; a bare body answers 200. */
type Answer = [number, object] | object;
function searchDoctors(url: URL): Answer {
  const q = url.searchParams.get('q') ?? '';
  if (q === 'nobody') return [200, ok<Found>([], searchMeta(0))];
  if (q === 'slow') return [200, ok<Found>([hit()], searchMeta(1, { degraded: true }))];
  if (q === 'broken') return [500, { success: false, message: 'Server error.', errors: {}, code: 'SERVER_ERROR' }];
  if (q === 'flood') return [429, { success: false, message: 'Too many requests.', errors: {}, code: 'RATE_LIMITED' }];
  // Open times (4.11). Mirrors SearchDoctorsRequest: a real Y-m-d date from today to today + 29 (Manila), H:i times
  // (00-23 hours), `to` after `from` when both are sent, and the sort allow-list. Anything else gets the API's 422.
  if (!validSearch(url.searchParams)) return [422, { success: false, message: 'Validation failed', errors: {}, code: 'VALIDATION_FAILED' }];
  const openTimes = ['available_date', 'available_time_from', 'available_time_to'].some((k) => url.searchParams.has(k));
  if (url.searchParams.has('lat')) return [200, ok<Found>([hit({ locations: [{ ...hit().locations[0], distance_km: 1.2 }] })], searchMeta(1))];
  if (openTimes) return [200, ok<Found>([hit()], searchMeta(1))];
  if (url.searchParams.get('cursor') === 'page-2') return [200, ok<Found>([second], searchMeta(2))];
  return [200, ok<Found>([hit()], searchMeta(2, { next_cursor: 'page-2' }))];
}
const suggestions: Data<'/search/specialties'> = [
  { specialty_id: 'sp1', id: 'sp1', name: 'Pediatrics', kind: 'SPECIALTY', parent_name: null, doctor_count: 1 },
  { specialty_id: 'sp1', id: 'sub-neo', name: 'Neonatology', kind: 'SUBSPECIALTY', parent_name: 'Pediatrics', doctor_count: 1 },
];

// Next open time on the profile (4.11). Three doctors: with times, with none, and one whose availability call fails (500).
const DOCTOR_NONE = '01a1ed01-0000-7000-8000-00000000d003';
const DOCTOR_BROKEN = '01a1ed01-0000-7000-8000-00000000d004';
const doctorNone = { ...doctor, id: DOCTOR_NONE, display_name: 'Dr. Carla Lim' };
const doctorBroken = { ...doctor, id: DOCTOR_BROKEN, display_name: 'Dr. Dan Uy' };
// Built per request (not at startup) so a long-lived mock stays right across Manila midnight.
type Slot = Schema<'AvailabilitySlotResource'>;
const slotAt = (day: number, utcTime: string, over: Partial<Slot> = {}): Slot => ({
  slot_id: `slot-${day}-${utcTime}`, starts_at: `${manilaDay(day)}T${utcTime}:00Z`, ends_at: `${manilaDay(day)}T${utcTime}:00Z`, local_date: manilaDay(day), timezone: 'Asia/Manila',
  clinic_location_id: LOCATION, doctor_service_id: 'sv1', service_name: 'Consultation', consultation_type: 'IN_PERSON', doctor_service_mode_id: 'mode-sv1', ...over,
});
// Deliberately not sorted, to prove the page picks the earliest itself. 01:00Z is 9:00 AM and 07:00Z is 3:00 PM in Manila.
const availableSlots = () => [
  slotAt(5, '02:00'),
  slotAt(3, '01:00'),
  slotAt(1, '07:00', { clinic_location_id: null, doctor_service_id: 'sv2', service_name: 'Teleconsultation', consultation_type: 'ONLINE', doctor_service_mode_id: 'mode-sv2' }),
  slotAt(9, '01:00', { clinic_location_id: null, doctor_service_id: 'sv2', service_name: 'Teleconsultation', consultation_type: 'ONLINE', doctor_service_mode_id: 'mode-sv2' }),
];
// Mirrors AvailabilityReader: `from` and `to` are optional (today, and from + 13 days), must be real dates,
// and `to` may be at most 30 days after `from` (MAX_DAYS 31 minus 1); anything else gets the API's 422.
function availability(url: URL, id: string): Answer {
  const from = url.searchParams.get('from') ?? manilaDay(0);
  const to = url.searchParams.get('to') ?? new Date(Date.parse(`${from}T00:00:00Z`) + 13 * 86400000).toISOString().slice(0, 10);
  const days = realDate(from) && realDate(to) ? (Date.parse(to) - Date.parse(from)) / 86400000 : Infinity;
  if (days > 30) return [422, { success: false, message: 'Validation failed', errors: {}, code: 'VALIDATION_FAILED' }];
  if (id === DOCTOR_BROKEN) return [500, { success: false, message: 'Server error.', errors: {}, code: 'SERVER_ERROR' }];
  const inWindow = (s: Slot) => s.local_date >= from && s.local_date <= to;
  return [200, ok<Data<'/doctors/{doctorId}/availability'>>(id === DOCTOR ? availableSlots().filter(inWindow) : [], { advisory: true, note: 'Times can change until you reserve one.' })];
}

type Doctors = Data<'/doctors'>;
type One = Data<'/doctors/{doctorId}'>;
type Services = Data<'/doctors/{doctorId}/services'>;
// The contract calls the data of /clinics/{clinicId}/doctors a string, so it is checked against the type the page reads.
const routes: [RegExp, (url: URL) => Answer][] = [
  [/^\/api\/v1\/doctors$/, (url) => (url.searchParams.get('filter[city]') === 'Nowhere' ? ok<Doctors>([], page(0)) : ok<Doctors>([doctor], page(1)))],
  [new RegExp(`^/api/v1/doctors/${DOCTOR}$`), () => ok<One>(doctor)],
  [new RegExp(`^/api/v1/doctors/${DOCTOR}/services$`), () => ok<Services>(services)],
  [/^\/api\/v1\/clinics$/, () => ok<Data<'/clinics'>>([clinic], page(1))],
  [new RegExp(`^/api/v1/doctors/${DOCTOR_NONE}$`), () => ok<One>(doctorNone)],
  [new RegExp(`^/api/v1/doctors/${DOCTOR_BROKEN}$`), () => ok<One>(doctorBroken)],
  [new RegExp(`^/api/v1/doctors/(${DOCTOR_NONE}|${DOCTOR_BROKEN})/services$`), () => ok<Services>(services)],
  [new RegExp(`^/api/v1/doctors/(${DOCTOR}|${DOCTOR_NONE}|${DOCTOR_BROKEN})/availability$`), (url) => availability(url, url.pathname.split('/')[4])],
  [new RegExp(`^/api/v1/clinics/${CLINIC}$`), () => ok<Data<'/clinics/{clinicId}'>>(clinic)],
  [new RegExp(`^/api/v1/clinics/${CLINIC}/doctors$`), () => ok<ClinicDoctor[]>([{ id: DOCTOR, display_name: 'Dr. Ana Reyes', professional_title: 'MD', primary_specialty: 'Pediatrics', location_ids: [LOCATION] }])],
  [new RegExp(`^/api/v1/doctors/${DOCTOR}/accepted-hmos$`), () => ok<Data<'/doctors/{doctorId}/accepted-hmos'>>([{ hmo: { id: HMO, name: 'Sample Health HMO', regulator_not_listed: false }, plan: null, clinic_location_id: LOCATION, consultation_type: 'IN_PERSON', loa_required: true }])],
  [/^\/api\/v1\/search\/hmos$/, () => ok<Data<'/search/hmos'>>([{ id: HMO, name: 'Sample Health HMO', organization_type: 'HMO', regulator_not_listed: false }], searchMeta(1))],
  [/^\/api\/v1\/specialties$/, () => ok<Data<'/specialties'>>([{ id: 'sp1', name: 'Pediatrics', slug: 'pediatrics', synonyms: [], subspecialties: [] }])],
  [/^\/api\/v1\/search\/doctors$/, searchDoctors],
  // A profile the page cannot draw: the server render fails (global-error.spec.ts).
  [/^\/api\/v1\/doctors\/01a1ed01-0000-7000-8000-00000000dbad(\/[a-z-]+)?$/, () => ok<object>({ display_name: 'ZZTYPED' })], // broken on purpose
  [/^\/api\/v1\/search\/specialties$/, () => ok<Data<'/search/specialties'>>(suggestions, searchMeta(2))],
];

// Slow and hung answers (public pending state). Each spec uses its own id or word, so parallel projects never share state.
// A `...-9…` doctor or clinic id and a `hang…` search word or city get no answer the first time, and a slow one after that.
// A `...-8…` id is missing (404) while its other reads never answer.
const seen = new Set();
const FLAKY_ID = /^\/api\/v1\/(doctors|clinics)\/(01a1ed01-0000-7000-8000-9\d{11})(\/[a-z-]+)?$/;
const MISSING_ID = /^\/api\/v1\/(doctors|clinics)\/01a1ed01-0000-7000-8000-8\d{11}(\/[a-z-]+)?$/;
const SLOW_MS = 1000;

/** null: never answer. A number: answer after that many milliseconds. */
function delayFor(url: URL): number | null {
  const missing = MISSING_ID.exec(url.pathname);
  if (missing) return missing[2] ? null : 0;
  const word = [url.searchParams.get('q'), url.searchParams.get('filter[city]')].find((v) => v?.startsWith('hang'));
  if (!FLAKY_ID.test(url.pathname) && !word) return 0;
  const key = url.pathname + (word ?? '');
  if (seen.has(key)) return SLOW_MS;
  seen.add(key);
  return null;
}

function flaky(url: URL) {
  const [, kind, id, rest] = FLAKY_ID.exec(url.pathname) ?? [];
  if (!kind) return null;
  if (kind === 'doctors') return !rest ? ok<One>({ ...doctor, id }) : ok<Services>(rest === '/services' ? services : []);
  return !rest ? ok<Data<'/clinics/{clinicId}'>>({ ...clinic, id }) : ok<ClinicDoctor[]>([]);
}

// A profile the page cannot draw the first time it is asked for, and can afterwards (global-error.spec.ts).
// 203, not 200: Next keeps only a 200. Each project uses its own id.
const HEALING_ID = /^\/api\/v1\/doctors\/(01a1ed01-0000-7000-8000-7\d{11})(\/services)?$/;
function healing(url: URL) {
  const [, id, rest] = HEALING_ID.exec(url.pathname) ?? [];
  if (!id) return null;
  if (rest) return ok<Services>(services);
  if (seen.has(id)) return ok<One>({ ...doctor, id });
  seen.add(id);
  return [203, ok<object>({ display_name: 'ZZTYPED' })]; // broken on purpose
}

// The browser calls search directly (the backend allows the site's origin the same way, config/cors.php).
const cors = { 'Access-Control-Allow-Origin': 'http://localhost:3000', 'Access-Control-Allow-Headers': 'Accept, Content-Type, X-Account-Id', Vary: 'Origin' };

createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);
  const match = routes.find(([pattern]) => pattern.test(url.pathname));
  if (req.method === 'OPTIONS') {
    res.writeHead(204, cors);
    res.end();
    return;
  }
  const delay = delayFor(url);
  if (delay === null) return;
  const answer = match ? match[1](url) : (healing(url) ?? flaky(url));
  const [status, body] = Array.isArray(answer) ? answer : [answer || url.pathname === '/health' ? 200 : 404, answer ?? { success: false, message: 'Not found.', errors: {}, code: 'NOT_FOUND' }];
  setTimeout(() => {
    res.writeHead(status, { 'Content-Type': 'application/json', ...cors });
    res.end(JSON.stringify(body));
  }, delay);
}).listen(PORT, '127.0.0.1');
