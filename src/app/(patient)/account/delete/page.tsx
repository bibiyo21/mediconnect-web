import type { Metadata } from 'next';
import { DeleteAccount } from '@/components/patient/DeleteAccount';

export const metadata: Metadata = { title: 'Delete your account' };

export default function Page() {
  return <DeleteAccount />;
}
