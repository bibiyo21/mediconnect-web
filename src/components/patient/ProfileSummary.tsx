'use client';

import Link from 'next/link';
import { useSession } from '@/lib/session';

/** What GET /auth/me returns, and no more (the mobile number arrives already masked). */
export function ProfileSummary() {
  const { account } = useSession();
  if (!account) return null;
  const name = account.profile ? [account.profile.first_name, account.profile.middle_name, account.profile.last_name].filter(Boolean).join(' ') : null;
  const rows = [
    ['Name', name ?? 'Not added yet'],
    ['Email', account.email ? `${account.email} (${account.email_verified ? 'verified' : 'not verified'})` : 'Not added'],
    ['Mobile number', account.mobile_masked ? `${account.mobile_masked} (${account.mobile_verified ? 'verified' : 'not verified'})` : 'Not added'],
  ];
  return (
    <>
      <h1>My account</h1>
      <dl className="facts">
        {rows.map(([term, value]) => (
          <div key={term} className="facts__row">
            <dt>{term}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <div className="actions">
        <Link className="button" href="/account/profile">Edit your details</Link>
        <Link href="/account/contact">{account.email ? 'Change email address' : 'Add an email address'}</Link>
        <Link href="/account/contact?kind=mobile">{account.mobile_masked ? 'Change mobile number' : 'Add a mobile number'}</Link>
        <Link href="/account/password">Change password</Link>
        <Link href="/account/delete">Delete my account</Link>
      </div>
    </>
  );
}
