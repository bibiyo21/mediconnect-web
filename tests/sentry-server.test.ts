// @vitest-environment node
// The real Node SDK with the network replaced, driven through Next's onRequestError hook.
import {
  captureException,
  contextLinesIntegration,
  createTransport,
  flush,
  getCurrentScope,
  getGlobalScope,
  getIsolationScope,
  init,
  linkedErrorsIntegration,
  type makeNodeTransport,
  requestDataIntegration,
  setUser,
} from '@sentry/node';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { onRequestError } from '@/instrumentation';
import { start } from '@/lib/sentry.server';

const MARKER = 'ZZTYPED';
const DSN = 'https://public@ingest.invalid/1';

let sent: string[] = [];
const transport: typeof makeNodeTransport = (options) =>
  createTransport(options, async ({ body }) => {
    sent.push(typeof body === 'string' ? body : new TextDecoder().decode(body));
    return { statusCode: 200 };
  });

/** The SDK's scopes are process-wide: each run starts from empty ones. */
const resetScopes = () => {
  for (const scope of [getCurrentScope(), getIsolationScope(), getGlobalScope()]) Object.assign(scope, new (scope.constructor as new () => object)());
};

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', DSN);
  vi.stubEnv('NEXT_RUNTIME', 'nodejs');
  resetScopes();
  sent = [];
});

/** What Next passes for a failed server render: the address asked for and the pattern it matched. */
const fail = (error: unknown) =>
  onRequestError(
    error,
    { path: `/doctors/${MARKER}?q=${MARKER}`, method: 'GET', headers: { cookie: `session=${MARKER}`, referer: MARKER } },
    { routerKind: 'App Router', routePath: '/doctors/[id]', routeType: 'render', revalidateReason: undefined },
  );

const places: [string, () => void, () => unknown][] = [
  ['the error message and its cause', () => {}, () => new Error(`no doctor ${MARKER}`, { cause: new Error(MARKER) })],
  ['the request’s address, headers, cookies and body', () => {
    getIsolationScope().setSDKProcessingMetadata({
      normalizedRequest: { url: `http://site.test/doctors/${MARKER}`, query_string: `q=${MARKER}`, headers: { cookie: MARKER, authorization: MARKER }, data: MARKER },
    });
  }, () => new Error('x')],
  ['the user', () => setUser({ id: MARKER, ip_address: MARKER }), () => new Error('x')],
  ['a message line shaped like a frame of the site’s code', () => {}, () => new Error(`x\n    at ${MARKER} (https://a/_next/${MARKER}.js:3:4)`)],
  ['a message line naming a file of the server', () => {}, () => new Error(`x\n    at ${MARKER} (/a/node_modules/${MARKER}.js:3:4)`)],
  ['a frame-shaped line in a message that was changed afterwards', () => {}, () => {
    const error = new Error(`x\n    at ${MARKER} (/a/node_modules/next/x.js:3:4)`);
    void error.stack;
    error.message = 'y';
    return error;
  }],
  ['a file name from a message that was changed afterwards', () => {}, () => {
    const error = new Error(`x\n    at f (/a/node_modules/${MARKER}.js:3:4)`);
    void error.stack;
    error.message = 'y';
    return error;
  }],
  // The source lines around the throw are this file, marker and all.
  ['source lines', () => {}, () => new Error('x') /* ZZTYPED */],
];

describe('nothing typed or personal leaves the server', () => {
  it.each(places)('%s', async (_, setUp, error) => {
    init({ dsn: DSN, transport, defaultIntegrations: false, integrations: [requestDataIntegration(), linkedErrorsIntegration(), contextLinesIntegration()] });
    setUp();
    captureException(error());
    await flush(2000);
    expect(sent.join('\n')).toContain(MARKER);

    resetScopes();
    sent = [];
    start(transport);
    setUp();
    await fail(error());
    await flush(2000);
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toContain(MARKER);
  });

  it('reports the matched route, the digest and no address', async () => {
    start(transport);
    await fail(Object.assign(new RangeError('x'), { digest: '42' }));
    await flush(2000);
    const event = JSON.parse(sent[0]!.split('\n')[2]!);
    expect(event.tags).toEqual({ project: 'mediconnect-web', runtime: 'node', route: '/doctors/[id]', digest: '42' });
    expect(event.exception.values[0].type).toBe('RangeError');
    expect(event).not.toHaveProperty('request');
    expect(event).not.toHaveProperty('server_name');
    expect(event).not.toHaveProperty('contexts');
  });

  it('keeps the frames of the server’s own files', async () => {
    start(transport);
    const error = new TypeError('boom');
    error.stack = 'TypeError: boom\n    at DoctorPage (/srv/web/.next/server/chunks/ssr/[root-of-the-server]__1cakrdskje-do._.js:2:30)';
    await fail(error);
    await flush(2000);
    expect(JSON.parse(sent[0]!.split('\n')[2]!).exception.values[0].stacktrace.frames).toEqual([
      expect.objectContaining({ filename: 'app:///.next/server/chunks/ssr/[root-of-the-server]__1cakrdskje-do._.js', function: 'DoctorPage', lineno: 2, colno: 30 }),
    ]);
  });

  it('does nothing without a DSN', async () => {
    start(transport);
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', '');
    await fail(new Error('x'));
    await flush(2000);
    expect(sent).toEqual([]);
  });
});
