// Off by default, survives a broken SDK, and the page shown when the site itself fails.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sdk = vi.hoisted(() => ({ loaded: vi.fn(), start: vi.fn(), capture: vi.fn() }));
vi.mock('@/lib/sentry.browser', () => {
  sdk.loaded();
  return { start: sdk.start, capture: sdk.capture };
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
});
afterEach(cleanup);

describe('without a DSN', () => {
  it('never loads the SDK', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', '');
    const { reportError, startReporting } = await import('@/lib/report');
    startReporting();
    reportError(new Error('x'));
    await settle();
    expect(sdk.loaded).not.toHaveBeenCalled();
  });

  it('sends the same headers as before, with no content security policy', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', '');
    const { securityHeaders } = await import('../next.config');
    expect(securityHeaders.map((header) => header.key)).toEqual([
      'Strict-Transport-Security', 'X-Content-Type-Options', 'X-Frame-Options', 'Referrer-Policy', 'Permissions-Policy',
    ]);
  });
});

describe('with a DSN', () => {
  beforeEach(() => vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', 'https://public@ingest.invalid/1'));

  it('lets page script connect to the site, the API and that one host', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.example.test/api/v1');
    const { securityHeaders } = await import('../next.config');
    expect(securityHeaders.find((header) => header.key === 'Content-Security-Policy')?.value).toBe(
      "connect-src 'self' https://ingest.invalid https://api.example.test",
    );
  });

  it('reports an error thrown before the SDK arrived', async () => {
    const { startReporting } = await import('@/lib/report');
    startReporting();
    const early = new Error('early');
    window.dispatchEvent(new ErrorEvent('error', { error: early }));
    await settle();
    expect(sdk.start).toHaveBeenCalledTimes(1);
    expect(sdk.capture.mock.calls).toEqual([[early]]);
  });

  it('carries on when the SDK cannot start', async () => {
    sdk.start.mockImplementation(() => {
      throw new Error('blocked');
    });
    const { reportError, startReporting } = await import('@/lib/report');
    startReporting();
    reportError(new Error('x'));
    // An unhandled rejection here would fail the run.
    await settle();
    expect(sdk.capture).not.toHaveBeenCalled();
  });
});

describe('the page shown when the site itself fails', () => {
  it('says nothing of the error or of anybody being told, takes focus and names itself', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', '');
    const { default: GlobalError } = await import('@/app/global-error');
    render(<GlobalError error={new Error('member ZZTYPED not found')} reset={() => {}} />, { container: document as unknown as HTMLElement });

    expect(document.body.textContent).not.toMatch(/ZZTYPED|notified/i);
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBe(document.activeElement);
    expect(document.title).toBe('Something went wrong · MediConnect');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDefined();
  });
});
