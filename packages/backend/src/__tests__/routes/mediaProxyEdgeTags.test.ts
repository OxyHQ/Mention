import express from 'express';
import request from 'supertest';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Every URL Mention hands a client for federated media reaches the proxy as a
 * response carrying the SAME Cloudflare cache tags, on either API host, whatever
 * its spelling or variant. That is what lets a purge by tag
 * (`services/media/mediaEdgePurge.ts`) empty all of them at once, which a purge
 * by URL cannot (`services/media/mediaEdgeTags.ts`).
 */

vi.hoisted(() => {
  process.env.MENTION_DID = 'did:web:mention.test';
  process.env.MENTION_PRIVATE_KEY = 'test-federation-private-key';
  process.env.MENTION_PUBLIC_KEY = 'test-federation-public-key';
});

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

const h = vi.hoisted(() => ({
  safeFetch: vi.fn(),
  lookupCacheRow: vi.fn(),
  scheduleRefused: vi.fn(),
}));

vi.mock('@oxy.so/core/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@oxy.so/core/server')>()),
  safeFetch: h.safeFetch,
  assertSafePublicUrl: async () => ({ ok: true, ip: '203.0.113.10', family: 4 }),
}));
vi.mock('../../services/media/mediaCache/cacheStore', () => ({
  lookupCacheRow: h.lookupCacheRow,
  bumpAccess: async () => undefined,
  recordAccessAndMaybeEnqueue: async () => true,
}));
vi.mock('../../services/media/mediaCache/oxyMediaStore', () => ({
  isMediaCacheEnabled: () => true,
  cachedMediaCdnUrl: (id: string, variant?: string) =>
    `https://cloud.oxy.so/${id}${variant ? `?variant=${variant}` : ''}`,
}));
vi.mock('../../services/media/mediaCache/negativeCache', () => ({
  isNegativelyCached: async () => false,
  markNegativelyCached: async () => undefined,
}));
vi.mock('../../services/media/mediaEdgePurge', () => ({
  scheduleRefusedMediaEdgePurge: h.scheduleRefused,
}));

import { config } from '../../config';
import { getBlockedDomainPolicy } from '../../connectors/activitypub/federationBlockPolicy';
import mediaRoutes, { MEDIA_CACHE_CONTROL, POSTER_CACHE_CONTROL } from '../../routes/media';
import { MEDIA_CACHE_TTL_MS } from '../../services/media/mediaCache/constants';
import { mediaHostTag, mediaResponseTags, mediaUrlTag } from '../../services/media/mediaEdgeTags';
import { resolveAvatarUrl, resolveMediaItems, resolveMediaRef } from '../../utils/mediaResolver';

const app = express();
app.use('/media', mediaRoutes);

const federation = config.federation as { unrequestedMedia: string };
const defaults = { ...federation };

/** A remote URL with every character the two encoders spell differently. */
const REMOTE = "https://files.remote.example/media/a b(1)~!'*.jpg?x=1&y=é";
const VIDEO = 'https://files.remote.example/media/clip.mp4';
const BLOCKED = `https://${getBlockedDomainPolicy()[0].domain}/media/photo.jpg`;
const API_HOSTS = ['api.mention.org', 'api.mention.earth'];

/** The path and query of a URL Mention emitted, to send to either API host. */
function pathOf(url: string): string {
  const parsed = new URL(url);
  expect(parsed.pathname).toMatch(/^\/media\/(proxy|poster)$/);
  return `${parsed.pathname}${parsed.search}`;
}

function tagsOf(res: request.Response): string[] {
  return String(res.headers['cache-tag'] ?? '').split(',');
}

function upstream(url: string, contentType: string, body: string) {
  const response = Object.assign(Readable.from([Buffer.from(body)]), {
    statusCode: 200,
    headers: { 'content-type': contentType },
    setTimeout: (): void => {},
  });
  return { response, finalUrl: url };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.lookupCacheRow.mockResolvedValue({
    state: 'cached',
    oxyFileId: 'file1',
    posterFileId: 'poster1',
    contentType: 'image/jpeg',
  });
  h.safeFetch.mockImplementation(async (url: string) => upstream(url, 'image/jpeg', 'bytes'));
});

afterEach(() => {
  Object.assign(federation, defaults);
});

