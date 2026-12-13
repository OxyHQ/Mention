/**
 * `/media/poster` remembers a source that gave no poster: the next viewer is answered 404 at once instead of paying the whole
 * attempt again (a prefix download and an ffmpeg pass, up to the 20 s deadline the app's requests timed out on). A lasting answer
 * (not a video, gone, no frame in the prefix) is remembered for the proxy's 4xx window, one that may pass (unreachable, ffmpeg
 * timed out) for its short one; a poster made is never remembered as missing.
 */
import express from 'express';
import request from 'supertest';
import { PassThrough } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../services/media/mediaCache/oxyMediaStore', () => ({
  isMediaCacheEnabled: () => false,
  cachedMediaCdnUrl: vi.fn(),
}));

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

const memo = vi.hoisted(() => ({ marked: new Map<string, string>() }));
vi.mock('../../services/media/mediaCache/negativeCache', () => ({
  isNegativelyCached: async () => false,
  markNegativelyCached: async () => undefined,
  isPosterNegativelyCached: async (url: string) => memo.marked.has(url),
  markPosterNegativelyCached: async (url: string, kind: string) => {
    memo.marked.set(url, kind);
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

import mediaRoutes from '../../routes/media';

const REMOTE = 'https://remote.example/video.mp4';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

function upstream(contentType: string, statusCode = 200) {
  const response = Object.assign(new PassThrough(), {
    statusCode,
    headers: { 'content-type': contentType },
    setTimeout: vi.fn(),
  });
  response.end(Buffer.from('bytes'));
  return { response, finalUrl: REMOTE };
}

async function drain(prefix: AsyncIterable<Buffer>): Promise<void> {
  for await (const _ of prefix) {
    // read the prefix as ffmpeg would
  }
}

const app = express();
app.use('/media', mediaRoutes);
const poster = () => request(app).get('/media/poster').query({ url: REMOTE });

describe('GET /media/poster — a source that gave no poster', () => {
  beforeEach(() => {
    memo.marked.clear();
    safeFetch.mockReset();
    extractPosterFrame.mockReset();
  });

  it('answers the next viewer 404 at once when the video had no frame in its prefix', async () => {
    safeFetch.mockResolvedValue(upstream('video/mp4'));
    extractPosterFrame.mockImplementation(async (prefix: AsyncIterable<Buffer>) => {
      await drain(prefix);
      return { ok: false, reason: 'no-frame' };
    });

    expect((await poster()).status).toBe(404);
    expect(memo.marked.get(REMOTE)).toBe('client-error');

    expect((await poster()).status).toBe(404);
    expect(safeFetch).toHaveBeenCalledTimes(1);
    expect(extractPosterFrame).toHaveBeenCalledTimes(1);
  });

  it('remembers a source that is not a video, and one gone upstream, as lasting', async () => {
    safeFetch.mockResolvedValueOnce(upstream('image/jpeg'));
    expect((await poster()).status).toBe(415);
    expect(memo.marked.get(REMOTE)).toBe('client-error');

    memo.marked.clear();
    safeFetch.mockResolvedValueOnce(upstream('video/mp4', 404));
    expect((await poster()).status).toBe(404);
    expect(memo.marked.get(REMOTE)).toBe('client-error');
  });

  it('remembers a decoder that timed out, or a source it could not reach, only briefly', async () => {
    safeFetch.mockResolvedValueOnce(upstream('video/mp4'));
    extractPosterFrame.mockImplementationOnce(async (prefix: AsyncIterable<Buffer>) => {
      await drain(prefix);
      return { ok: false, reason: 'timeout' };
    });
    expect((await poster()).status).toBe(404);
    expect(memo.marked.get(REMOTE)).toBe('connection-error');

    memo.marked.clear();
    safeFetch.mockRejectedValueOnce(new Error('ECONNRESET'));
    expect((await poster()).status).toBe(404);
    expect(memo.marked.get(REMOTE)).toBe('connection-error');
  });

  it('never remembers a poster that was made', async () => {
    safeFetch.mockResolvedValue(upstream('video/mp4'));
    extractPosterFrame.mockImplementation(async (prefix: AsyncIterable<Buffer>) => {
      await drain(prefix);
      return { ok: true, jpeg: JPEG };
    });
    expect((await poster()).status).toBe(200);
    expect(memo.marked.has(REMOTE)).toBe(false);
  });
});
