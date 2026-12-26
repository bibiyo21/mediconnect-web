/**
 * Error reports from the site, in the browser and on the server (Sentry). The site holds patient data
 * (booking, HMO cards) and calls the API, so nothing the SDK collected is forwarded as it is: every
 * envelope is rebuilt here from a short list of safe fields, at the transport, the last step before the
 * network. A field that is not listed here does not leave. Messages are never sent: they can quote what
 * somebody typed or what the server said about them.
 *
 * With no NEXT_PUBLIC_SENTRY_DSN nothing is initialised or sent. The DSN is read when the site is built.
 */
import type { createTransport } from '@sentry/browser';

type Transport = ReturnType<typeof createTransport>;
type Envelope = Parameters<Transport['send']>[0];
type Obj = Record<string, unknown>;
export type Runtime = 'browser' | 'node';

const ENVIRONMENTS = ['development', 'staging', 'production'];

export function sentryEnvironment(value: string | undefined = process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT): string {
  return ENVIRONMENTS.find((env) => env === value) ?? 'development';
}

/** The fixed words of the site's addresses (the folders in src/app). Anything else may name a person. */
const ROUTE_WORDS = new Set([
  'account', 'acknowledgement', 'appointments', 'book', 'clinic-invitations', 'clinics', 'contact', 'delete', 'devices', 'doctors', 'family', 'hmo-cards',
  'notifications', 'password', 'payments', 'phone-alerts', 'privacy', 'profile', 'register', 'reset-password', 'return', 'search', 'sign-in', 'terms',
]);

