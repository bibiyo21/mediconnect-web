// The real browser SDK with the network replaced: what is asserted on is the whole serialised envelope.
// Every case is run twice. `plain` is the SDK without our protection: the marker must get out there, or
// the case proves nothing. `guarded` is what the site starts: the marker must not.
import {
  addBreadcrumb,
  addEventProcessor,
  breadcrumbsIntegration,
  captureException,
  captureFeedback,
  captureMessage,
  consoleIntegration,
  createTransport,
  flush,
  getCurrentScope,
  getGlobalScope,
  getIsolationScope,
  httpContextIntegration,
  init,
  linkedErrorsIntegration,
  type makeFetchTransport,
  setContext,
  setExtra,
  setTag,
  setUser,
  startSpan,
} from '@sentry/browser';
import { readdirSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sentryEnvironment, sentryOptions, templatePath } from '@/lib/sentry';
import { capture, start } from '@/lib/sentry.browser';

const MARKER = 'ZZTYPED';
// Not a real project: `.invalid` never resolves, and no test here reaches the network anyway.
const DSN = 'https://public@ingest.invalid/1';

let sent: string[] = [];
const transport: typeof makeFetchTransport = (options) =>
  createTransport(options, async ({ body }) => {
    sent.push(typeof body === 'string' ? body : new TextDecoder().decode(body));
    return { statusCode: 200 };
  });

/** The SDK's scopes are process-wide: each run starts from empty ones. */
const resetScopes = () => {
  for (const scope of [getCurrentScope(), getIsolationScope(), getGlobalScope()]) Object.assign(scope, new (scope.constructor as new () => object)());
};

beforeAll(() => {
  // Before any init, so that the SDK's fetch breadcrumb wraps this one.
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 422 })));
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterAll(() => vi.unstubAllGlobals());

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', DSN);
  resetScopes();
  window.history.replaceState(null, '', '/');
  document.body.innerHTML = '';
  sent = [];
});

const plain = (extra: object = {}) =>
  init({
    dsn: DSN,
    transport,
    defaultIntegrations: false,
    integrations: [breadcrumbsIntegration(), consoleIntegration(), httpContextIntegration(), linkedErrorsIntegration()],
    ...extra,
  });

async function envelopes(setUp: () => void, plant: () => unknown): Promise<string> {
  setUp();
  await plant();
  await flush(2000);
  return sent.join('\n');
}

const boom = () => capture(new TypeError('boom'));

/** Adds to the finished event what a library, an integration or a later change could put on it. */
const onEvent = (change: (event: Record<string, any>) => void) => () => { // eslint-disable-line @typescript-eslint/no-explicit-any
  addEventProcessor((event) => {
    change(event);
    return event;
  });
  boom();
};

const places: [string, () => unknown][] = [
  ['the error message', () => capture(new Error(`no HMO called ${MARKER}`))],
  ['the error name', () => capture(Object.assign(new Error('x'), { name: MARKER }))],
  ['the message of the cause', () => capture(new Error('x', { cause: new Error(MARKER) }))],
  ['a message line shaped like a stack frame', () => capture(new Error(`x\n    at ${MARKER} (memo:1:1)`))],
  ['a thrown string', () => capture(MARKER)],
  ['a thrown object', () => capture({ memberName: MARKER })],
  ['the page path', () => { window.history.replaceState(null, '', `/doctors/${MARKER}`); boom(); }],
  ['the query and fragment', () => { window.history.replaceState(null, '', `/search?q=${MARKER}#${MARKER}`); boom(); }],
  ['the referrer', () => { vi.spyOn(document, 'referrer', 'get').mockReturnValueOnce(`https://site.test/?q=${MARKER}`); boom(); }],
  ['a fetch breadcrumb', async () => { await fetch(`https://api.test/search?q=${MARKER}`, { method: 'POST', body: MARKER }); boom(); }],
  ['console output', () => { console.log('typed', MARKER); boom(); }],
  ['a click', () => {
    document.body.innerHTML = `<button aria-label="${MARKER}" title="${MARKER}">${MARKER}</button>`;
    document.querySelector('button')!.click();
    boom();
  }],
  ['a navigation breadcrumb', () => { addBreadcrumb({ category: 'navigation', data: { from: `/search?q=${MARKER}`, to: `/doctors/${MARKER}` } }); boom(); }],
  ['a breadcrumb message', () => { addBreadcrumb({ category: 'fetch', message: MARKER, data: { method: MARKER, status_code: MARKER } }); boom(); }],
  ['the user', () => { setUser({ id: MARKER, email: `${MARKER}@x.test`, ip_address: MARKER, username: MARKER }); boom(); }],
  ['a tag', () => { setTag('member', MARKER); boom(); }],
  ['the route and digest tags', () => captureException(new Error('x'), { tags: { route: `/doctors/${MARKER}`, digest: MARKER } })],
  ['extra data', () => { setExtra('form', { name: MARKER }); boom(); }],
  ['a context', () => { setContext('form', { name: MARKER }); boom(); }],
  ['an attachment', () => { getCurrentScope().addAttachment({ filename: `${MARKER}.png`, data: MARKER }); boom(); }],
  ['request headers, cookies, body and query', onEvent((event) => {
    event.request = {
      url: `https://site.test/x?q=${MARKER}`,
      query_string: `q=${MARKER}`,
      cookies: { session: MARKER },
      data: { name: MARKER },
      headers: { Authorization: `Bearer ${MARKER}`, Cookie: MARKER, Referer: MARKER, 'X-Account-Id': MARKER },
    };
  })],
  ['stack frame variables, source lines and paths', onEvent((event) => {
    event.exception.values[0].stacktrace = {
      frames: [{
        filename: `https://site.test/doctors/${MARKER}`, abs_path: MARKER, module: MARKER, function: `onClick ("${MARKER}")`,
        vars: { name: MARKER }, context_line: MARKER, pre_context: [MARKER], post_context: [MARKER],
      }],
    };
  })],
  ['the mechanism data', onEvent((event) => { event.exception.values[0].mechanism = { type: 'generic', data: { target: MARKER } }; })],
  ['other event fields', onEvent((event) => {
    Object.assign(event, {
      message: MARKER, logentry: { message: MARKER }, transaction: MARKER, server_name: MARKER, fingerprint: [MARKER],
      modules: { [MARKER]: '1' }, breadcrumbs: [{ category: 'ui.input', message: MARKER }], threads: { values: [{ name: MARKER }] },
    });
  })],
  ['a captured message', () => captureMessage(MARKER)],
  ['user feedback', () => captureFeedback({ message: MARKER, email: `${MARKER}@x.test` })],
];

