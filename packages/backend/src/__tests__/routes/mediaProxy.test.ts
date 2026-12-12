import express from 'express';
import request from 'supertest';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { Readable } from 'node:stream';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';

/**
 * In-process no-op rate limiter store (these tests exercise status mapping and
 * the negative-cache short-circuit, not rate limiting).
 */
vi.mock('../../middleware/rateLimitStore', () => ({
  RedisStore: class {
    init(): void {}
    async increment(): Promise<{ totalHits: number; resetTime: undefined }> {
      return { totalHits: 1, resetTime: undefined };
    }
    async decrement(): Promise<void> {}
    async resetKey(): Promise<void> {}
    async get(): Promise<undefined> {
      return undefined;
    }
  },
}));

/**
 * The route validates the caller-supplied URL with the real core SSRF guard
 * before touching cache state, which would resolve DNS for the fake test hosts.
 * Stub only `assertSafePublicUrl`; everything else in the module stays real.
 */
const assertSafePublicUrl = vi.fn();
vi.mock('@oxy.so/core/server', async () => {
  const actual = await vi.importActual<typeof import('@oxy.so/core/server')>('@oxy.so/core/server');
  return {
    ...actual,
    safeFetch: (...args: unknown[]) => safeFetch(...args),
    assertSafePublicUrl: (...args: unknown[]) => assertSafePublicUrl(...args),
  };
});

const cacheStore = vi.hoisted(() => ({
  lookupCacheRow: vi.fn(),
  bumpAccess: vi.fn(),
  recordAccessAndMaybeEnqueue: vi.fn(),
}));
vi.mock('../../services/media/mediaCache/cacheStore', () => ({
  lookupCacheRow: (...args: unknown[]) => cacheStore.lookupCacheRow(...args),
  bumpAccess: (...args: unknown[]) => cacheStore.bumpAccess(...args),
  recordAccessAndMaybeEnqueue: (...args: unknown[]) =>
    cacheStore.recordAccessAndMaybeEnqueue(...args),
}));

/**
 * The service client, built from the REAL SDK.
 *
 * The URL a cached object is served from is not this suite's invention: it is
 * whatever `OxyServices.getFileDownloadUrl` produces. Stubbing that with a
 * hand-written string is how the previous version of these tests asserted a
 * redirect production never once performed — the resolver they stood in for
 * failed 481 times out of 481 against the live API.
 */
const { contentAccess } = vi.hoisted(() => ({ contentAccess: vi.fn() }));
vi.mock('../../utils/oxyHelpers', async () => {
  const { OxyServer } =
    await vi.importActual<typeof import('@oxy.so/core/server')>('@oxy.so/core/server');
  const client = new OxyServer({ baseURL: 'http://oxy.test' });
  vi.spyOn(client.safety, 'contentAccess').mockImplementation(contentAccess);
  return {
    getServiceOxyClient: () => client,
    safetyRequesterFor: (req: { headers: { authorization: string } }) => ({
      accessToken: req.headers.authorization.replace(/^Bearer /, ''),
    }),
  };
});

/**
 * Cache front inert by default so most tests hit the remote-stream path. Only
 * the enablement flag is stubbed; the URL builder stays real.
 */
const mediaCacheEnabled = vi.hoisted(() => ({ value: false }));
vi.mock('../../services/media/mediaCache/oxyMediaStore', async () => {
  const actual = await vi.importActual<
    typeof import('../../services/media/mediaCache/oxyMediaStore')
  >('../../services/media/mediaCache/oxyMediaStore');
  return { ...actual, isMediaCacheEnabled: () => mediaCacheEnabled.value };
});

/**
 * Control the upstream response. Each test sets `nextStatus`; the mock returns a
 * minimal IncomingMessage-like EventEmitter with that status code.
 */
const safeFetch = vi.fn();

/** Control the negative cache (defaults: miss + no-op write). */
const isNegativelyCached = vi.fn().mockResolvedValue(false);
const markNegativelyCached = vi.fn().mockResolvedValue(undefined);
vi.mock('../../services/media/mediaCache/negativeCache', () => ({
  isNegativelyCached: (...args: unknown[]) => isNegativelyCached(...args),
  markNegativelyCached: (...args: unknown[]) => markNegativelyCached(...args),
}));

import mediaRoutes from '../../routes/media';
import { MEDIA_CACHE_MAX_VIDEO_BYTES } from '../../services/media/mediaCache/constants';
import { logger } from '../../utils/logger';

const app = express();
app.use('/media', mediaRoutes);

