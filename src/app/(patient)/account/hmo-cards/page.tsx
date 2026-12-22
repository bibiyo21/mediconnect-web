import type { Metadata } from 'next';
import { HmoCards } from '@/components/patient/HmoCards';

export const metadata: Metadata = { title: 'HMO cards' };

export default function Page() {
  return <HmoCards />;
}
