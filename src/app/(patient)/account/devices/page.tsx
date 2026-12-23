import type { Metadata } from 'next';
import { DeviceList } from '@/components/patient/DeviceList';

export const metadata: Metadata = { title: 'Signed-in devices' };

export default function Page() {
  return <DeviceList />;
}
