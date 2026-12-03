import express from 'express';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

/** Keep the media cache front inert so the tests hit on-demand extraction. */
vi.mock('../../services/media/mediaCache/oxyMediaStore', () => ({
  isMediaCacheEnabled: () => false,
  cachedMediaCdnUrl: vi.fn(),
}));

/** In-process no-op rate limiter store. */
const rateLimitHit = vi.hoisted(() => vi.fn());
vi.mock('../../middleware/rateLimitStore', () => ({
  RedisStore: class {
    init(): void {}
    async increment(): Promise<{ totalHits: number; resetTime: undefined }> {
      rateLimitHit();
      return { totalHits: 1, resetTime: undefined };
    }
    async decrement(): Promise<void> {}
    async resetKey(): Promise<void> {}
    async get(): Promise<undefined> {
      return undefined;
    }
  },
}));

const extractPosterFrame = vi.fn();
vi.mock('../../utils/videoPoster', () => ({
  extractPosterFrame: (...args: unknown[]) => extractPosterFrame(...args),
}));

const safeFetch = vi.fn();
vi.mock('@oxy.so/core/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@oxy.so/core/server')>()),
  safeFetch: (...args: unknown[]) => safeFetch(...args),
}));

import mediaRoutes, { POSTER_CACHE_CONTROL } from '../../routes/media';
import { mediaResponseTags } from '../../services/media/mediaEdgeTags';

const REMOTE = 'https://remote.example/video.mp4';
const REDIRECT = 'https://cdn.remote.example/video.mp4';
const POSTER_PATH = `/media/poster?url=${encodeURIComponent(REMOTE)}`;
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

type FakeVideoResponse = EventEmitter & {
  statusCode: number;
  headers: Record<string, string>;
  destroyed: boolean;
  resume: () => void;
  destroy: () => void;
  setTimeout: () => void;
  /**
   * Resolves once the route has started reading this body — the point from which
   * a client disconnect is supposed to tear the upstream down.
   *
   * `readBoundedPrefix` arms the upstream idle timeout as its very first act, and
   * the response is already connected to the shared attempt by that point.
   */
  readingStarted: Promise<void>;
};

function fakeVideoResponse(): FakeVideoResponse {
  let signalReadingStarted: () => void = () => undefined;
  const readingStarted = new Promise<void>((resolve) => {
    signalReadingStarted = resolve;
  });

  const response = new EventEmitter() as FakeVideoResponse;
  response.statusCode = 200;
  response.headers = { 'content-type': 'video/mp4' };
  response.destroyed = false;
  response.resume = vi.fn();
  response.setTimeout = vi.fn(() => signalReadingStarted());
  response.destroy = vi.fn(() => {
    if (response.destroyed) return;
    response.destroyed = true;
    queueMicrotask(() => response.emit('error', new Error('upstream aborted')));
  });
  response.readingStarted = readingStarted;
  return response;
}

