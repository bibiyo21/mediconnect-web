import type { Metadata } from 'next';
import { NotificationList } from '@/components/patient/NotificationList';

export const metadata: Metadata = { title: 'Notifications' };

export default function Page() {
  return <NotificationList />;
}
