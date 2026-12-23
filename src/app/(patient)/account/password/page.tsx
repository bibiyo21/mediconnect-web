import type { Metadata } from 'next';
import { ChangePassword } from '@/components/patient/ChangePassword';

export const metadata: Metadata = { title: 'Change your password' };

export default function Page() {
  return <ChangePassword />;
}
