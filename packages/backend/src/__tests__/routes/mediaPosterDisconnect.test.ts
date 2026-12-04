import express from 'express';
import http from 'node:http';
import { PassThrough } from 'node:stream';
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

function fakeVideoResponse() {
  let signalReadingStarted: () => void = () => undefined;
  const readingStarted = new Promise<void>((resolve) => {
    signalReadingStarted = resolve;
  });

  const response = Object.assign(new PassThrough(), {
    statusCode: 200,
    headers: { 'content-type': 'video/mp4' },
    setTimeout: vi.fn(() => signalReadingStarted()),
    readingStarted,
  });
  vi.spyOn(response, 'destroy');
  return response;
}

async function readPosterInput(prefix: AsyncIterable<Buffer>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of prefix) chunks.push(chunk);
  return Buffer.concat(chunks);
}

describe('GET /media/poster — client disconnect cleanup', () => {
  let server: http.Server | undefined;

  beforeEach(() => {
    safeFetch.mockReset();
    extractPosterFrame.mockReset().mockImplementation(async (input: AsyncIterable<Buffer>) => {
      await readPosterInput(input);
      return { ok: true, jpeg: JPEG };
    });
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
    const { server } = await listen();
    const viewers = Array.from({ length: burstSize }, () =>
      request(server).get(POSTER_PATH).then(),
    );
    await upstreamResponses[0].readingStarted;
    await vi.waitFor(() => expect(rateLimitHit).toHaveBeenCalledTimes(viewers.length));
    for (const response of upstreamResponses.slice(0, opened)) {
      response.end(Buffer.from('video bytes'));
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
    fresh.end(Buffer.from('new video bytes'));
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
    upstreamResponse.end(Buffer.from('video bytes'));
    expect((await second).status).toBe(200);
    expect(safeFetch).toHaveBeenCalledTimes(1);
    expect(extractPosterFrame).toHaveBeenCalledTimes(1);
  });

  it('gives the decoder exactly the bounded prefix and closes the remaining upstream body', async () => {
    const upstreamResponse = fakeVideoResponse();
    safeFetch.mockResolvedValue({ response: upstreamResponse, finalUrl: REMOTE });
    const prefixLimit = 24 * 1024 * 1024;
    let input: Buffer | undefined;
    extractPosterFrame.mockImplementation(async (prefix: AsyncIterable<Buffer>) => {
      input = await readPosterInput(prefix);
      return { ok: true, jpeg: JPEG };
    });

    const { server } = await listen();
    const result = request(server).get(POSTER_PATH).then();
    await upstreamResponse.readingStarted;
    upstreamResponse.write(Buffer.from('head'));
    upstreamResponse.write(Buffer.alloc(prefixLimit, 7));

    expect((await result).status).toBe(200);
    expect(input?.length).toBe(prefixLimit);
    expect(input?.subarray(0, 5)).toEqual(Buffer.from([104, 101, 97, 100, 7]));
    expect(input?.at(-1)).toBe(7);
    expect(upstreamResponse.destroyed).toBe(true);
  });

  it('returns poster unavailable when the upstream closes during the prefix write', async () => {
    const upstreamResponse = fakeVideoResponse();
    safeFetch.mockResolvedValue({ response: upstreamResponse, finalUrl: REMOTE });

    const { server } = await listen();
    const result = request(server).get(POSTER_PATH).then();
    await upstreamResponse.readingStarted;
    upstreamResponse.write(Buffer.from('first chunk'));
    await vi.waitFor(() => expect(extractPosterFrame).toHaveBeenCalledTimes(1));
    upstreamResponse.destroy(new Error('upstream failed'));

    expect((await result).status).toBe(404);
  });
});
