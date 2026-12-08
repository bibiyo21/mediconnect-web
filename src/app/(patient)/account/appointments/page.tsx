import type { Metadata } from 'next';
import { AppointmentList } from '@/components/patient/AppointmentList';

export const metadata: Metadata = { title: 'My appointments' };

export default function Page() {
  return <AppointmentList />;
}
