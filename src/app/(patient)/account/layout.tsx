import { AccountShell } from '@/components/patient/AccountShell';

export default function AccountLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <AccountShell>{children}</AccountShell>;
}
