import type { Metadata } from 'next';
import { ProfileSummary } from '@/components/patient/ProfileSummary';

export const metadata: Metadata = { title: 'My account' };

export default function Page() {
  return <ProfileSummary />;
}
