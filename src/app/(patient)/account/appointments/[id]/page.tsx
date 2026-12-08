import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { AppointmentView } from '@/components/patient/AppointmentView';
import { isUuid } from '@/lib/directory';

export const metadata: Metadata = { title: 'Appointment' };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  return <AppointmentView id={id} />;
}
