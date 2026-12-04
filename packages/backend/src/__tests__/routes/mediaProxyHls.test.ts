import express from 'express';
import request from 'supertest';
import { EventEmitter } from 'node:events';
import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * `/media/proxy` serving an HLS playlist.
 *
 * Two things are load-bearing and both are asserted through the real route:
 * that a playlist content type is ACCEPTED at all (it used to 415, which is what
 * made every federated Bluesky video unplayable), and that what comes back is
 * REWRITTEN — a 200 carrying a playlist whose segments still point at the remote
 * CDN is not a fix, it just moves the failure into the player.
 */

/**
 * The playlist-component signature derives its key from `MENTION_PRIVATE_KEY`,
 * which config reads at import time — so it has to be in place before any module
 * under test loads. `vi.hoisted` is the only hook that runs that early. The
 * signing trio must be set together or config rejects it.
 */
vi.hoisted(() => {
  process.env.MENTION_DID = 'did:web:mention.test';
  process.env.MENTION_PRIVATE_KEY = 'test-federation-private-key';
  process.env.MENTION_PUBLIC_KEY = 'test-federation-public-key';
});

/** In-process no-op rate limiter store (rate limiting is not under test). */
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
 * The route pre-validates the caller-supplied URL with the real core guard, which
 * would resolve DNS for the Bluesky hosts these fixtures name. Stub only that
 * function and the transport (`safeFetch`, below); the rest of `@oxy.so/core/server`
 * stays real. Per-hop SSRF blocking is `safeFetch`'s, proven by the SDK's own tests.
 */
vi.mock('@oxy.so/core/server', async () => {
  const actual = await vi.importActual<typeof import('@oxy.so/core/server')>('@oxy.so/core/server');
  return {
    ...actual,
    safeFetch: (...args: unknown[]) => safeFetch(...args),
    assertSafePublicUrl: async () => ({ ok: true, ip: '203.0.113.10', family: 4 }),
  };
});

/** Exercise cache misses so a relayed HLS playlist does not schedule a copy. */
const { enqueueCache } = vi.hoisted(() => ({ enqueueCache: vi.fn() }));
vi.mock('../../services/media/mediaCache/cacheStore', () => ({
  lookupCacheRow: async () => undefined,
  bumpAccess: vi.fn(),
  recordAccessAndMaybeEnqueue: enqueueCache,
}));
vi.mock('../../services/media/mediaCache/oxyMediaStore', () => ({
  isMediaCacheEnabled: () => true,
  cachedMediaCdnUrl: vi.fn(),
}));

const safeFetch = vi.fn();

vi.mock('../../services/media/mediaCache/negativeCache', () => ({
  isNegativelyCached: vi.fn().mockResolvedValue(false),
  markNegativelyCached: vi.fn().mockResolvedValue(undefined),
}));

import mediaRoutes from '../../routes/media';
import { signHlsComponentUrl } from '../../utils/hlsSignature';

const app = express();
app.use('/media', mediaRoutes);

beforeEach(() => enqueueCache.mockClear());

/**
 * A fake upstream response that actually delivers a body.
 *
 * The route attaches its `data`/`end` handlers immediately after calling
 * `setTimeout` on the response, so emitting from there (on the next macrotask)
 * reproduces the real ordering: bytes arrive once a consumer is listening.
 */
