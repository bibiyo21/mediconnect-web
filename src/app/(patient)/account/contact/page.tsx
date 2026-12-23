import type { Metadata } from 'next';
import { ContactChange } from '@/components/patient/ContactChange';

export const metadata: Metadata = { title: 'Email and mobile number' };

/** `?kind=mobile` only chooses which form to show; anything else shows the email form. */
export default async function Page({ searchParams }: { searchParams: Promise<{ kind?: string | string[] }> }) {
  const kind = (await searchParams).kind === 'mobile' ? 'mobile' : 'email';
  return <ContactChange key={kind} kind={kind} />;
}
