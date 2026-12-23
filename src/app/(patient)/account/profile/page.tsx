import type { Metadata } from 'next';
import { ProfileForm } from '@/components/patient/ProfileForm';

export const metadata: Metadata = { title: 'Edit your details' };

export default function Page() {
  return <ProfileForm />;
}
