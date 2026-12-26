import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PaymentAcknowledgement } from '@/components/patient/PaymentAcknowledgement';
import { isUuid } from '@/lib/directory';

export const metadata: Metadata = { title: 'Payment acknowledgement' };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  return <PaymentAcknowledgement id={id} />;
}
