'use client';

import { useEffect, useRef } from 'react';
import { stopWrites } from '@/lib/api';
import { reportError } from '@/lib/report';
import './globals.css';

/**
 * Shown when the root layout itself fails, so it brings its own document. It never shows the error's own
 * text, and promises nothing about who has been told: with no DSN nobody is.
 */
export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    stopWrites();
    heading.current?.focus();
    reportError(error);
  }, [error]);

  return (
    <html lang="en">
      <body>
        <title>Something went wrong · MediConnect</title>
        <main>
          <h1 ref={heading} tabIndex={-1}>Something went wrong</h1>
          <p>This page could not be shown. Please try again. If you were booking or paying, check your appointments before you do it again.</p>
          <div className="hero__actions">
            {/* A reload, not Next's `reset` or `retry`: it asks the server again, and nothing the failed page held stays. */}
            <button type="button" className="button" onClick={() => window.location.reload()}>Try again</button>
            {/* A full load on purpose: the app that failed is left behind. */}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <a className="button button--secondary" href="/">Go to the home page</a>
          </div>
        </main>
      </body>
    </html>
  );
}
