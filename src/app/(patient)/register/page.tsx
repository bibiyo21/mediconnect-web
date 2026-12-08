import type { Metadata } from 'next';
import { RegisterForm } from '@/components/patient/RegisterForm';

export const metadata: Metadata = { title: 'Create your account' };

export default function Page() {
  return <RegisterForm />;
}
