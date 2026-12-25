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
import { dropStaleNames, sentryOptions, templatePath } from './sentry';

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
    beforeSend(event, hint) {
      event.tags = { ...event.tags, route: templatePath(window.location.pathname) };
      return dropStaleNames(event, hint.originalException);
    },
  });
}

export function capture(error: unknown): void {
  const digest = (error as { digest?: unknown } | null)?.digest;
  captureException(error, typeof digest === 'string' ? { tags: { digest } } : undefined);
}