/** Build a fake non-redirect upstream response with the given status/headers. */
function fakeResponse(statusCode: number, headers: Record<string, string> = {}) {
  const response = new EventEmitter() as EventEmitter & {
    statusCode: number;
    headers: Record<string, string>;
    destroyed: boolean;
    resume: () => void;
    destroy: () => void;
    setTimeout: () => void;
    pipe: () => void;
  };
  response.statusCode = statusCode;
  response.headers = headers;
  response.destroyed = false;
  response.resume = vi.fn();
  response.destroy = vi.fn(() => {
    response.destroyed = true;
  });
  response.setTimeout = vi.fn();
  response.pipe = vi.fn();
  return response;
}

/**
 * A REAL streaming upstream response, needed whenever a test lets the route reach
 * `response.pipe(res)` — the `fakeResponse` above never emits `end`, so piping it
 * would hang the request.
 */
function streamingResponse(statusCode: number, headers: Record<string, string>, body: Buffer) {
  const stream = Readable.from([body]) as Readable & {
    statusCode: number;
    headers: Record<string, string>;
    setTimeout: () => void;
  };
  stream.statusCode = statusCode;
  stream.headers = headers;
  stream.setTimeout = (): void => {};
  return stream;
}

const REMOTE = 'https://remote.example/media/cat.jpg';

/** What the (mocked) Oxy store resolves a cached object to. */
const OXY_CDN_URL = 'https://cloud.oxy.so/oxyfile123';

/** What the stubbed core guard returns for an allowed URL. */
const ALLOWED_GUARD = { ok: true, ip: '203.0.113.10', family: 4 } as const;

beforeEach(() => {
  mediaCacheEnabled.value = false;
  assertSafePublicUrl.mockReset().mockResolvedValue(ALLOWED_GUARD);
  cacheStore.lookupCacheRow.mockReset().mockResolvedValue(undefined);
  cacheStore.bumpAccess.mockReset().mockResolvedValue(undefined);
  cacheStore.recordAccessAndMaybeEnqueue.mockReset().mockResolvedValue(true);
});

describe('GET /media/proxy — an abandoned request', () => {
  const path = `/media/proxy?url=${encodeURIComponent(REMOTE)}`;
  const body = Buffer.from('still available remotely');
  let server: http.Server | undefined;

  async function openViewer() {
    const observedApp = express();
    let onViewerClose!: () => void;
    const closed = new Promise<void>((resolve) => {
      onViewerClose = resolve;
    });
    observedApp.use(
      '/media',
      (_req, res, next) => {
        res.once('close', onViewerClose);
        next();
      },
      mediaRoutes,
    );
    server = observedApp.listen(0);
    await new Promise<void>((resolve) => server?.once('listening', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('test server did not bind');
    const pending = http.get({ port: address.port, path }, (res) => res.resume());
    pending.on('error', () => undefined);
    return {
      server,
      disconnect: async () => {
        pending.destroy();
        await closed;
      },
    };
  }

  beforeEach(() => {
    isNegativelyCached.mockReset().mockResolvedValue(false);
    markNegativelyCached.mockReset().mockResolvedValue(undefined);
    safeFetch.mockReset().mockImplementation(async () => ({
      response: streamingResponse(200, { 'content-type': 'image/jpeg' }, body),
      finalUrl: REMOTE,
    }));
  });

  afterEach(async () => {
    server?.closeAllConnections();
    if (server) await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = undefined;
  });

  it('skips the upstream fetch when the viewer closes during cache preflight', async () => {
    let continuePreflight!: (value: boolean) => void;
    isNegativelyCached.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        continuePreflight = resolve;
      }),
    );
    const viewer = await openViewer();
    await vi.waitFor(() => expect(isNegativelyCached).toHaveBeenCalledTimes(1));

    await viewer.disconnect();
    continuePreflight(false);

    // A live viewer can fetch the same URL. Only that request should read the
    // origin, even though the first viewer progressed through the same checks.
    const live = await request(viewer.server).get(path);
    expect(live.status).toBe(200);
    expect(live.body).toEqual(body);
    expect(safeFetch).toHaveBeenCalledTimes(1);
  });

  it('does not cache a disconnect as a failure for other viewers of that URL', async () => {
    let sawCancellation = false;
    let negative = false;
    safeFetch.mockImplementationOnce(
      (_url: string, { signal }: { signal: AbortSignal }) =>
        new Promise((_, reject) => {
          signal.addEventListener(
            'abort',
            () => {
              sawCancellation = true;
              reject(new Error('client aborted'));
            },
            { once: true },
          );
        }),
    );
    markNegativelyCached.mockImplementation(async () => {
      negative = true;
    });
    isNegativelyCached.mockImplementation(async () => negative);
    const viewer = await openViewer();
    await vi.waitFor(() => expect(safeFetch).toHaveBeenCalledTimes(1));

    await viewer.disconnect();

    expect(sawCancellation).toBe(true);
    const live = await request(viewer.server).get(path);
    expect(live.status).toBe(200);
    expect(live.body).toEqual(body);
    expect(markNegativelyCached).not.toHaveBeenCalled();
  });

  it('discards an upstream response that arrives after the viewer closed', async () => {
    const response = fakeResponse(200, { 'content-type': 'image/jpeg' });
    let headersArrived!: () => void;
    safeFetch.mockReturnValueOnce(
      new Promise((resolve) => {
        headersArrived = () => resolve({ response, finalUrl: REMOTE });
      }),
    );
    const viewer = await openViewer();
    await vi.waitFor(() => expect(safeFetch).toHaveBeenCalledTimes(1));

    await viewer.disconnect();
    headersArrived();

    await vi.waitFor(() => expect(response.destroy).toHaveBeenCalledOnce());
    expect(response.pipe).not.toHaveBeenCalled();
  });
});