describe('the URLs Mention emits for federated media', () => {
  const resolved = resolveMediaRef(REMOTE);
  const [video] = resolveMediaItems([{ id: VIDEO, type: 'video' }]);
  const emitted: Array<[string, string, string]> = [
    ['the original', resolved.url, REMOTE],
    ['the thumbnail variant', resolved.thumbUrl ?? '', REMOTE],
    ['the full-screen variant', resolved.fullUrl ?? '', REMOTE],
    ['the poster', resolved.posterUrl ?? '', REMOTE],
    ['the avatar variant', resolveAvatarUrl(REMOTE) ?? '', REMOTE],
    ['a video', video.url ?? '', VIDEO],
    ['a video poster', video.posterUrl ?? '', VIDEO],
    // The frontend's own wrappers (`main:packages/frontend/utils/mediaUrls.ts`).
    [
      'the web proxyExternalUrl',
      `https://api.mention.org/media/proxy?url=${encodeURIComponent(REMOTE)}`,
      REMOTE,
    ],
    [
      'the web videoPosterUrl',
      `https://api.mention.org/media/poster?url=${encodeURIComponent(VIDEO)}`,
      VIDEO,
    ],
  ];

  for (const host of API_HOSTS) {
    it.each(emitted)(`%s carries the URL and host tags on ${host}`, async (_name, url, ref) => {
      const res = await request(app).get(pathOf(url)).set('Host', host);

      expect([200, 302]).toContain(res.status);
      expect(tagsOf(res)).toEqual(mediaResponseTags(ref));
      expect(tagsOf(res)).toContain(mediaUrlTag(ref));
      expect(tagsOf(res)).toContain(mediaHostTag('remote.example'));
    });
  }

  it('emits each form with `url` first and `variant` second, encoded by encodeURIComponent', () => {
    const base = `${config.publicApiUrl}/media/proxy?url=${encodeURIComponent(REMOTE)}`;
    expect(resolved.url).toBe(base);
    expect(resolved.thumbUrl).toBe(`${base}&variant=w320`);
    expect(resolved.fullUrl).toBe(`${base}&variant=w2048`);
    expect(resolveAvatarUrl(REMOTE)).toBe(`${base}&variant=w96`);
    expect(resolved.posterUrl).toBe(
      `${config.publicApiUrl}/media/poster?url=${encodeURIComponent(REMOTE)}`,
    );
  });

  it('is not what a browser sends byte for byte: it re-escapes the query', () => {
    // encodeURIComponent leaves `'` alone; the WHATWG URL parser every client
    // runs escapes it in a query. A purge by URL would have to guess the wire
    // form; the tag does not depend on it.
    expect(resolved.url).toContain("!'*");
    expect(new URL(resolved.url).href).toContain('!%27*');
  });
});

describe('spellings no list of URLs could name', () => {
  it.each([
    [
      'URLSearchParams, as the HLS rewrite spells it',
      `/media/proxy?${new URLSearchParams({ url: REMOTE })}`,
    ],
    [
      'the parameters reordered, lower-case escapes',
      `/media/proxy?variant=w320&url=${encodeURIComponent(REMOTE).replace(/%[0-9A-F]{2}/g, (e) => e.toLowerCase())}`,
    ],
    ['an extra parameter', `/media/proxy?url=${encodeURIComponent(REMOTE)}&utm_source=x`],
  ])('%s gets the same tags', async (_name, path) => {
    const res = await request(app).get(path);
    expect(tagsOf(res)).toEqual(mediaResponseTags(REMOTE));
  });

  it('a streamed answer is tagged too, with the host a redirect led to', async () => {
    h.lookupCacheRow.mockResolvedValue(undefined);
    h.safeFetch.mockImplementation(async () =>
      upstream('https://cdn.other.example/x.jpg', 'image/jpeg', 'bytes'),
    );

    const res = await request(app).get('/media/proxy').query({ url: REMOTE });

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe(MEDIA_CACHE_CONTROL);
    expect(tagsOf(res)).toEqual(mediaResponseTags(REMOTE, 'https://cdn.other.example/x.jpg'));
    expect(tagsOf(res)).toContain(mediaHostTag('other.example'));
  });
});

describe('a blocked host', () => {
  it.each(['/media/proxy', '/media/poster'])(
    'refused by %s is purged from the edge, and the refusal is never cached',
    async (path) => {
      federation.unrequestedMedia = 'enforce';

      const res = await request(app).get(path).query({ url: BLOCKED });

      expect(res.status).toBe(403);
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect(h.scheduleRefused).toHaveBeenCalledWith(BLOCKED, BLOCKED);
    },
  );

  it.each(['/media/proxy', '/media/poster'])(
    'reached by a redirect from %s is purged with the URL that led there',
    async (path) => {
      federation.unrequestedMedia = 'enforce';
      h.lookupCacheRow.mockResolvedValue(undefined);
      h.safeFetch.mockImplementation(async () => upstream(BLOCKED, 'video/mp4', 'bytes'));

      const result = await request(app).get(path).query({ url: REMOTE });
      expect(result.status).toBe(403);
      expect(result.headers['cache-control']).toBe('private, no-store');
      expect(h.scheduleRefused).toHaveBeenCalledWith(REMOTE, BLOCKED);
    },
  );
});

describe('the media cache’s own eviction', () => {
  it('cannot delete a file a 302 still held at the edge points to', () => {
    // Eviction deletes the Oxy copy only after the row went MEDIA_CACHE_TTL_MS
    // without an origin access, and every origin answer bumps it. The edge keeps
    // an answer for its max-age at most, so the TTL must outlast the longest one;
    // shortening it below that would need an edge purge on eviction.
    const maxAgeMs = (directive: string) =>
      Number(/max-age=(\d+)/.exec(directive)?.[1] ?? Number.NaN) * 1000;
    expect(MEDIA_CACHE_TTL_MS).toBeGreaterThan(maxAgeMs(MEDIA_CACHE_CONTROL));
    expect(MEDIA_CACHE_TTL_MS).toBeGreaterThan(maxAgeMs(POSTER_CACHE_CONTROL));
  });
});
