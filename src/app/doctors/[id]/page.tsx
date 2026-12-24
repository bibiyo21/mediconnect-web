import { REGULATOR_WARNING } from '@/lib/hmo';
import type { Metadata } from 'next';
import Link from 'next/link';
import { LinkPending } from '@/components/LinkPending';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { BookingNotice, DirectoryUnavailableNotice } from '@/components/Directory';
import { nextOpenLines, NEXT_OPEN_GUIDE, NEXT_OPEN_NONE, nextOpenWindow } from '@/lib/availability';
import { DirectoryUnavailable, getAcceptedHmos, getDoctor, getDoctorAvailability, getDoctorServices, isUuid, languageName } from '@/lib/directory';

type Params = Promise<{ id: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { id } = await params;
  const doctor = isUuid(id) ? await getDoctor(id).catch(() => null) : null;
  if (!doctor) return { title: 'Doctor' };
  return { title: doctor.display_name, description: [doctor.primary_specialty, ...doctor.practice_locations.map((l) => l.city)].filter(Boolean).join(' · ') || undefined };
}

export default async function DoctorPage({ params }: { params: Params }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();

  let doctor;
  let services: Awaited<ReturnType<typeof getDoctorServices>> = [];
  // Started together; the doctor's own answer decides "not found" without waiting for the rest.
  const servicesRead = getDoctorServices(id);
  servicesRead.catch(() => {}); // awaited below; a missing doctor never gets there
  try {
    doctor = await getDoctor(id);
    if (doctor) services = await servicesRead;
  } catch (e) {
    if (!(e instanceof DirectoryUnavailable)) throw e;
    return (<><h1>Doctor</h1><DirectoryUnavailableNotice /></>);
  }
  if (!doctor) notFound();

  const online = services.filter((s) => s.consultation_type === 'ONLINE');
  return (
    <>
      <p><Link href="/search">← Find a doctor<LinkPending /></Link></p>
      <h1>{doctor.display_name}</h1>
      <p className="lead">{[doctor.professional_title, doctor.primary_specialty].filter(Boolean).join(' · ')}</p>
      {doctor.licence_verified ? <p className="badge">PRC licence checked by MediConnect</p> : null}
      <BookingNotice />
      {services.some((s) => s.consultation_type === 'IN_PERSON') ? <p><Link className="button" href={`/book/${id}`} prefetch={false}>See in-person times<LinkPending /></Link></p> : null}

      <section className="detail-section" aria-labelledby="about">
        <h2 id="about">About</h2>
        {doctor.biography ? <p>{doctor.biography}</p> : <p className="muted">No biography yet.</p>}
        <dl className="facts">
          {doctor.specialties.length > 0 ? (<><dt>Specialties</dt><dd>{doctor.specialties.map((s) => `${s.name}${s.subspecialty ? ` (${s.subspecialty})` : ''}${s.board_certified ? ', board certified' : ''}`).join('; ')}</dd></>) : null}
          {doctor.languages.length > 0 ? (<><dt>Languages</dt><dd>{doctor.languages.map(languageName).join(', ')}</dd></>) : null}
          {doctor.years_experience !== null && doctor.years_experience !== undefined ? (<><dt>Experience</dt><dd>{doctor.years_experience} years</dd></>) : null}
          {doctor.medical_school ? (<><dt>Medical school</dt><dd>{doctor.medical_school}</dd></>) : null}
        </dl>
      </section>

      {/* Streams in after the rest of the profile; renders nothing if open times cannot be read. */}
      <Suspense fallback={null}>
        <NextOpenTime doctorId={id} locations={doctor.practice_locations} />
      </Suspense>

      <Suspense fallback={null}>
        <AcceptedHmos doctorId={id} locations={doctor.practice_locations} />
      </Suspense>

      <section className="detail-section" aria-labelledby="where">
        <h2 id="where">Where to see {doctor.display_name}</h2>
        {doctor.practice_locations.length === 0 && online.length === 0 ? <p className="muted">No clinics or services listed yet.</p> : null}
        <ul className="directory-list">
          {doctor.practice_locations.map((l) => {
            const here = services.filter((s) => s.clinic_location_id === l.clinic_location_id);
            return (
              <li key={l.clinic_location_id} className="directory-card">
                <h3><Link href={`/clinics/${l.clinic_id}`}>{l.clinic_name}<LinkPending /></Link></h3>
                <p className="muted">{l.location_name}, {l.city}</p>
                <ServiceList services={here} />
              </li>
            );
          })}
          {online.length > 0 ? (
            <li className="directory-card">
              <h3>Online consultation</h3>
              <ServiceList services={online} />
            </li>
          ) : null}
        </ul>
        <p className="muted small">Fees are set by the doctor. HMO coverage is confirmed by the clinic, never assumed.</p>
      </section>
    </>
  );
}

