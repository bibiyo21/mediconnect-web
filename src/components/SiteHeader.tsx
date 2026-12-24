import Link from 'next/link';
import { LinkPending } from '@/components/LinkPending';

export function SiteHeader() {
  return (
    <header className="site-header">
      <nav className="bar" aria-label="Main">
        <Link href="/" className="brand">
          {/* eslint-disable-next-line @next/next/no-img-element -- static SVG mark; next/image adds nothing */}
          <img src="/assets/brand/logo-mark.svg" alt="" width={32} height={32} className="brand__mark" />
          <span>MediConnect</span>
        </Link>
        <ul className="nav-links">
          <li><Link href="/search">Find a doctor<LinkPending /></Link></li>
          <li><Link href="/clinics">Clinics<LinkPending /></Link></li>
          {/* A plain link: public pages never call the session endpoint. /account sends signed-out visitors to sign in. */}
          <li><Link href="/account" prefetch={false}>My account</Link></li>
        </ul>
      </nav>
    </header>
  );
}
