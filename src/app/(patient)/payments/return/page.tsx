import type { Metadata } from 'next';
import { PaymentReturn } from '@/components/patient/PaymentReturn';

export const metadata: Metadata = { title: 'Your payment' };

/** Where the payment provider sends the payer back (PAYMENTS_RETURN_URL_WEB). Nothing in the address is read. */
export default function Page() {
  return <PaymentReturn />;
}