function ServiceList({ services }: { services: Awaited<ReturnType<typeof getDoctorServices>> }) {
  if (services.length === 0) return <p className="muted small">No services listed here yet.</p>;
  return (
    <ul className="services">
      {services.map((s) => (
        <li key={s.id}><span>{s.name} · {s.duration_minutes} min</span><strong>{s.fee.amount === 0 ? 'Free' : s.fee.formatted}</strong></li>
      ))}
    </ul>
  );
}

async function AcceptedHmos({ doctorId, locations }: { doctorId: string; locations: { clinic_location_id: string; clinic_name: string; location_name: string }[] }) {
  const rows = await getAcceptedHmos(doctorId);
  if (rows === null) return null;
  const byHmo = new Map<string, { name: string; flagged: boolean; places: string[] }>();
  for (const r of rows) {
    const at = locations.find((l) => l.clinic_location_id === r.clinic_location_id);
    const place = r.consultation_type === 'ONLINE' ? 'Online' : at ? `${at.clinic_name}, ${at.location_name}` : 'A clinic not listed here';
    const line = `${place}${r.plan ? `, ${r.plan.name} plan only` : ''}${r.loa_required ? ', approval letter (LOA) needed' : ''}`;
    const entry = byHmo.get(r.hmo.id) ?? { name: r.hmo.name, flagged: r.hmo.regulator_not_listed, places: [] };
    if (!entry.places.includes(line)) entry.places.push(line);
    byHmo.set(r.hmo.id, entry);
  }
  return (
    <section className="detail-section" aria-labelledby="hmos">
      <h2 id="hmos">HMOs this doctor accepts</h2>
      {byHmo.size === 0 ? (
        <p className="muted">No HMO acceptance has been checked for this doctor yet. Ask the clinic.</p>
      ) : (
        <ul className="plain-list">
          {[...byHmo].map(([hmoId, h]) => <li key={hmoId}><strong>{h.name}:</strong> {h.places.join('; ')}{h.flagged ? <span className="notice notice--warning"> {REGULATOR_WARNING}</span> : null}</li>)}
        </ul>
      )}
      <p className="muted small">This is not a promise of coverage. The clinic confirms your coverage for each visit. Some clinics may not be able to take a listed HMO yet.</p>
    </section>
  );
}

async function NextOpenTime({ doctorId, locations }: { doctorId: string; locations: { clinic_location_id: string; clinic_name: string; location_name: string }[] }) {
  const now = new Date();
  const range = nextOpenWindow(now);
  const slots = await getDoctorAvailability(doctorId, range.from, range.to);
  if (slots === null) return null;
  const lines = nextOpenLines(slots, locations, now);
  return (
    <section className="detail-section" aria-labelledby="next-open">
      <h2 id="next-open">Next open time</h2>
      {lines.length === 0 ? (
        <p>{NEXT_OPEN_NONE}</p>
      ) : (
        <ul className="plain-list next-open">
          {lines.map((l) => (
            <li key={l.type}><strong>{l.label}:</strong> <time dateTime={l.iso}>{l.when}</time>{l.where ? ` at ${l.where}` : ''}</li>
          ))}
        </ul>
      )}
      <p className="muted small">{NEXT_OPEN_GUIDE}</p>
    </section>
  );
}
