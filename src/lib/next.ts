/**
 * Where to go after sign-in (`?next=`). Only the pages that ask for it are allowed, so the
 * parameter can never send a visitor to another site.
 */
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ALLOWED = new RegExp(`^/(book/${UUID}(\\?slot=${UUID})?|account/appointments(/${UUID})?|account/(hmo-cards|family|profile|contact(\\?kind=mobile)?|devices|phone-alerts|delete|password|notifications|clinic-invitations)|payments/return)$`, 'i');

function readNext(search: string): string | null {
  const next = new URLSearchParams(search).get('next');
  return next && ALLOWED.test(next) ? next : null;
}

export const afterSignIn = (search: string) => readNext(search) ?? '/account';

/** `path`, carrying the current page's `next` along (sign-in <-> register). */
export function withNext(path: string, search: string): string {
  const next = readNext(search);
  return next ? `${path}?next=${encodeURIComponent(next)}` : path;
}

export const signInHref = (next: string) => withNext('/sign-in', `?next=${encodeURIComponent(next)}`);