describe('GET /media/poster — client disconnect cleanup', () => {
  let server: http.Server | undefined;

  beforeEach(() => {
    safeFetch.mockReset();
    extractPosterFrame.mockReset();
    rateLimitHit.mockClear();
  });

  afterEach(async () => {
    if (!server) return;
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = undefined;
  });

  async function listen() {
    const app = express();
    app.use('/media', mediaRoutes);
    server = app.listen(0);
    await new Promise<void>((resolve) => server?.once('listening', resolve));
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('test server did not bind to a port');

    return { server, port: address.port };
  }

  function openPoster(port: number) {
    const req = http.get({ port, path: POSTER_PATH }, (res) => res.resume());
    req.on('error', () => undefined);
    return req;
  }

  it('aborts the upstream response and skips ffmpeg when the requester disconnects', async () => {
    const upstreamResponse = fakeVideoResponse();
    let capturedSignal: AbortSignal | undefined;
    safeFetch.mockImplementation(async (_url: string, options: { signal: AbortSignal }) => {
      capturedSignal = options.signal;
      return { response: upstreamResponse, finalUrl: REMOTE };
    });

    const { port } = await listen();
    const req = openPoster(port);

    // Disconnect only once the route is genuinely reading the upstream body.
    // A fixed timer here is a race the test can LOSE PERMANENTLY: on a loaded
    // machine the client can tear the connection down before the server has even
    // routed the request, so the route never runs, `capturedSignal` is never
    // assigned, and no amount of waiting below can recover — the assertion reads
    // `undefined` instead of `true`.
    await upstreamResponse.readingStarted;
    req.destroy();

    await vi.waitFor(() => {
      expect(capturedSignal?.aborted).toBe(true);
      expect(upstreamResponse.destroy).toHaveBeenCalled();
    });
    expect(extractPosterFrame).not.toHaveBeenCalled();
  });

  it('serves twelve simultaneous viewers with one fetch and decode, then forgets the result', async () => {
    const burstSize = 12;
    const upstreamResponses = Array.from({ length: burstSize }, fakeVideoResponse);
    let opened = 0;
    safeFetch.mockImplementation(async () => ({
      response: upstreamResponses[opened++],
      finalUrl: REDIRECT,
    }));
    extractPosterFrame.mockResolvedValue({ ok: true, jpeg: JPEG });

    const { server } = await listen();
    const viewers = Array.from({ length: burstSize }, () =>
      request(server).get(POSTER_PATH).then(),
    );
    await upstreamResponses[0].readingStarted;
    await vi.waitFor(() => expect(rateLimitHit).toHaveBeenCalledTimes(viewers.length));
    for (const response of upstreamResponses.slice(0, opened)) {
      response.emit('data', Buffer.from('video bytes'));
      response.emit('end');
    }

    for (const response of await Promise.all(viewers)) {
      expect(response.status).toBe(200);
      expect(response.body).toEqual(JPEG);
      expect(response.headers['cache-control']).toBe(POSTER_CACHE_CONTROL);
      expect(response.headers['cache-tag']).toBe(mediaResponseTags(REMOTE, REDIRECT).join(','));
    }
    expect(safeFetch).toHaveBeenCalledTimes(1);
    expect(extractPosterFrame).toHaveBeenCalledTimes(1);

    // A later miss should read the current version of the source.
    const fresh = fakeVideoResponse();
    safeFetch.mockResolvedValueOnce({ response: fresh, finalUrl: REDIRECT });
    const later = request(server).get(POSTER_PATH).then();
    await fresh.readingStarted;
    fresh.emit('data', Buffer.from('new video bytes'));
    fresh.emit('end');
    expect((await later).status).toBe(200);
    expect(safeFetch).toHaveBeenCalledTimes(2);
  });

  it('keeps the shared read alive when its original viewer disconnects', async () => {
    const upstreamResponse = fakeVideoResponse();
    let capturedSignal: AbortSignal | undefined;
    safeFetch.mockImplementation(async (_url: string, options: { signal: AbortSignal }) => {
      capturedSignal = options.signal;
      return { response: upstreamResponse, finalUrl: REMOTE };
    });
    extractPosterFrame.mockResolvedValue({ ok: true, jpeg: JPEG });

    const { port, server } = await listen();
    const first = openPoster(port);
    await upstreamResponse.readingStarted;
    const second = request(server).get(POSTER_PATH).then();
    await vi.waitFor(() => expect(rateLimitHit).toHaveBeenCalledTimes(2));
    const closed = new Promise<void>((resolve) => first.once('close', resolve));
    first.destroy();
    await closed;

    expect(capturedSignal?.aborted).toBe(false);
    expect(upstreamResponse.destroy).not.toHaveBeenCalled();
    upstreamResponse.emit('data', Buffer.from('video bytes'));
    upstreamResponse.emit('end');
    expect((await second).status).toBe(200);
    expect(safeFetch).toHaveBeenCalledTimes(1);
    expect(extractPosterFrame).toHaveBeenCalledTimes(1);
  });
});
