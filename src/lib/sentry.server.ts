// The server's Sentry SDK. Only instrumentation.ts imports this, and only when a DSN is set. It patches
// nothing and traces nothing: it sends the errors Next hands to onRequestError.
import { captureException, dedupeIntegration, getClient, init, linkedErrorsIntegration, makeNodeTransport } from '@sentry/node';
import { dropStaleNames, sentryOptions } from './sentry';

export function start(makeTransport: typeof makeNodeTransport = makeNodeTransport): void {
  init({
    ...sentryOptions('node', makeTransport),
    integrations: [linkedErrorsIntegration(), dedupeIntegration()],
    beforeSend: (event, hint) => dropStaleNames(event, hint.originalException, 'node'),
    enableOpenTelemetrySetup: false,
    enableRuntimeChannelInjection: false,
    spotlight: false,
  });
}

/** `route` is the pattern Next matched (`/doctors/[id]`), never the address that was asked for. */
export function captureRequest(error: unknown, route: string): void {
  if (!getClient()) start();
  const digest = (error as { digest?: unknown } | null)?.digest;
  captureException(error, { tags: { route, ...(typeof digest === 'string' ? { digest } : {}) } });
}
