import type { Metadata } from 'next';
import Link from 'next/link';
import { LinkPending } from '@/components/LinkPending';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { DirectoryUnavailableNotice } from '@/components/Directory';
import { BookingFlow } from '@/components/patient/BookingFlow';
import { DirectoryUnavailable, getDoctor, getDoctorServices, isUuid } from '@/lib/directory';

export const metadata: Metadata = { title: 'Book an appointment' };

// Only public directory data is read on the server; everything about the patient stays in the browser.
export default async function BookPage({ params }: { params: Promise<{ id: string }> }) {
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
    return (<><h1>Book an appointment</h1><DirectoryUnavailableNotice /></>);
  }
  if (!doctor) notFound();

  return (
    <>
      <p><Link href={`/doctors/${id}`}>← Back to profile<LinkPending /></Link></p>
      <h1 className="wrap">Book with {doctor.display_name}</h1>
      <Suspense fallback={<p role="status" className="muted">Loading…</p>}>
        <BookingFlow
          doctorId={id}
          doctorName={doctor.display_name}
          services={services.map((s) => ({ id: s.id, name: s.name, minutes: s.duration_minutes, fee: s.fee.amount === 0 ? 'Free' : s.fee.formatted }))}
          locations={doctor.practice_locations.map((l) => ({ id: l.clinic_location_id, label: `${l.clinic_name}, ${l.location_name}, ${l.city}` }))}
        />
      </Suspense>
    </>
  );
}
