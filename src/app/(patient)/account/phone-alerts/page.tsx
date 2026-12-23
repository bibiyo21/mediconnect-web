import type { Metadata } from 'next';
import { PhoneAlerts } from '@/components/patient/PhoneAlerts';

export const metadata: Metadata = { title: 'Phone alerts' };

export default function Page() {
  return <PhoneAlerts />;
}
