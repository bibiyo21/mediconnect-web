// The browser's Sentry SDK. Only lib/report.ts imports this, and only when a DSN is set, so that it is
// downloaded by nobody otherwise.
import {
  breadcrumbsIntegration,
  captureException,
  dedupeIntegration,
  globalHandlersIntegration,
  httpContextIntegration,
  init,
  linkedErrorsIntegration,
  makeFetchTransport,
} from '@sentry/browser';
import { sentryOptions, templatePath } from './sentry';

export function start(makeTransport: typeof makeFetchTransport = makeFetchTransport): void {
  init({
    ...sentryOptions('browser', makeTransport),
    integrations: [
      globalHandlersIntegration(),
      linkedErrorsIntegration(),
      dedupeIntegration(),
      httpContextIntegration(),
      breadcrumbsIntegration({ dom: false, history: false, sentry: false, xhr: false, fetch: true }),
    ],
    beforeSend(event) {
      event.tags = { ...event.tags, route: templatePath(window.location.pathname) };
      return event;
    },
  });
}

export function capture(error: unknown): void {
  const digest = (error as { digest?: unknown } | null)?.digest;
  captureException(error, typeof digest === 'string' ? { tags: { digest } } : undefined);
}
