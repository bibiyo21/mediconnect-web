import type { Metadata } from 'next';
import { SessionProvider } from '@/lib/session';

// Sign-in and account pages stay out of search engines. Account data is fetched by the browser only, never rendered on the server.
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default function PatientLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <SessionProvider>{children}</SessionProvider>;
}
