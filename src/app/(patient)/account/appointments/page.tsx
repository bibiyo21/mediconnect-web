import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = { title: 'My appointments' };

// Placeholder until W2 lists GET /appointments. It must not say "you have no appointments": none are loaded.
export default function Page() {
  return (
    <>
      <h1>My appointments</h1>
      <div className="empty">
        <p>Viewing appointments on this website is not available yet. This page does not show whether you have any.</p>
        <Link href="/search">Find a doctor</Link>
      </div>
    </>
  );
}
