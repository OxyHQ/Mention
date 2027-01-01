import { describe, it, expect, beforeEach, mock, spyOn, jest } from 'bun:test';
import { oxyTrustProxy } from '@oxy.so/core/server';
import express from 'express';
import request from 'supertest';
import https from 'node:https';
import { Readable } from 'node:stream';

import * as shellDocument from '../services/webshell/webShellDocument';
import { advanceTimersByTimeAsync } from './helpers/fakeTimers';
import {
  __apexProxyForTests,
  apexFrontendProxy,
  isApexHost,
  isApexWebPlaneRequest,
} from '../middleware/apexFrontendProxy';

/** SPA shell the mocked frontend CDN returns for any proxied request. */
const SPA_SHELL =
  '<!DOCTYPE html><html lang="en"><head><title>Mention</title></head>' +
  '<body><div id="root"></div><script src="/_expo/static/js/web/entry.js" defer></script></body></html>';

/**
 * Build an app that mirrors app.ts's relevant mount order: the host-gated root
 * welcome route, then the apex proxy, then stub API routes. The stub API routes let
 * us prove that on the apex host a colliding path (`/feed`) is proxied to the SPA
 * rather than hitting the API, while on the API host it hits the API.
 */
function makeApp() {
  const app = express();
  app.set('trust proxy', oxyTrustProxy);

  // Root welcome, host-gated exactly like app.ts.
  app.get('', (req, res, next) => {
    if (isApexHost(req)) return next();
    res.json({ who: 'api-welcome' });
  });

  app.use(apexFrontendProxy);

  // Stub API routes (only reached by the API host after the proxy no-ops).
  app.get('/feed', (_req, res) => res.json({ who: 'api-feed' }));
  app.get('/feed/item/:id', (req, res) => res.json({ who: 'api-feed-item', id: req.params.id }));

  return app;
}

/**
 * Stub the raw `http`/`https` client the proxy uses (NOT `fetch` — the proxy uses
 * Node's http client so the CDN's compressed bytes pass through undecoded). Returns
 * the request mock so tests can assert on the target URL / call count.
 */
function stubCdn(overrides?: {
  status?: number;
  cacheControl?: string;
  contentType?: string;
  fail?: boolean;
  headers?: Record<string, string>;
  body?: string;
}) {
  const requestMock = mock(
    (
      url: string | URL,
      _options: unknown,
      callback: (res: Readable & { statusCode?: number; headers?: Record<string, string> }) => void,
    ) => {
      const handlers: Record<string, (arg?: unknown) => void> = {};
      const clientReq = {
        on(event: string, handler: (arg?: unknown) => void) {
          handlers[event] = handler;
          return clientReq;
        },
        setTimeout() {
          return clientReq;
        },
        end() {
          if (overrides?.fail) {
            queueMicrotask(() => handlers.error?.(new Error('CDN unreachable')));
            return;
          }
          const incoming = new Readable({ read() {} }) as Readable & {
            statusCode?: number;
            headers?: Record<string, string>;
          };
          incoming.statusCode = overrides?.status ?? 200;
          incoming.headers = {
            'content-type': overrides?.contentType ?? 'text/html; charset=utf-8',
            'cache-control': overrides?.cacheControl ?? 'public, max-age=0, must-revalidate',
            ...overrides?.headers,
          };
          queueMicrotask(() => {
            callback(incoming);
            const body = overrides?.body ?? SPA_SHELL;
            if (body) incoming.push(Buffer.from(body));
            incoming.push(null);
          });
        },
        destroy() {
          return clientReq;
        },
      };
      return clientReq;
    },
  );
  // Only `https` is stubbed: the CDN origin is https, while supertest itself uses
  // `http.request` to reach the local Express app — mocking that would break it.
  spyOn(https, 'request').mockImplementation(requestMock as unknown as typeof https.request);
  return requestMock;
}

