import type { Metadata } from 'next';
import { FamilyMembers } from '@/components/patient/FamilyMembers';

export const metadata: Metadata = { title: 'Family members' };

export default function Page() {
  return <FamilyMembers />;
}
