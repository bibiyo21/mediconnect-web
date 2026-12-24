import type { Metadata } from 'next';
import { ClinicInvitations } from '@/components/patient/ClinicInvitations';

export const metadata: Metadata = { title: 'Clinic invitations' };

export default function Page() {
  return <ClinicInvitations />;
}