const APEX = 'mention.earth';
const API = 'api.mention.earth';
/** The alias hosts (`MENTION_WEB_ALIAS_ORIGINS` / `MENTION_API_ALIAS_ORIGINS` defaults). */
const ALIAS_APEX = 'mention.org';
const ALIAS_API = 'api.mention.org';

describe('apexFrontendProxy (host-aware reverse-proxy)', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
  });

  it('proxies apex `/` to the frontend CDN (SPA homepage, not the API welcome)', async () => {
    const fetchMock = stubCdn();

    const res = await request(makeApp()).get('/').set('X-Forwarded-Host', APEX);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.headers['cache-control']).toBe('no-cache');
    expect(res.headers.pragma).toBeUndefined();
    expect(res.headers.expires).toBeUndefined();
    expect(res.text).toContain('id="root"');
    expect(res.body.who).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://shell.mention.earth/');
  });

  // The shell Worker serves NOTHING without this header, so dropping it turns
  // every apex page into the bootable-but-empty 502 shell — a failure that looks
  // like a CDN outage and is not one. This asserts the header is presented at
  // all; its value comes from `MENTION_SHELL_ACCESS_KEY`, which the suite runs
  // without on purpose (see the allowlist comment in `vitest.config.ts`).
  it('presents the shell access header on every proxied request', async () => {
    const fetchMock = stubCdn();

    await request(makeApp()).get('/').set('X-Forwarded-Host', APEX);

    const sentHeaders = (fetchMock.mock.calls[0][1] as { headers: Record<string, string> }).headers;
    expect(sentHeaders).toHaveProperty('X-Mention-Shell-Key');
  });

  // A client must never be able to influence the credential this backend presents
  // to the shell: the header it sends is OURS, not something forwarded inward.
  it('ignores a client-supplied shell access header', async () => {
    const fetchMock = stubCdn();

    await request(makeApp())
      .get('/')
      .set('X-Forwarded-Host', APEX)
      .set('X-Mention-Shell-Key', 'attacker-supplied');

    const sentHeaders = (fetchMock.mock.calls[0][1] as { headers: Record<string, string> }).headers;
    expect(sentHeaders['X-Mention-Shell-Key']).not.toBe('attacker-supplied');
  });

  it('proxies an apex SPA route (`/explore`) to the CDN, preserving path + query', async () => {
    const fetchMock = stubCdn();

    const res = await request(makeApp()).get('/explore?tab=news').set('X-Forwarded-Host', APEX);

    expect(res.status).toBe(200);
    expect(res.text).toContain('id="root"');
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://shell.mention.earth/explore?tab=news');
  });

  it('proxies apex `/feed` to the SPA instead of hitting the API feed route', async () => {
    const fetchMock = stubCdn();

    const res = await request(makeApp()).get('/feed').set('X-Forwarded-Host', APEX);

    // No app route is `/feed`: the shell's not-found screen, with a real 404.
    expect(res.status).toBe(404);
    expect(res.text).toContain('id="root"');
    expect(res.body.who).toBeUndefined(); // NOT { who: 'api-feed' }
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://shell.mention.earth/feed');
  });

  it.each([
    '/random-garbage-xyz',
    '/notifications',
    '/notifications?filter=likes',
    '/notifications/pokes',
    '/notifications/private-mentions',
  ])('answers an unknown app path %s as a real 404, still with the app', async (pathname) => {
    stubCdn();

    const res = await request(makeApp()).get(pathname).set('X-Forwarded-Host', APEX);

    expect(res.status).toBe(404);
    expect(res.headers.location).toBeUndefined();
    expect(res.headers['x-robots-tag']).toBe('noindex');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.text).toContain('id="root"');
  });

  it('marks a signed-in tool noindex and leaves a content route to the app', async () => {
    stubCdn();
    const settings = await request(makeApp()).get('/settings').set('X-Forwarded-Host', APEX);
    expect(settings.status).toBe(200);
    expect(settings.headers['x-robots-tag']).toBe('noindex');

    stubCdn();
    const explore = await request(makeApp()).get('/explore').set('X-Forwarded-Host', APEX);
    expect(explore.status).toBe(200);
    expect(explore.headers['x-robots-tag']).toBeUndefined();
  });

  it('serves a moderation appeal screen from the shell with noindex, and no redirect', async () => {
    stubCdn();
    const res = await request(makeApp())
      .get('/moderation/appeal/stmt-1')
      .set('X-Forwarded-Host', APEX);
    expect(res.status).toBe(200);
    expect(res.headers.location).toBeUndefined();
    expect(res.headers['x-robots-tag']).toBe('noindex');
  });

  it('serves the Activity page from the shell with noindex', async () => {
    stubCdn();
    const res = await request(makeApp())
      .get('/activity?filter=likes')
      .set('X-Forwarded-Host', APEX);
    expect(res.status).toBe(200);
    expect(res.headers['x-robots-tag']).toBe('noindex');
    expect(res.text).toContain('id="root"');
  });

  it('forces immutable caching for content-hashed Expo assets', async () => {
    stubCdn({
      contentType: 'application/javascript',
      cacheControl: 'public, max-age=0, must-revalidate',
    });

    const res = await request(makeApp())
      .get('/_expo/static/js/web/entry-abc12345.js')
      .set('X-Forwarded-Host', APEX);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/javascript');
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  });

  it('forces immutable caching for content-hashed public font assets', async () => {
    stubCdn({ contentType: 'font/woff2', cacheControl: 'public, max-age=0, must-revalidate' });

    const res = await request(makeApp())
      .get('/fonts/BlomusModernus-Regular-19002cade532.woff2')
      .set('X-Forwarded-Host', APEX);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('font/woff2');
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  });

  it('returns a non-cacheable 404 when the SPA fallback appears at a static asset URL', async () => {
    stubCdn({ contentType: 'text/html; charset=utf-8' });

    const res = await request(makeApp())
      .get('/_expo/static/js/web/missing-deadbeef.js')
      .set('X-Forwarded-Host', APEX);

    expect(res.status).toBe(404);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.text).toBe('');
  });

  it.each(['/humans.txt', '/llms-ctx.txt', '/sitemap_index.xml'])(
    'answers a file that does not exist (%s) with a plain 404, never the app',
    async (path) => {
      const invalidate = spyOn(shellDocument, 'invalidateShellDocument');
      stubCdn({ contentType: 'text/html; charset=utf-8' });

      const res = await request(makeApp()).get(path).set('X-Forwarded-Host', APEX);

      expect(res.status).toBe(404);
      expect(res.headers['content-type']).toContain('text/plain');
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.text).toBe('Not found');
      expect(invalidate).not.toHaveBeenCalled();
    },
  );

  it('drops the held shell document when a hashed chunk it named is gone', async () => {
    const invalidate = spyOn(shellDocument, 'invalidateShellDocument');
    stubCdn({ contentType: 'text/html; charset=utf-8' });

    await request(makeApp())
      .get('/_expo/static/js/web/__common-deadbeef.js')
      .set('X-Forwarded-Host', APEX);

    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it('leaves the held shell document alone when a chunk is served', async () => {
    const invalidate = spyOn(shellDocument, 'invalidateShellDocument');
    stubCdn({ contentType: 'application/javascript' });

    await request(makeApp())
      .get('/_expo/static/js/web/__common-deadbeef.js')
      .set('X-Forwarded-Host', APEX);

    expect(invalidate).not.toHaveBeenCalled();
  });

  it('returns a non-cacheable 404 when the SPA fallback appears at a hashed font URL', async () => {
    stubCdn({ contentType: 'text/html; charset=utf-8' });

    const res = await request(makeApp())
      .get('/fonts/BlomusModernus-Regular-19002cade532.woff2')
      .set('X-Forwarded-Host', APEX);

    expect(res.status).toBe(404);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.text).toBe('');
  });

  it.each([
    [
      'a missing hashed asset the CDN answers as text',
      '/_expo/static/js/web/gone-deadbeef.js',
      404,
      'text/plain',
    ],
    [
      'a failing hashed font',
      '/fonts/BlomusModernus-Regular-19002cade532.woff2',
      500,
      'text/plain',
    ],
    ['a failing unhashed file', '/manifest.json', 503, 'application/json'],
  ])('never lets %s be cached', async (_label, path, status, contentType) => {
    stubCdn({
      status,
      contentType,
      cacheControl: 'public, max-age=31536000, immutable',
      body: '{}',
    });

    const res = await request(makeApp()).get(path).set('X-Forwarded-Host', APEX);

    expect(res.status).toBe(status);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it("forwards the browser's validators and relays a bodiless 304", async () => {
    const fetchMock = stubCdn({
      status: 304,
      contentType: 'application/manifest+json',
      cacheControl: 'public, max-age=60',
      headers: { etag: '"m-1"' },
      body: '',
    });

    const res = await request(makeApp())
      .get('/manifest.json')
      .set('X-Forwarded-Host', APEX)
      .set('If-None-Match', '"m-1"')
      .set('If-Modified-Since', 'Mon, 28 Sep 2026 10:00:00 GMT');

    const sent = (fetchMock.mock.calls[0][1] as { headers: Record<string, string> }).headers;
    expect(sent['If-None-Match']).toBe('"m-1"');
    expect(sent['If-Modified-Since']).toBe('Mon, 28 Sep 2026 10:00:00 GMT');
    expect(res.status).toBe(304);
    expect(res.headers.etag).toBe('"m-1"');
    expect(res.headers['cache-control']).toBe('public, max-age=60');
    expect(res.text).toBe('');
  });

  it('sends no validators the browser did not send', async () => {
    const fetchMock = stubCdn();

    await request(makeApp()).get('/explore').set('X-Forwarded-Host', APEX);

    const sent = (fetchMock.mock.calls[0][1] as { headers: Record<string, string> }).headers;
    expect(sent).not.toHaveProperty('If-None-Match');
    expect(sent).not.toHaveProperty('If-Modified-Since');
  });

  it('does NOT proxy the API host — `/feed/item/:id` still hits the API', async () => {
    const fetchMock = stubCdn();

    const res = await request(makeApp())
      .get('/feed/item/507f1f77bcf86cd799439011')
      .set('X-Forwarded-Host', API);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ who: 'api-feed-item', id: '507f1f77bcf86cd799439011' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does NOT proxy the API host root — `/` returns the API welcome', async () => {
    const fetchMock = stubCdn();

    const res = await request(makeApp()).get('/').set('X-Forwarded-Host', API);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ who: 'api-welcome' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does NOT proxy when there is no apex host at all (bare/unknown host)', async () => {
    const fetchMock = stubCdn();

    const res = await request(makeApp()).get('/feed'); // no X-Forwarded-Host → 127.0.0.1

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ who: 'api-feed' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // mention.org is the same web app on a second host. It is an alias of the canonical
  // web origin (`mention.earth` in this suite, as `config.web.origin` says), so a page the
  // shell would answer there is sent to the canonical host in one hop instead.
  it('sends the alias apex (`mention.org`) to the canonical origin instead of serving its shell', async () => {
    const fetchMock = stubCdn();

    for (const header of ['X-Forwarded-Host', 'Host']) {
      const res = await request(makeApp()).get('/explore?tab=latest').set(header, ALIAS_APEX);
      expect(res.status).toBe(301);
      expect(res.headers.location).toBe('https://mention.earth/explore?tab=latest');
      expect(res.headers.vary).toContain('Accept');
      expect(res.text).not.toContain('id="root"');
    }
    // The alias's shell is fetched only to learn it is a page; never relayed.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('serves a file at an alias host from the CDN, never redirected', async () => {
    const fetchMock = stubCdn({ contentType: 'image/png', body: 'png-bytes' });

    const res = await request(makeApp()).get('/icons/icon-192.png').set('Host', ALIAS_APEX);

    expect(res.status).toBe(200);
    expect(res.headers.location).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does NOT proxy the alias API host — `api.mention.org` is the API', async () => {
    const fetchMock = stubCdn();

    const root = await request(makeApp()).get('/').set('X-Forwarded-Host', ALIAS_API);
    const feed = await request(makeApp()).get('/feed').set('Host', ALIAS_API);

    expect(root.body).toEqual({ who: 'api-welcome' });
    expect(feed.body).toEqual({ who: 'api-feed' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers 405 for a non-GET/HEAD method on the apex host without proxying', async () => {
    const fetchMock = stubCdn();

    const res = await request(makeApp()).post('/feed').set('X-Forwarded-Host', APEX);

    expect(res.status).toBe(405);
    expect(res.headers.allow).toBe('GET, HEAD');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  describe('the Bloom document origin (X-Bloom-Document: parts)', () => {
    it("answers an app route's search policy as JSON without asking the shell origin", async () => {
      const cdn = stubCdn();

      const res = await request(makeApp())
        .get('/settings')
        .set('X-Forwarded-Host', ALIAS_APEX)
        .set('X-Bloom-Document', 'parts');

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe(
        'application/vnd.bloom.document+json; charset=utf-8',
      );
      expect(res.headers['x-robots-tag']).toBe('noindex');
      expect(res.headers['cache-control']).toBe('public, max-age=60, s-maxage=300');
      expect(res.headers.vary).toContain('X-Bloom-Document');
      const parts = JSON.parse(res.text);
      expect(parts).toEqual({ document: 'app', head: expect.any(String) });
      // The route's own title, never the build's bare brand.
      expect(parts.head).toContain('>Settings - Mention</title>');
      expect(cdn).not.toHaveBeenCalled();
    });

    it('serves a moderation appeal screen noindex, by header and by meta robots', async () => {
      const cdn = stubCdn();

      const res = await request(makeApp())
        .get('/moderation/appeal/stmt-1')
        .set('X-Forwarded-Host', APEX)
        .set('X-Bloom-Document', 'parts');

      expect(res.status).toBe(200);
      expect(res.headers.location).toBeUndefined();
      expect(res.headers['x-robots-tag']).toBe('noindex');
      expect(JSON.parse(res.text).head).toContain('name="robots" content="noindex,follow"');
      expect(cdn).not.toHaveBeenCalled();
    });

    it('carries the interface language `?hl=` asks for on an app route, and none when it does not', async () => {
      stubCdn();
      for (const [url, interfaceLang] of [
        ['/search?q=oxy&hl=ca', 'ca'],
        ['/search?q=oxy&hl=es', 'es'],
        ['/search?q=oxy&hl=xx', undefined],
        ['/search?q=oxy', undefined],
      ] as const) {
        const res = await request(makeApp())
          .get(url)
          .set('X-Forwarded-Host', ALIAS_APEX)
          .set('X-Bloom-Document', 'parts');
        expect(res.status).toBe(200);
        expect(JSON.parse(res.text).interfaceLang).toBe(interfaceLang);
      }
    });

    it('leaves the status to the Worker: a segment the Expo app lacks is still an app document', async () => {
      const cdn = stubCdn();

      const res = await request(makeApp())
        .get('/clips')
        .set('X-Forwarded-Host', APEX)
        .set('X-Bloom-Document', 'parts');

      expect(res.status).toBe(200);
      expect(JSON.parse(res.text).head).toContain('>Page not found - Mention</title>');
      expect(res.headers['x-robots-tag']).toBe('noindex');
      expect(cdn).not.toHaveBeenCalled();
    });

    it('says nothing against indexing a route the app indexes', async () => {
      stubCdn();

      const res = await request(makeApp())
        .get('/')
        .set('X-Forwarded-Host', APEX)
        .set('X-Bloom-Document', 'parts');

      expect(res.status).toBe(200);
      expect(res.headers['x-robots-tag']).toBeUndefined();
    });

    it('still asks the shell origin for a file, and answers its absence with a 404', async () => {
      const cdn = stubCdn({ contentType: 'text/html; charset=utf-8' });

      const res = await request(makeApp())
        .get('/humans.txt')
        .set('X-Forwarded-Host', APEX)
        .set('X-Bloom-Document', 'parts');

      expect(res.status).toBe(404);
      expect(cdn).toHaveBeenCalledTimes(1);
    });

    it('is ignored on the API host', async () => {
      const res = await request(makeApp())
        .get('/feed')
        .set('X-Forwarded-Host', API)
        .set('X-Bloom-Document', 'parts');

      expect(res.body.who).toBe('api-feed');
    });
  });

  it('fails soft with a 502 bootable shell when the CDN is unreachable', async () => {
    stubCdn({ fail: true });

    const res = await request(makeApp()).get('/explore').set('X-Forwarded-Host', APEX);

    expect(res.status).toBe(502);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.text).toContain('id="root"');
  });

  describe('isApexHost', () => {
    it('matches the apex via the first X-Forwarded-Host token', () => {
      const req = {
        headers: { 'x-forwarded-host': 'mention.earth, other.internal' },
        hostname: '',
      } as unknown as express.Request;
      expect(isApexHost(req)).toBe(true);
    });

    it('does not match the API host', () => {
      const req = {
        headers: { 'x-forwarded-host': 'api.mention.earth' },
        hostname: 'api.mention.earth',
      } as unknown as express.Request;
      expect(isApexHost(req)).toBe(false);
    });

    it('matches every alias apex host and none of the API hosts', () => {
      const requestFor = (host: string) =>
        ({ headers: { 'x-forwarded-host': host }, hostname: host }) as unknown as express.Request;
      expect(isApexHost(requestFor(ALIAS_APEX))).toBe(true);
      expect(isApexHost(requestFor('MENTION.ORG:443'))).toBe(true);
      expect(isApexHost(requestFor(ALIAS_API))).toBe(false);
      expect(isApexHost(requestFor('www.mention.org'))).toBe(false);
      expect(isApexHost(requestFor('mention.org.example'))).toBe(false);
    });

    it('ignores a :port suffix when matching', () => {
      const req = {
        headers: { 'x-forwarded-host': 'mention.earth:443' },
        hostname: '',
      } as unknown as express.Request;
      expect(isApexHost(req)).toBe(true);
    });
  });

  describe('isApexWebPlaneRequest', () => {
    function makeRequest(
      path: string,
      options: { host?: string; method?: string; accept?: string } = {},
    ): express.Request {
      const headers: Record<string, string> = {
        'x-forwarded-host': options.host ?? APEX,
      };
      if (options.accept) headers.accept = options.accept;
      return {
        headers,
        hostname: options.host ?? APEX,
        method: options.method ?? 'GET',
        path,
        header(name: string) {
          return headers[name.toLowerCase()];
        },
      } as unknown as express.Request;
    }

    it('exempts only browser GET/HEAD traffic on the apex', () => {
      expect(isApexWebPlaneRequest(makeRequest('/explore'))).toBe(true);
      expect(isApexWebPlaneRequest(makeRequest('/_expo/static/js/web/entry-deadbeef.js'))).toBe(
        true,
      );
      expect(isApexWebPlaneRequest(makeRequest('/explore', { method: 'HEAD' }))).toBe(true);
      expect(isApexWebPlaneRequest(makeRequest('/explore', { method: 'POST' }))).toBe(false);
      expect(isApexWebPlaneRequest(makeRequest('/explore', { host: API }))).toBe(false);
      expect(isApexWebPlaneRequest(makeRequest('/explore', { host: ALIAS_APEX }))).toBe(true);
      expect(isApexWebPlaneRequest(makeRequest('/explore', { host: ALIAS_API }))).toBe(false);
    });

    it('keeps federation, discovery, XRPC and media on the API limiter', () => {
      expect(isApexWebPlaneRequest(makeRequest('/ap/users/alice'))).toBe(false);
      expect(isApexWebPlaneRequest(makeRequest('/.well-known/webfinger'))).toBe(false);
      expect(isApexWebPlaneRequest(makeRequest('/xrpc/app.bsky.actor.getProfile'))).toBe(false);
      expect(isApexWebPlaneRequest(makeRequest('/media/proxy'))).toBe(false);
      expect(
        isApexWebPlaneRequest(makeRequest('/.well-known/webfinger', { host: ALIAS_APEX })),
      ).toBe(false);
      expect(isApexWebPlaneRequest(makeRequest('/ap/users/alice', { host: ALIAS_APEX }))).toBe(
        false,
      );
      expect(
        isApexWebPlaneRequest(makeRequest('/@alice', { accept: 'application/activity+json' })),
      ).toBe(false);
      expect(
        isApexWebPlaneRequest(
          makeRequest('/@alice', {
            accept: 'application/ld+json; profile="https://www.w3.org/ns/activitystreams"',
          }),
        ),
      ).toBe(false);
    });
  });
});

describe('apex proxy upstream deadline', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    jest.useFakeTimers();
  });

  /** An upstream that answers every request with a redirect after `delayMs`. */
  function stubRedirectingCdn(delayMs: number) {
    const destroyed: Error[] = [];
    const requestMock = mock(
      (
        url: string | URL,
        _options: unknown,
        callback: (
          res: Readable & { statusCode?: number; headers?: Record<string, string> },
        ) => void,
      ) => {
        const handlers: Record<string, (arg?: unknown) => void> = {};
        let timer: ReturnType<typeof setTimeout> | undefined;
        const clientReq = {
          on(event: string, handler: (arg?: unknown) => void) {
            handlers[event] = handler;
            return clientReq;
          },
          setTimeout() {
            return clientReq;
          },
          end() {
            timer = setTimeout(() => {
              const incoming = new Readable({ read() {} }) as Readable & {
                statusCode?: number;
                headers?: Record<string, string>;
              };
              incoming.statusCode = 302;
              incoming.headers = { location: `${String(url)}x` };
              callback(incoming);
              incoming.push(null);
            }, delayMs);
          },
          destroy(error?: Error) {
            if (timer) clearTimeout(timer);
            if (error) {
              destroyed.push(error);
              handlers.error?.(error);
            }
            return clientReq;
          },
        };
        return clientReq;
      },
    );
    spyOn(https, 'request').mockImplementation(requestMock as unknown as typeof https.request);
    return { requestMock, destroyed };
  }

  it('bounds the time to the final headers across redirect hops, not per hop', async () => {
    const { requestUpstream, PROXY_FETCH_TIMEOUT_MS } = __apexProxyForTests;
    // Each hop answers well inside the per-hop inactivity limit; together the
    // three would exceed it. The deadline must fire before the third hop ends.
    const hop = Math.floor(PROXY_FETCH_TIMEOUT_MS * 0.4);
    const { requestMock } = stubRedirectingCdn(hop);

    const pending = requestUpstream(
      'https://shell.mention.earth/a',
      { method: 'GET', headers: {} },
      3,
    );
    const outcome = pending.then(
      () => 'resolved',
      (error: Error) => error.message,
    );

    await advanceTimersByTimeAsync(PROXY_FETCH_TIMEOUT_MS + 1);

    expect(await outcome).toMatch(/did not answer within/);
    expect(requestMock.mock.calls.length).toBeLessThanOrEqual(3);
    jest.useRealTimers();
  });
});