function fakeBodyResponse(
  statusCode: number,
  headers: Record<string, string>,
  body: string | Buffer,
) {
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
  // What `IncomingMessage.pipe` does: forward the body events to the response.
  response.pipe = vi.fn((destination: { write: (chunk: Buffer) => void; end: () => void }) => {
    response.on('data', (chunk: Buffer) => destination.write(chunk));
    response.on('end', () => destination.end());
  });
  response.setTimeout = vi.fn(() => {
    setImmediate(() => {
      if (response.destroyed) return;
      response.emit('data', Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8'));
      response.emit('end');
    });
  });
  return response;
}

const HLS_CONTENT_TYPE = 'application/vnd.apple.mpegurl';
const PLAYLIST_URL = 'https://video.bsky.app/watch/did%3Aplc%3Aabc/cid/playlist.m3u8';

const MASTER_PLAYLIST = [
  '#EXTM3U',
  '#EXT-X-VERSION:3',
  '#EXT-X-STREAM-INF:BANDWIDTH=987125,CODECS="avc1.4d401e,mp4a.40.2",RESOLUTION=360x640',
  '360p/video.m3u8?session_id=abc',
  '',
].join('\n');

const MEDIA_PLAYLIST = [
  '#EXTM3U',
  '#EXT-X-TARGETDURATION:6',
  '#EXTINF:6.000,',
  'video0.ts?session_id=abc',
  '',
].join('\n');

/**
 * The response body as text. Supertest only fills `.text` for content types it
 * recognises as textual, and the `audio/…`/`video/…` playlist spellings are not
 * among them — those arrive as a Buffer in `.body`.
 */
function bodyText(res: { text?: string; body: unknown }): string {
  if (typeof res.text === 'string') return res.text;
  return Buffer.isBuffer(res.body) ? res.body.toString('utf8') : '';
}

/** Every url the returned playlist would have a player fetch. */
function playableUris(res: { text?: string; body: unknown }): string[] {
  return bodyText(res)
    .split('\n')
    .filter((line) => line.trim().length > 0 && !line.startsWith('#'));
}

/** The upstream url behind each of those, with the proxy wrapper unwrapped. */
function proxiedTargets(res: { text?: string; body: unknown }): string[] {
  return playableUris(res).map(
    (uri) => new URLSearchParams(uri.split('?')[1] ?? '').get('url') ?? '',
  );
}

describe('GET /media/proxy — HLS playlists', () => {
  beforeEach(() => {
    safeFetch.mockReset();
  });

  it('accepts an application/vnd.apple.mpegurl playlist instead of rejecting it as 415', async () => {
    safeFetch.mockResolvedValue({
      response: fakeBodyResponse(200, { 'content-type': HLS_CONTENT_TYPE }, MEDIA_PLAYLIST),
      finalUrl: PLAYLIST_URL,
    });

    const res = await request(app).get('/media/proxy').query({ url: PLAYLIST_URL });

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain(HLS_CONTENT_TYPE);
    expect(enqueueCache).not.toHaveBeenCalled();
  });

  it.each([
    'application/x-mpegURL',
    'application/mpegurl',
    'audio/mpegurl',
    'audio/x-mpegurl',
    'video/x-mpegurl',
    'application/vnd.apple.mpegURL; charset=utf-8',
  ])('accepts and rewrites the %s spelling', async (contentType) => {
    safeFetch.mockResolvedValue({
      response: fakeBodyResponse(200, { 'content-type': contentType }, MEDIA_PLAYLIST),
      finalUrl: PLAYLIST_URL,
    });

    const res = await request(app).get('/media/proxy').query({ url: PLAYLIST_URL });

    expect(res.status).toBe(200);
    expect(proxiedTargets(res)).toEqual([
      'https://video.bsky.app/watch/did%3Aplc%3Aabc/cid/video0.ts?session_id=abc',
    ]);
  });

  it('rewrites every segment url back through the proxy', async () => {
    safeFetch.mockResolvedValue({
      response: fakeBodyResponse(200, { 'content-type': HLS_CONTENT_TYPE }, MEDIA_PLAYLIST),
      finalUrl: PLAYLIST_URL,
    });

    const res = await request(app).get('/media/proxy').query({ url: PLAYLIST_URL });

    const uris = playableUris(res);
    expect(uris).not.toHaveLength(0);
    for (const uri of uris) {
      expect(uri.startsWith('/media/proxy?url=')).toBe(true);
    }
    expect(bodyText(res)).not.toContain('video0.ts?session_id=abc\n');
  });

  it('rewrites the nested variant playlists of a master playlist', async () => {
    safeFetch.mockResolvedValue({
      response: fakeBodyResponse(200, { 'content-type': HLS_CONTENT_TYPE }, MASTER_PLAYLIST),
      finalUrl: PLAYLIST_URL,
    });

    const res = await request(app).get('/media/proxy').query({ url: PLAYLIST_URL });

    expect(proxiedTargets(res)).toEqual([
      'https://video.bsky.app/watch/did%3Aplc%3Aabc/cid/360p/video.m3u8?session_id=abc',
    ]);
  });

  it('resolves relative URIs against the POST-REDIRECT url, not the requested one', async () => {
    safeFetch.mockResolvedValue({
      response: fakeBodyResponse(200, { 'content-type': HLS_CONTENT_TYPE }, MEDIA_PLAYLIST),
      finalUrl: 'https://edge.bsky.app/redirected/cid/playlist.m3u8',
    });

    const res = await request(app).get('/media/proxy').query({ url: PLAYLIST_URL });

    expect(proxiedTargets(res)).toEqual([
      'https://edge.bsky.app/redirected/cid/video0.ts?session_id=abc',
    ]);
  });

  it('does not advertise range support on a body it generated', async () => {
    safeFetch.mockResolvedValue({
      response: fakeBodyResponse(
        200,
        { 'content-type': HLS_CONTENT_TYPE, etag: '"upstream"' },
        MEDIA_PLAYLIST,
      ),
      finalUrl: PLAYLIST_URL,
    });

    const res = await request(app).get('/media/proxy').query({ url: PLAYLIST_URL });

    expect(res.headers['accept-ranges']).toBe('none');
    // The upstream validator describes the ORIGINAL bytes; relaying it would let
    // a client revalidate a body we no longer serve.
    expect(res.headers.etag).not.toBe('"upstream"');
  });

  it('refetches the whole playlist when the upstream honoured a client Range', async () => {
    safeFetch
      .mockResolvedValueOnce({
        response: fakeBodyResponse(
          206,
          { 'content-type': HLS_CONTENT_TYPE },
          '#EXTM3U\n#EXTINF:6.0,\nvid',
        ),
        finalUrl: PLAYLIST_URL,
      })
      .mockResolvedValueOnce({
        response: fakeBodyResponse(200, { 'content-type': HLS_CONTENT_TYPE }, MEDIA_PLAYLIST),
        finalUrl: PLAYLIST_URL,
      });

    const res = await request(app)
      .get('/media/proxy')
      .set('Range', 'bytes=0-20')
      .query({ url: PLAYLIST_URL });

    expect(res.status).toBe(200);
    expect(safeFetch).toHaveBeenCalledTimes(2);
    expect(proxiedTargets(res)).toEqual([
      'https://video.bsky.app/watch/did%3Aplc%3Aabc/cid/video0.ts?session_id=abc',
    ]);
  });

  it('rejects a body that is not a playlist despite the playlist content type', async () => {
    safeFetch.mockResolvedValue({
      response: fakeBodyResponse(
        200,
        { 'content-type': HLS_CONTENT_TYPE },
        '<!doctype html><html>nope</html>',
      ),
      finalUrl: PLAYLIST_URL,
    });

    const res = await request(app).get('/media/proxy').query({ url: PLAYLIST_URL });

    expect(res.status).toBe(415);
  });

  it('signs the urls it emits, so segments can prove where they came from', async () => {
    safeFetch.mockResolvedValue({
      response: fakeBodyResponse(200, { 'content-type': HLS_CONTENT_TYPE }, MEDIA_PLAYLIST),
      finalUrl: PLAYLIST_URL,
    });

    const res = await request(app).get('/media/proxy').query({ url: PLAYLIST_URL });

    const emitted = new URLSearchParams(playableUris(res)[0]?.split('?')[1] ?? '');
    const segment = emitted.get('url') ?? '';
    expect(segment).toContain('video0.ts');
    expect(emitted.get('hls')).toBe(signHlsComponentUrl(segment));
  });

  it('rejects an oversized playlist with 413 rather than buffering it', async () => {
    const oversized = Buffer.concat([
      Buffer.from('#EXTM3U\n'),
      Buffer.alloc(9 * 1024 * 1024, 0x61),
    ]);
    safeFetch.mockResolvedValue({
      response: fakeBodyResponse(200, { 'content-type': HLS_CONTENT_TYPE }, oversized),
      finalUrl: PLAYLIST_URL,
    });

    const res = await request(app).get('/media/proxy').query({ url: PLAYLIST_URL });

    expect(res.status).toBe(413);
  });
});

describe('GET /media/proxy — HLS segments served as application/octet-stream', () => {
  const SEGMENT_URL = 'https://video.cdn.bsky.app/hls/did:plc:abc/cid/720p/video0.ts';
  const SEGMENT_BYTES = Buffer.from('\x47segment-bytes', 'binary');

  beforeEach(() => {
    safeFetch.mockReset();
    safeFetch.mockResolvedValue({
      response: fakeBodyResponse(
        200,
        { 'content-type': 'application/octet-stream' },
        SEGMENT_BYTES,
      ),
      finalUrl: SEGMENT_URL,
    });
  });

  it('relays the segment when the request carries a valid playlist-component signature', async () => {
    const res = await request(app)
      .get('/media/proxy')
      .query({ url: SEGMENT_URL, hls: signHlsComponentUrl(SEGMENT_URL) });

    expect(res.status).toBe(200);
    expect(enqueueCache).not.toHaveBeenCalled();
  });

  it('still rejects an UNSIGNED octet-stream request — the proxy is not a binary relay', async () => {
    const res = await request(app).get('/media/proxy').query({ url: SEGMENT_URL });

    expect(res.status).toBe(415);
  });

  it('rejects a signature minted for a DIFFERENT url', async () => {
    const res = await request(app)
      .get('/media/proxy')
      .query({ url: SEGMENT_URL, hls: signHlsComponentUrl('https://elsewhere.example/other.ts') });

    expect(res.status).toBe(415);
  });

  it('does not let a signature widen the gate to active content types', async () => {
    safeFetch.mockResolvedValue({
      response: fakeBodyResponse(200, { 'content-type': 'text/html' }, '<html>x</html>'),
      finalUrl: SEGMENT_URL,
    });

    const res = await request(app)
      .get('/media/proxy')
      .query({ url: SEGMENT_URL, hls: signHlsComponentUrl(SEGMENT_URL) });

    expect(res.status).toBe(415);
  });
});
