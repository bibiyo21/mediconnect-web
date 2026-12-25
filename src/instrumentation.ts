import type { Instrumentation } from 'next';

// Errors from server components, route handlers and server actions. With no DSN nothing is even loaded.
export const onRequestError: Instrumentation.onRequestError = async (error, _request, context) => {
  if (!process.env.NEXT_PUBLIC_SENTRY_DSN || process.env.NEXT_RUNTIME !== 'nodejs') return;
  try {
    const { captureRequest } = await import('./lib/sentry.server');
    captureRequest(error, context.routePath);
  } catch {
    // Reporting must never turn one error into two.
  }
};
