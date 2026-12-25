import { resolve } from 'node:path';
import type { NextConfig } from 'next';

// In the sibling-checkout layout, @mediconnect/design-system is a symlink into ../shared. Let Turbopack follow it.
const sharedCheckout = resolve(process.cwd(), '../shared');
const turbopackAdditionalRoots = { sharedPackages: { path: sharedCheckout, ignoreIfMissing: true } };

/**
 * Security headers on every response (the site also has signed-in patient pages). A strict
 * Content-Security-Policy with nonces is added when the first third-party
 * script (analytics, maps) is introduced.
 */
export const securityHeaders = [
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(self)' },
  ...sentryConnectPolicy(),
];

/**
 * Only when error reporting is switched on (a DSN at build time): page script may then connect to the
 * site itself, the API and the one Sentry ingest host, and nowhere else. Without a DSN, no policy is sent.
 */
function sentryConnectPolicy() {
  const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
  if (!dsn) return [];
  // An address that is not a URL fails the build here: better than a switched-on site that silently cannot report.
  const origins = [dsn, process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8000/api/v1'].map((url) => new URL(url).origin);
  return [{ key: 'Content-Security-Policy', value: `connect-src 'self' ${origins.join(' ')}` }];
}

const nextConfig: NextConfig = {
  experimental: { turbopackAdditionalRoots },
  poweredByHeader: false,
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
};

export default nextConfig;