describe('GET /media/proxy — upstream status mapping', () => {
  beforeEach(() => {
    safeFetch.mockReset();
    isNegativelyCached.mockReset().mockResolvedValue(false);
    markNegativelyCached.mockReset().mockResolvedValue(undefined);
  });

  it('maps an upstream 403 to our 404 (not 502) and negative-caches it', async () => {
    safeFetch.mockResolvedValue({
      response: fakeResponse(403),
      finalUrl: REMOTE,
    });

    const res = await request(app).get('/media/proxy').query({ url: REMOTE });

    expect(res.status).toBe(404);
    expect(markNegativelyCached).toHaveBeenCalledWith(REMOTE, 'client-error');
  });

  it('maps an upstream 404 to our 404 and negative-caches it', async () => {
    mediaCacheEnabled.value = true;
    safeFetch.mockResolvedValue({
      response: fakeResponse(404),
      finalUrl: REMOTE,
    });

    const res = await request(app).get('/media/proxy').query({ url: REMOTE });

    expect(res.status).toBe(404);
    expect(markNegativelyCached).toHaveBeenCalledWith(REMOTE, 'client-error');
    expect(cacheStore.recordAccessAndMaybeEnqueue).not.toHaveBeenCalled();
  });

  it('maps an upstream 410 (gone) to our 404', async () => {
    safeFetch.mockResolvedValue({
      response: fakeResponse(410),
      finalUrl: REMOTE,
    });

    const res = await request(app).get('/media/proxy').query({ url: REMOTE });

    expect(res.status).toBe(404);
    expect(markNegativelyCached).toHaveBeenCalledWith(REMOTE, 'client-error');
  });

  it('maps a genuine upstream 500 to 502 and does NOT negative-cache it', async () => {
    safeFetch.mockResolvedValue({
      response: fakeResponse(500),
      finalUrl: REMOTE,
    });

    const res = await request(app).get('/media/proxy').query({ url: REMOTE });

    expect(res.status).toBe(502);
    expect(markNegativelyCached).not.toHaveBeenCalled();
  });

  it('maps a genuine upstream 503 to 502 and does NOT negative-cache it', async () => {
    safeFetch.mockResolvedValue({
      response: fakeResponse(503),
      finalUrl: REMOTE,
    });

    const res = await request(app).get('/media/proxy').query({ url: REMOTE });

    expect(res.status).toBe(502);
    expect(markNegativelyCached).not.toHaveBeenCalled();
  });

  it('short-circuits to 404 from the negative cache without fetching upstream', async () => {
    isNegativelyCached.mockResolvedValue(true);

    const res = await request(app).get('/media/proxy').query({ url: REMOTE });

    expect(res.status).toBe(404);
    expect(safeFetch).not.toHaveBeenCalled();
  });

  it('negative-caches a connection failure as connection-error and returns 502', async () => {
    safeFetch.mockRejectedValue(new Error('ECONNREFUSED'));

    const res = await request(app).get('/media/proxy').query({ url: REMOTE });

    expect(res.status).toBe(502);
    expect(markNegativelyCached).toHaveBeenCalledWith(REMOTE, 'connection-error');
  });

  it('rejects an over-large declared body with 413 (not 502)', async () => {
    const huge = String(512 * 1024 * 1024);
    safeFetch.mockResolvedValue({
      response: fakeResponse(200, { 'content-type': 'image/jpeg', 'content-length': huge }),
      finalUrl: REMOTE,
    });

    const res = await request(app).get('/media/proxy').query({ url: REMOTE });

    expect(res.status).toBe(413);
  });

  describe('a video or a sound over the cap', () => {
    let server: http.Server | undefined;

    afterEach(async () => {
      server?.closeAllConnections();
      if (server) await new Promise<void>((resolve) => server?.close(() => resolve()));
      server = undefined;
    });

    /** The status and headers the viewer gets, read as soon as they arrive (the body never ends). */
    async function firstResponse(range?: string) {
      server = app.listen(0);
      await new Promise<void>((resolve) => server?.once('listening', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('test server did not bind');
      return new Promise<http.IncomingMessage>((resolve, reject) => {
        const viewer = http.get(
          {
            port: address.port,
            path: `/media/proxy?url=${encodeURIComponent(REMOTE)}`,
            headers: range ? { Range: range } : {},
          },
          (res) => {
            resolve(res);
            viewer.destroy();
          },
        );
        viewer.on('error', (error) => {
          if (!viewer.destroyed) reject(error);
        });
      });
    }

    /** An upstream declaring `length` bytes that sends its first one and stays open. */
    function openUpstream(status: number, headers: Record<string, string>) {
      const response = fakeResponse(status, headers);
      response.pipe = vi.fn((dest: NodeJS.WritableStream) => {
        dest.write(Buffer.from('x'));
        return dest;
      });
      return response;
    }

    // A 4K video from X is 631 MB: the browser's first request (`bytes=0-`)
    // declares all of it, and a refusal was "Video unavailable".
    const total = 631 * 1024 * 1024;

    it('relays a ranged video from its first byte however large the file', async () => {
      safeFetch.mockResolvedValue({
        response: openUpstream(206, {
          'content-type': 'video/mp4',
          'content-length': String(total),
          'content-range': `bytes 0-${total - 1}/${total}`,
        }),
        finalUrl: REMOTE,
      });

      const res = await firstResponse('bytes=0-');

      expect(res.statusCode).toBe(206);
      expect(res.headers['content-range']).toBe(`bytes 0-${total - 1}/${total}`);
      expect(res.headers['accept-ranges']).toBe('bytes');
    });

    it('relays an unranged request too (Android’s player asks for the file whole)', async () => {
      safeFetch.mockResolvedValue({
        response: openUpstream(200, {
          'content-type': 'video/mp4',
          'content-length': String(total),
        }),
        finalUrl: REMOTE,
      });

      const res = await firstResponse();

      expect(res.statusCode).toBe(200);
      expect(res.headers['content-length']).toBe(String(total));
    });

    it('relays a long sound the same way', async () => {
      safeFetch.mockResolvedValue({
        response: openUpstream(200, {
          'content-type': 'audio/mpeg',
          'content-length': String(total),
        }),
        finalUrl: REMOTE,
      });

      expect((await firstResponse()).statusCode).toBe(200);
    });

    it('never schedules a copy of a video over the copy cap', async () => {
      mediaCacheEnabled.value = true;
      safeFetch.mockResolvedValue({
        response: openUpstream(200, {
          'content-type': 'video/mp4',
          'content-length': String(total),
        }),
        finalUrl: REMOTE,
      });

      await firstResponse();

      expect(cacheStore.recordAccessAndMaybeEnqueue).not.toHaveBeenCalled();
    });
  });

  it('does NOT negative-cache request-specific 400 responses', async () => {
    safeFetch.mockResolvedValue({
      response: fakeResponse(400),
      finalUrl: REMOTE,
    });

    const res = await request(app)
      .get('/media/proxy')
      .set('Range', 'bytes=not-a-range')
      .query({ url: REMOTE });

    expect(res.status).toBe(404);
    expect(markNegativelyCached).not.toHaveBeenCalled();
  });

  it('does NOT negative-cache transient upstream 429 responses', async () => {
    safeFetch.mockResolvedValue({
      response: fakeResponse(429),
      finalUrl: REMOTE,
    });

    const res = await request(app).get('/media/proxy').query({ url: REMOTE });

    expect(res.status).toBe(404);
    expect(markNegativelyCached).not.toHaveBeenCalled();
  });

  it('does NOT negative-cache 4xx responses to ranged requests', async () => {
    safeFetch.mockResolvedValue({
      response: fakeResponse(403),
      finalUrl: REMOTE,
    });

    const res = await request(app)
      .get('/media/proxy')
      .set('Range', 'bytes=0-1')
      .query({ url: REMOTE });

    expect(res.status).toBe(404);
    expect(markNegativelyCached).not.toHaveBeenCalled();
  });

  it('does NOT negative-cache 4xx responses to conditional requests', async () => {
    safeFetch.mockResolvedValue({
      response: fakeResponse(404),
      finalUrl: REMOTE,
    });

    const res = await request(app)
      .get('/media/proxy')
      .set('If-None-Match', '"stale"')
      .query({ url: REMOTE });

    expect(res.status).toBe(404);
    expect(markNegativelyCached).not.toHaveBeenCalled();
  });

  it('does NOT use the URL-only negative cache for ranged requests', async () => {
    isNegativelyCached.mockResolvedValue(true);
    safeFetch.mockResolvedValue({
      response: fakeResponse(416),
      finalUrl: REMOTE,
    });

    const res = await request(app)
      .get('/media/proxy')
      .set('Range', 'bytes=999-1000')
      .query({ url: REMOTE });

    expect(res.status).toBe(416);
    expect(isNegativelyCached).not.toHaveBeenCalled();
    expect(safeFetch).toHaveBeenCalled();
  });

  it('relays a 416 range-not-satisfiable as 416', async () => {
    safeFetch.mockResolvedValue({
      response: fakeResponse(416, { 'content-range': 'bytes */1024' }),
      finalUrl: REMOTE,
    });

    const res = await request(app).get('/media/proxy').query({ url: REMOTE });

    expect(res.status).toBe(416);
    expect(markNegativelyCached).not.toHaveBeenCalled();
  });
});

/**
 * The cache front keys `FederatedMediaCache` rows on the caller-supplied string
 * and UPSERTS a `pending` row for any URL it has not seen. Nothing in the media
 * cache ever deletes a row (eviction drops the S3 object and keeps the row), so
 * an unauthenticated caller reaching the cache store with an arbitrary string is
 * a durable write primitive — and each junk row also consumes worker slots and
 * four backoff-spaced fetch attempts, starving genuine federated media.
 *
 * These assert the guard runs BEFORE any of that, with the cache ENABLED (the
 * only configuration in which the cache front is reachable — it is production's,
 * via `FEDERATION_MEDIA_CACHE_WRITE_ENABLED`).
 */
describe('GET /media/proxy — URL validated before any cache write', () => {
  beforeEach(() => {
    mediaCacheEnabled.value = true;
    safeFetch.mockReset();
    isNegativelyCached.mockReset().mockResolvedValue(false);
    markNegativelyCached.mockReset().mockResolvedValue(undefined);
  });

  it('rejects a blocked URL with 403 without reaching the cache store', async () => {
    assertSafePublicUrl.mockResolvedValue({ ok: false, reason: 'blocked private address' });

    const res = await request(app).get('/media/proxy').query({ url: 'http://127.0.0.1/internal' });

    expect(res.status).toBe(403);
    expect(cacheStore.recordAccessAndMaybeEnqueue).not.toHaveBeenCalled();
    expect(cacheStore.lookupCacheRow).not.toHaveBeenCalled();
    expect(cacheStore.bumpAccess).not.toHaveBeenCalled();
    expect(safeFetch).not.toHaveBeenCalled();
  });

  it('rejects a non-URL garbage string without reaching the cache store', async () => {
    assertSafePublicUrl.mockResolvedValue({ ok: false, reason: 'invalid url' });

    const res = await request(app).get('/media/proxy').query({ url: 'not-a-url-@@@' });

    expect(res.status).toBe(403);
    expect(cacheStore.recordAccessAndMaybeEnqueue).not.toHaveBeenCalled();
    expect(cacheStore.lookupCacheRow).not.toHaveBeenCalled();
  });

  it('rejects a blocked URL on a RANGED request too (the ranged branch also enqueues)', async () => {
    assertSafePublicUrl.mockResolvedValue({ ok: false, reason: 'blocked private address' });

    const res = await request(app)
      .get('/media/proxy')
      .set('Range', 'bytes=0-1')
      .query({ url: 'http://169.254.169.254/latest/meta-data' });

    expect(res.status).toBe(403);
    expect(cacheStore.recordAccessAndMaybeEnqueue).not.toHaveBeenCalled();
  });

  it('still records access and streams for an allowed URL', async () => {
    const imageBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
    safeFetch.mockResolvedValue({
      response: streamingResponse(200, { 'content-type': 'image/jpeg' }, imageBytes),
      finalUrl: REMOTE,
    });

    const res = await request(app).get('/media/proxy').query({ url: REMOTE });

    expect(res.status).toBe(200);
    expect(cacheStore.recordAccessAndMaybeEnqueue).toHaveBeenCalledWith(REMOTE);
  });

  it('resolves DNS exactly ONCE per request by handing hop 0 the validated guard', async () => {
    safeFetch.mockResolvedValue({
      response: streamingResponse(200, { 'content-type': 'image/jpeg' }, Buffer.from([0xff, 0xd8])),
      finalUrl: REMOTE,
    });

    await request(app).get('/media/proxy').query({ url: REMOTE });

    // The route validated once...
    expect(assertSafePublicUrl).toHaveBeenCalledTimes(1);
    // ...and passed that exact result through so the transport skips hop 0's
    // resolution instead of dialling DNS a second time on a 240 req/min endpoint.
    expect(safeFetch).toHaveBeenCalledWith(
      REMOTE,
      expect.objectContaining({ validated: ALLOWED_GUARD, maxRedirects: 3 }),
    );
  });
});

/**
 * `?variant=` lets a caller ask for a SIZED render of a remote image, which is
 * what stops a feed card from downloading a multi-megabyte original to fill a
 * ≤320px box (`mediaResolver` emits it on `thumbUrl`/`fullUrl` for federated
 * media). The route never resizes anything itself — the resize belongs to Oxy's
 * existing image pipeline — so the parameter is honoured by appending it to the
 * `cloud.oxy.so` redirect once the bytes are mirrored, and ignored until then.
 */
describe('GET /media/proxy — sized variants', () => {
  beforeEach(() => {
    mediaCacheEnabled.value = true;
    safeFetch.mockReset();
    isNegativelyCached.mockReset().mockResolvedValue(false);
    markNegativelyCached.mockReset().mockResolvedValue(undefined);
  });

  it('redirects a cached image to the SIZED Oxy render when a variant is asked for', async () => {
    cacheStore.lookupCacheRow.mockResolvedValue({
      state: 'cached',
      oxyFileId: 'oxyfile123',
      contentType: 'image/png',
    });

    const res = await request(app).get('/media/proxy').query({ url: REMOTE, variant: 'w320' });

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`${OXY_CDN_URL}?variant=w320`);
    expect(safeFetch).not.toHaveBeenCalled();
  });

  /**
   * The redirect must cost NO call to oxy-api.
   *
   * This is the whole defect. Serving a mirrored object used to ask
   * `GET /assets/:id/url` for its URL, and that route is behind oxy-api's
   * `authMiddleware`, which rejects any token without a `sessionId` claim — which
   * a service token has never had. Six hours of production traffic: 481 cache
   * fronts, 481 failed Oxy calls, ~4ms each. Every one of them fell through to
   * streaming the bytes from the third-party host, and the ones whose host was
   * already known-dead were answered 404: "Video unavailable" for media we hold.
   *
   * A public asset needs no permission to be named, so nothing is asked.
   */
  it('serves the mirrored copy without calling oxy-api at all', async () => {
    cacheStore.lookupCacheRow.mockResolvedValue({
      state: 'cached',
      oxyFileId: 'oxyfile123',
      contentType: 'video/mp4',
    });
    const warn = vi.spyOn(logger, 'warn');

    const res = await request(app).get('/media/proxy').query({ url: REMOTE });

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(OXY_CDN_URL);
    // No upstream stream, and no cache-front failure: the fallback never ran.
    expect(safeFetch).not.toHaveBeenCalled();
    expect(
      warn.mock.calls.some(([message]) =>
        String(message).includes('[MediaProxy] Cache front failed'),
      ),
    ).toBe(false);
    warn.mockRestore();
  });

  it('redirects to the un-sized original when no variant is asked for', async () => {
    cacheStore.lookupCacheRow.mockResolvedValue({
      state: 'cached',
      oxyFileId: 'oxyfile123',
      contentType: 'image/png',
    });

    const res = await request(app).get('/media/proxy').query({ url: REMOTE });

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(OXY_CDN_URL);
  });

  it('ignores a variant on cached NON-image media', async () => {
    // Oxy's variant taxonomy is an image one; `w320` of an mp4 is meaningless.
    // `resolveMediaRef` cannot make this call (it resolves a bare reference with
    // no type beside it), so the guard has to live where the type is known.
    cacheStore.lookupCacheRow.mockResolvedValue({
      state: 'cached',
      oxyFileId: 'oxyfile123',
      contentType: 'video/mp4',
    });

    const res = await request(app).get('/media/proxy').query({ url: REMOTE, variant: 'w320' });

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(OXY_CDN_URL);
  });

  it('never forwards an unrecognised variant to our CDN', async () => {
    // The value is appended to a cloud.oxy.so URL, so an unvalidated one would
    // let any caller mint arbitrary query strings against our own CDN.
    cacheStore.lookupCacheRow.mockResolvedValue({
      state: 'cached',
      oxyFileId: 'oxyfile123',
      contentType: 'image/png',
    });

    for (const variant of ['../../etc', 'w9999', 'hls_master', '', 'w320&x=1']) {
      const res = await request(app).get('/media/proxy').query({ url: REMOTE, variant });

      expect(res.status).toBe(302);
      expect(res.headers.location).toBe(OXY_CDN_URL);
    }
  });

  it('streams the original but only BRIEFLY caches it when a variant cannot be served', async () => {
    // Cache miss: we cannot produce the sized render, so the original is served
    // in its place. That response must expire quickly — caching it for a day
    // under a `variant` URL would pin the client to the full-size bytes long
    // after the mirror landed, turning a temporary miss into a permanent one.
    cacheStore.lookupCacheRow.mockResolvedValue(undefined);
    safeFetch.mockResolvedValue({
      response: streamingResponse(200, { 'content-type': 'image/jpeg' }, Buffer.from([0xff, 0xd8])),
      finalUrl: REMOTE,
    });

    const res = await request(app).get('/media/proxy').query({ url: REMOTE, variant: 'w320' });

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=300');
    expect(res.headers['cache-control']).not.toContain('immutable');
    // ...and the miss still enqueues the mirror that will satisfy the next one.
    expect(cacheStore.recordAccessAndMaybeEnqueue).toHaveBeenCalledWith(REMOTE);
  });

  it('keeps the long immutable cache directive for a plain (variant-less) stream', async () => {
    cacheStore.lookupCacheRow.mockResolvedValue(undefined);
    safeFetch.mockResolvedValue({
      response: streamingResponse(200, { 'content-type': 'image/jpeg' }, Buffer.from([0xff, 0xd8])),
      finalUrl: REMOTE,
    });

    const res = await request(app).get('/media/proxy').query({ url: REMOTE });

    expect(res.headers['cache-control']).toBe('public, max-age=86400, immutable');
  });
});

describe('GET /media/proxy — an error after the media headers', () => {
  it('is never cacheable: an upstream that fails before its first byte answers 502 no-store', async () => {
    const failing = new Readable({
      read() {
        this.destroy(new Error('upstream reset'));
      },
    }) as Readable & {
      statusCode: number;
      headers: Record<string, string>;
      setTimeout: () => void;
    };
    failing.statusCode = 200;
    failing.headers = {
      'content-type': 'image/jpeg',
      'content-length': '123456',
      etag: '"abc"',
    };
    failing.setTimeout = (): void => {};
    safeFetch.mockResolvedValue({ response: failing, finalUrl: REMOTE });

    const res = await request(app).get('/media/proxy').query({ url: REMOTE });

    // The public headers were set for the media before the upstream failed.
    // Kept, the 502 would be a cacheable error (`public, max-age=86400,
    // immutable`) that Cloudflare could pin under the media's URL for a day.
    expect(res.status).toBe(502);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.headers.etag).not.toBe('"abc"');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    expect(res.body).toEqual({ error: 'Upstream media unavailable' });
  });
});

