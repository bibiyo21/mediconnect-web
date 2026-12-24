'use client';

import { useLinkStatus } from 'next/link';

/**
 * Put inside a <Link> to a page the server has to read first. Marks the pressed
 * link while that page loads. It takes no space, so nothing moves.
 */
export function LinkPending() {
  const { pending } = useLinkStatus();
  return (
    <>
      {pending ? <span className="link-pending" aria-hidden><span className="link-pending__ring" data-pending /></span> : null}
      <span className="sr-only" aria-live="polite">{pending ? ' Loading…' : ''}</span>
    </>
  );
}