describe('nothing typed or personal leaves the browser', () => {
  it.each(places)('%s', async (_, plant) => {
    expect(await envelopes(() => plain(), plant)).toContain(MARKER);

    resetScopes();
    window.history.replaceState(null, '', '/');
    sent = [];
    expect(await envelopes(() => start(transport), plant)).not.toContain(MARKER);
  });

  it('sends no transaction or span, even if somebody turns tracing on', async () => {
    const plant = () => startSpan({ name: `search ${MARKER}`, forceTransaction: true, attributes: { 'url.full': `/search?q=${MARKER}` } }, () => {});
    const tracing = { tracesSampleRate: 1, traceLifecycle: 'static' as const };

    expect(await envelopes(() => plain(tracing), plant)).toContain(MARKER);
    sent = [];
    expect(await envelopes(() => init({ ...sentryOptions('browser', transport), ...tracing }), plant)).toBe('');
    expect(await envelopes(() => start(transport), plant)).toBe('');
  });
});

describe('what a report does carry', () => {
  it('keeps enough to find the fault', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_ENVIRONMENT', 'staging');
    vi.stubEnv('NEXT_PUBLIC_SENTRY_RELEASE', 'abc123');
    const body = await envelopes(() => start(transport), async () => {
      window.history.replaceState(null, '', '/doctors/juan-cruz?q=x');
      await fetch('https://api.test/appointments', { method: 'POST' });
      const error = Object.assign(new TypeError('boom'), { digest: '123456' });
      error.stack = 'TypeError: boom\n    at submit (https://site.test/_next/static/chunks/app.js?v=1:2:30)';
      capture(error);
    });

    const [header, itemHeader, event] = body.split('\n').map((line) => JSON.parse(line));
    expect(Object.keys(header).sort()).toEqual(['event_id', 'sent_at']);
    expect(itemHeader).toEqual({ type: 'event' });
    expect(event).toMatchObject({
      level: 'error',
      environment: 'staging',
      release: 'abc123',
      sdk: { settings: { infer_ip: 'never' } },
      tags: { project: 'mediconnect-web', runtime: 'browser', route: '/doctors/*', digest: '123456' },
      request: { headers: { 'User-Agent': navigator.userAgent } },
      breadcrumbs: [{ category: 'fetch', data: { method: 'POST', status_code: 422 } }],
    });
    expect(event.exception.values[0]).toMatchObject({
      type: 'TypeError',
      stacktrace: { frames: [{ filename: 'app:///_next/static/chunks/app.js', function: 'submit', lineno: 2, colno: 30 }] },
    });
    expect(event.exception.values[0]).not.toHaveProperty('value');
  });
});

describe('route patterns and environment', () => {
  it('knows every fixed word in the site’s addresses', () => {
    const folders = readdirSync('src/app', { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^[a-z-]+$/.test(entry.name))
      .map((entry) => entry.name);
    expect(folders.length).toBeGreaterThan(10);
    for (const word of folders) expect(templatePath(`/${word}`)).toBe(`/${word}`);
  });

  it('replaces the rest, and keeps route patterns', () => {
    expect(templatePath('/clinics/st-lukes/?page=2')).toBe('/clinics/*/');
    expect(templatePath('/(patient)/account/appointments/[id]')).toBe('/account/appointments/[id]');
  });

  it('falls back to development for an unknown environment', () => {
    expect(sentryEnvironment('prod')).toBe('development');
    expect(sentryEnvironment('production')).toBe('production');
  });
});
