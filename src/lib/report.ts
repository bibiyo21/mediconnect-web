// All of error reporting that is in the first load. With no DSN it does nothing and the SDK is never
// downloaded; if the SDK cannot be loaded or started, the site carries on without it.
type Sdk = typeof import('./sentry.browser');

let sdk: Promise<Sdk | null> | undefined;

const load = () =>
  (sdk ??= import('./sentry.browser').then((module) => (module.start(), module)).catch(() => null));

export function reportError(error: unknown): void {
  if (!process.env.NEXT_PUBLIC_SENTRY_DSN) return;
  void load().then((module) => module?.capture(error));
}

export function startReporting(): void {
  if (!process.env.NEXT_PUBLIC_SENTRY_DSN) return;
  // Errors thrown while the SDK is still on its way are kept (a few) and reported once it is here.
  const early: unknown[] = [];
  const keep = (event: ErrorEvent | PromiseRejectionEvent) => {
    const error: unknown = 'reason' in event ? event.reason : event.error;
    if (error && early.length < 10) early.push(error);
  };
  window.addEventListener('error', keep);
  window.addEventListener('unhandledrejection', keep);
  void load().then((module) => {
    window.removeEventListener('error', keep);
    window.removeEventListener('unhandledrejection', keep);
    early.forEach((error) => module?.capture(error));
  });
}