describe('GET /media/proxy — cached byte ranges', () => {
  beforeEach(() => {
    mediaCacheEnabled.value = true;
    safeFetch.mockReset();
    isNegativelyCached.mockReset().mockResolvedValue(false);
    markNegativelyCached.mockReset().mockResolvedValue(undefined);
  });

  it('redirects a cached video range to the original without reading the remote host', async () => {
    cacheStore.lookupCacheRow.mockResolvedValue({
      state: 'cached',
      accessRefreshDue: true,
      oxyFileId: 'oxyfile123',
      contentType: 'video/mp4',
    });

    const response = await request(app)
      .get('/media/proxy')
      .query({ url: REMOTE })
      .set('Range', 'bytes=100-199');

    expect(response.status).toBe(302);
    expect(response.headers.location).toBe(OXY_CDN_URL);
    expect(cacheStore.bumpAccess).toHaveBeenCalledWith(REMOTE);
    expect(safeFetch).not.toHaveBeenCalled();
    expect(isNegativelyCached).not.toHaveBeenCalled();
  });

  it('serves repeated video requests without another write inside the refresh interval', async () => {
    cacheStore.lookupCacheRow.mockResolvedValue({
      state: 'cached',
      accessRefreshDue: false,
      oxyFileId: 'oxyfile123',
      contentType: 'video/mp4',
    });

    for (let index = 0; index < 10; index += 1) {
      const response = await request(app).get('/media/proxy').query({ url: REMOTE });
      expect(response.status).toBe(302);
      expect(response.headers.location).toBe(OXY_CDN_URL);
    }
    expect(cacheStore.lookupCacheRow).toHaveBeenCalledTimes(10);
    expect(cacheStore.bumpAccess).not.toHaveBeenCalled();
    expect(safeFetch).not.toHaveBeenCalled();
  });

  it('never applies an image variant to offsets in the original file', async () => {
    cacheStore.lookupCacheRow.mockResolvedValue({
      state: 'cached',
      oxyFileId: 'oxyfile123',
      contentType: 'image/png',
    });

    const response = await request(app)
      .get('/media/proxy')
      .query({ url: REMOTE, variant: 'w320' })
      .set('Range', 'bytes=0-1');

    expect(response.status).toBe(302);
    expect(response.headers.location).toBe(OXY_CDN_URL);
    expect(response.headers.vary.split(',').map((name: string) => name.trim())).toContain('Range');
    expect(safeFetch).not.toHaveBeenCalled();
  });

  it('streams the requested range from the origin on a cache miss and schedules caching', async () => {
    cacheStore.lookupCacheRow.mockResolvedValue(undefined);
    safeFetch.mockResolvedValue({
      response: streamingResponse(
        206,
        { 'content-type': 'video/mp4', 'content-range': 'bytes 2-5/10', 'content-length': '4' },
        Buffer.from('2345'),
      ),
      finalUrl: REMOTE,
    });

    const response = await request(app)
      .get('/media/proxy')
      .query({ url: REMOTE })
      .set('Range', 'bytes=2-5');

    expect(response.status).toBe(206);
    expect(response.headers['content-range']).toBe('bytes 2-5/10');
    expect(response.headers['content-length']).toBe('4');
    expect(response.body).toEqual(Buffer.from('2345'));
    expect(safeFetch).toHaveBeenCalledWith(
      REMOTE,
      expect.objectContaining({
        headers: expect.objectContaining({ Range: 'bytes=2-5' }),
        validated: ALLOWED_GUARD,
      }),
    );
    expect(cacheStore.recordAccessAndMaybeEnqueue).toHaveBeenCalledWith(REMOTE);
  });

  it('streams a small range without scheduling a copy of an over-limit video', async () => {
    const contentRange = `bytes 2-5/${MEDIA_CACHE_MAX_VIDEO_BYTES + 1}`;
    safeFetch.mockResolvedValue({
      response: streamingResponse(
        206,
        { 'content-type': 'video/mp4', 'content-range': contentRange, 'content-length': '4' },
        Buffer.from('2345'),
      ),
      finalUrl: REMOTE,
    });

    const response = await request(app)
      .get('/media/proxy')
      .query({ url: REMOTE })
      .set('Range', 'bytes=2-5');

    expect(response.status).toBe(206);
    expect(response.headers['content-range']).toBe(contentRange);
    expect(response.body).toEqual(Buffer.from('2345'));
    expect(cacheStore.recordAccessAndMaybeEnqueue).not.toHaveBeenCalled();
  });

  it('falls through to the origin if the cache lookup fails', async () => {
    cacheStore.lookupCacheRow.mockRejectedValue(new Error('cache unavailable'));
    safeFetch.mockResolvedValue({
      response: fakeResponse(416, { 'content-range': 'bytes */10' }),
      finalUrl: REMOTE,
    });

    const response = await request(app)
      .get('/media/proxy')
      .query({ url: REMOTE })
      .set('Range', 'bytes=20-30');

    expect(response.status).toBe(416);
    expect(response.headers['content-range']).toBe('bytes */10');
    expect(markNegativelyCached).not.toHaveBeenCalled();
  });
});

describe('supervised direct media boundary', () => {
  it('rejects unrated bytes before touching upstream or the public media cache', async () => {
    contentAccess.mockResolvedValueOnce({
      allowed: false,
      reason: 'unrated_content',
      policyVersion: '2',
    });
    safeFetch.mockClear();
    const response = await request(app)
      .get('/media/proxy')
      .query({ url: REMOTE })
      .set('Authorization', 'Bearer child-session');
    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ code: 'CONTENT_UNAVAILABLE', reason: 'unrated_content' });
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(cacheStore.lookupCacheRow).not.toHaveBeenCalled();
    expect(safeFetch).not.toHaveBeenCalled();
  });
  it('does not use public cached media when its current policy is unavailable', async () => {
    contentAccess.mockRejectedValueOnce(new Error('authority unavailable'));
    const response = await request(app)
      .get('/media/proxy')
      .query({ url: REMOTE })
      .set('Authorization', 'Bearer child-session');
    expect(response.status).toBe(503);
    expect(cacheStore.lookupCacheRow).not.toHaveBeenCalled();
  });
});