/** `/doctors/juan-cruz?q=x` becomes `/doctors/*`. A route pattern (`/doctors/[id]`) stays as it is. */
export function templatePath(path: string): string {
  return (path.split(/[?#]/, 1)[0] ?? '')
    .split('/')
    .filter((part) => !/^\([\w-]+\)$/.test(part))
    .map((part) => (part === '' || part === '*' || ROUTE_WORDS.has(part) || /^\[{1,2}(\.{3})?\w+\]{1,2}$/.test(part) ? part : '*'))
    .join('/');
}

/** Error names that are code, not text. Any other name is reported as `Error`: `error.name` can hold anything. */
const ERROR_TYPES = new Set([
  'Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'URIError', 'EvalError', 'AggregateError', 'AbortError', 'TimeoutError',
  'NetworkError', 'NotFoundError', 'NotAllowedError', 'SecurityError', 'QuotaExceededError', 'InvalidStateError', 'DataCloneError',
  'ChunkLoadError', 'ApiError', 'SignInChanged', 'UnhandledRejection',
]);
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const LEVELS = new Set(['fatal', 'error', 'warning', 'info', 'debug']);

const matching = (value: unknown, pattern: RegExp): string | undefined => (typeof value === 'string' && pattern.test(value) ? value : undefined);
const number = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
const object = (value: unknown): Obj => (typeof value === 'object' && value !== null ? (value as Obj) : {});
const list = (value: unknown): Obj[] => (Array.isArray(value) ? value.map(object) : []);

/** The names a build gives its files: hashed chunks for the browser, script files for the server. */
const BUILT_FILES = [
  /^\/_next\/static\/chunks\/(turbopack-)?[0-9a-z_.~-]{13,}\.js$/,
  /^\/(\.next\/(dev\/)?server|node_modules)(\/[\w.@+~()[\]-]+)+\.[cm]?js$/,
];

/** Only the site's own built code and Node's: a page address (inline script, eval) is left out. */
function codeFile(name: unknown): string | undefined {
  if (typeof name !== 'string') return undefined;
  if (/^node:[a-z_/]+$/.test(name)) return name;
  const at = name.search(/\/(_next|\.next|node_modules)\//);
  const path = at < 0 ? '' : name.slice(at).split(/[?#]/, 1)[0]!;
  return BUILT_FILES.some((pattern) => pattern.test(path)) ? `app://${path}` : undefined;
}

/**
 * No variables, source lines or module paths: only where in the built code it happened. A stack starts with the
 * error's message, and the SDK reads any line shaped like a frame as one. So a frame needs a built file and a
 * position, and one whose position is written in the message is left out.
 */
function frames(raw: Obj[], message: unknown): Obj[] {
  const text = typeof message === 'string' ? message.replace(/:0+(?=\d)/g, ':') : '';
  return raw.flatMap((frame) => {
    const filename = codeFile(frame.filename);
    const lineno = number(frame.lineno);
    const colno = number(frame.colno);
    if (!filename || lineno === undefined || colno === undefined || text.includes(`:${lineno}:${colno}`)) return [];
    return [{
      filename,
      function: matching(frame.function, /^(?=.{1,100}$)(async |new )?[\w$<>]+(\.[\w$<>]+)*( \[as [\w$]+\])?$/),
      lineno,
      colno,
      in_app: typeof frame.in_app === 'boolean' ? frame.in_app : undefined,
    }];
  });
}

/**
 * V8 writes the message at the head of the stack when the error is made. If it is no longer the message the error
 * has, the check above cannot tell a line of the old one from a frame. Firefox and Safari put no message there.
 */
function staleStack(error: unknown, depth = 0): boolean {
  const { message, stack, cause, errors } = object(error);
  if (depth > 5) return true;
  if (typeof stack === 'string' && /^\s+at /m.test(stack)) {
    const at = typeof message === 'string' && message ? `${stack}\n`.indexOf(`${message}\n`) : -1;
    if (message ? at < 0 || stack.slice(0, at).includes('\n') : !/^[\w$]+\n/.test(stack)) return true;
  }
  return [cause, ...(Array.isArray(errors) ? errors : [])].some((inner) => inner instanceof Error && staleStack(inner, depth + 1));
}

/**
 * For `beforeSend`, the one place that still has the error itself. When a stack is stale, the browser drops the
 * function names; the server drops the frames, because a file name there can be any word too (verify-phone20 V-3).
 */
export function dropStaleNames<E extends { exception?: { values?: { stacktrace?: { frames?: { function?: string }[] } }[] } }>(event: E, error: unknown, runtime: Runtime = 'browser'): E {
  if (staleStack(error)) {
    for (const value of event.exception?.values ?? []) {
      if (runtime === 'node' && value.stacktrace) value.stacktrace.frames = [];
      for (const frame of value.stacktrace?.frames ?? []) delete frame.function;
    }
  }
  return event;
}

function exception(raw: Obj): Obj {
  const mechanism = object(raw.mechanism);
  return {
    type: ERROR_TYPES.has(raw.type as string) ? raw.type : 'Error',
    stacktrace: { frames: frames(list(object(raw.stacktrace).frames), raw.value) },
    mechanism: {
      type: matching(mechanism.type, /^[a-z0-9_.]{1,80}$/) ?? 'generic',
      handled: typeof mechanism.handled === 'boolean' ? mechanism.handled : undefined,
      exception_id: number(mechanism.exception_id),
      parent_id: number(mechanism.parent_id),
    },
  };
}

/** Of the trail before an error, only that the API was called: the method and the answer's status. */
function requestCrumbs(crumbs: Obj[]): Obj[] {
  return crumbs
    .filter((crumb) => (crumb.category === 'fetch' || crumb.category === 'xhr') && METHODS.has(object(crumb.data).method as string))
    .map((crumb) => ({
      timestamp: number(crumb.timestamp),
      category: crumb.category,
      type: 'http',
      data: { method: object(crumb.data).method, status_code: number(object(crumb.data).status_code) },
    }));
}

/** The report that leaves, or null when the event is not an error. Undefined fields are dropped when serialised. */
export function safeEvent(event: Obj, runtime: Runtime): Obj | null {
  const exceptions = list(object(event.exception).values);
  if (exceptions.length === 0) return null;
  const tags = object(event.tags);
  const sdk = object(event.sdk);
  const headers = object(object(event.request).headers);
  const userAgent = matching(headers['User-Agent'], /^.{1,400}$/);
  return {
    event_id: matching(event.event_id, /^[0-9a-f]{32}$/),
    timestamp: number(event.timestamp),
    platform: runtime === 'node' ? 'node' : 'javascript',
    level: LEVELS.has(event.level as string) ? event.level : 'error',
    environment: sentryEnvironment(),
    release: matching(process.env.NEXT_PUBLIC_SENTRY_RELEASE, /^[\w.@+-]{1,100}$/),
    // `never`: Sentry must not take the sender's address from the connection.
    sdk: { name: sdk.name, version: sdk.version, settings: { infer_ip: 'never' } },
    tags: {
      project: 'mediconnect-web',
      runtime,
      route: typeof tags.route === 'string' ? templatePath(tags.route) : undefined,
      // Next's hash of a server error, to find the same one in the server's own log.
      digest: matching(tags.digest, /^\d{1,20}(@E\d{1,6})?$/),
    },
    request: userAgent ? { headers: { 'User-Agent': userAgent } } : undefined,
    exception: { values: exceptions.map(exception) },
    breadcrumbs: requestCrumbs(list(event.breadcrumbs)),
  };
}

/** Error events only, rebuilt. Attachments, transactions, spans, sessions, logs, metrics and feedback are not sent. */
export function safeEnvelope(envelope: Envelope, runtime: Runtime): Envelope | null {
  const [header, items] = envelope as unknown as [Obj, [Obj, unknown][]];
  const safe = items.flatMap(([itemHeader, payload]) => {
    const event = itemHeader.type === 'event' ? safeEvent(object(payload), runtime) : null;
    return event ? [[{ type: 'event' }, event]] : [];
  });
  return safe.length ? ([{ event_id: header.event_id, sent_at: header.sent_at }, safe] as unknown as Envelope) : null;
}

/** What both runtimes start with. Call only when a DSN is set. */
export function sentryOptions<O>(runtime: Runtime, makeTransport: (options: O) => Transport) {
  return {
    dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
    environment: sentryEnvironment(),
    release: process.env.NEXT_PUBLIC_SENTRY_RELEASE,
    transport: (options: O): Transport => {
      const transport = makeTransport(options);
      return {
        flush: (timeout) => transport.flush(timeout),
        send: (envelope) => {
          const safe = safeEnvelope(envelope, runtime);
          return safe ? transport.send(safe) : Promise.resolve({});
        },
      };
    },
    // A second guard: the SDK is told not to collect in the first place.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: { request: { allow: ['User-Agent'] }, response: false },
      httpBodies: [],
      urlQueryParams: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
      frameContextLines: 0,
    },
    // No tracing (no sample rate), no session counts, and only the integrations each runtime names.
    defaultIntegrations: false as const,
    sendClientReports: false,
    tracePropagationTargets: [],
  };
}
