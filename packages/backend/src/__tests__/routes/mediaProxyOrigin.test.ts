import express from 'express';
import request from 'supertest';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `/media/proxy` and `/media/poster` for media left at its origin: nothing is
 * queued for a copy, and a blocked host is refused — both only under
 * `FEDERATION_UNREQUESTED_MEDIA=enforce`.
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
  bumpAccess: vi.fn(),
  enqueue: vi.fn(),
  holders: vi.fn(),
  followed: vi.fn(),
}));

vi.mock('@oxy.so/core/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@oxy.so/core/server')>()),
  safeFetch: h.safeFetch,
  assertSafePublicUrl: async () => ({ ok: true, ip: '203.0.113.10', family: 4 }),
}));
vi.mock('../../services/media/mediaCache/cacheStore', () => ({
  lookupCacheRow: h.lookupCacheRow,
  bumpAccess: h.bumpAccess,
  recordAccessAndMaybeEnqueue: h.enqueue,
}));
vi.mock('../../services/media/mediaCache/oxyMediaStore', () => ({
  isMediaCacheEnabled: () => true,
  cachedMediaCdnUrl: (id: string) => `https://cloud.oxy.so/${id}`,
}));
vi.mock('../../services/media/mediaCache/negativeCache', () => ({
  isNegativelyCached: async () => false,
  markNegativelyCached: async () => undefined,
}));
vi.mock('../../db/federation/mediaCacheRepository', () => ({ findPostMediaHolders: h.holders }));
vi.mock('../../db/federation/followRepository', () => ({ distinctRemoteActorUris: h.followed }));

import { config } from '../../config';
import { getBlockedDomainPolicy } from '../../connectors/activitypub/federationBlockPolicy';
import mediaRoutes from '../../routes/media';
import { metrics } from '../../utils/metrics';
import { resolveUncachedAvatarUrl } from '../../utils/mediaResolver';

const app = express();
app.use('/media', mediaRoutes);

const federation = config.federation as { unrequestedMedia: string };
const defaults = { ...federation };

const PHOTO = 'https://files.remote.example/photo.jpg';
const PLAYLIST = 'https://files.remote.example/video/playlist.m3u8';
const BLOCKED = `https://${getBlockedDomainPolicy()[0].domain}/media/photo.jpg`;

function upstream(url: string, contentType: string, body: string) {
  const response = Object.assign(Readable.from([Buffer.from(body)]), {
    statusCode: 200,
    headers: { 'content-type': contentType },
    setTimeout: (): void => {},
  });
  return { response, finalUrl: url };
}

const get = (url: string) => request(app).get('/media/proxy').query({ url });

beforeEach(() => {
  vi.clearAllMocks();
  h.lookupCacheRow.mockResolvedValue(undefined);
  h.bumpAccess.mockResolvedValue(undefined);
  h.enqueue.mockResolvedValue(true);
  h.followed.mockResolvedValue([]);
  h.holders.mockResolvedValue([
    { cachedFromFederation: false, actorUri: 'https://remote.example/users/painter' },
  ]);
  h.safeFetch.mockImplementation(async (url: string) => upstream(url, 'image/jpeg', 'bytes'));
});

afterEach(() => {
  Object.assign(federation, defaults);
});

describe('media left at its origin', () => {
  it('is streamed without queueing a copy', async () => {
    federation.unrequestedMedia = 'enforce';

    const res = await get(PHOTO);

    expect(res.status).toBe(200);
    expect(h.holders).toHaveBeenCalledWith(PHOTO);
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it('is queued as before for media no post left there', async () => {
    federation.unrequestedMedia = 'enforce';
    h.holders.mockResolvedValue([]);

    await get(PHOTO);

    expect(h.enqueue).toHaveBeenCalledWith(PHOTO);
  });

  it.each(['shadow', 'off'])('%s queues it, and asks nothing', async (mode) => {
    federation.unrequestedMedia = mode;

    await get(PHOTO);

    expect(h.holders).not.toHaveBeenCalled();
    expect(h.enqueue).toHaveBeenCalledWith(PHOTO);
  });

  it('serves a copy already held', async () => {
    federation.unrequestedMedia = 'enforce';
    h.lookupCacheRow.mockResolvedValue({ state: 'cached', oxyFileId: 'file1' });

    const res = await get(PHOTO);

    expect(res.status).toBe(302);
    expect(h.holders).not.toHaveBeenCalled();
  });

  it('queues no segment of a playlist served from the origin', async () => {
    federation.unrequestedMedia = 'enforce';
    h.safeFetch.mockImplementation(async (url: string) =>
      url === PLAYLIST
        ? upstream(url, 'application/vnd.apple.mpegurl', '#EXTM3U\n#EXTINF:6.0,\nseg0.ts\n')
        : upstream(url, 'video/mp2t', 'segment'),
    );

    const playlist = await get(PLAYLIST).buffer(true);
    const segment = (playlist.text ?? playlist.body.toString('utf8'))
      .split('\n')
      .find((line: string) => line.startsWith('/media/proxy'));
    h.holders.mockClear().mockResolvedValue([]);
    const res = await request(app).get(segment ?? '');

    expect(res.status).toBe(200);
    expect(segment).toContain('origin=1');
    expect(h.holders).not.toHaveBeenCalled();
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it('ignores the origin mark on a URL no playlist signed', async () => {
    federation.unrequestedMedia = 'enforce';
    h.holders.mockResolvedValue([]);

    await request(app).get('/media/proxy').query({ url: PHOTO, origin: '1' });

    expect(h.enqueue).toHaveBeenCalledWith(PHOTO);
  });
});

describe('the proxy request budget', () => {
  it.each([
    ['off', '240'],
    ['shadow', '240'],
    ['enforce', '600'],
  ])('is, with unrequested media %s, %s requests a minute', async (mode, budget) => {
    federation.unrequestedMedia = mode;

    expect((await request(app).get('/media/proxy')).headers['ratelimit-limit']).toBe(budget);
  });
});

describe('an uncached request, the picture of somebody in an origin list', () => {
  const uncached = () => request(app).get('/media/proxy').query({ url: PHOTO, cache: 'none' });

  it.each(['off', 'shadow', 'enforce'])('writes nothing under %s', async (mode) => {
    federation.unrequestedMedia = mode;
    h.holders.mockResolvedValue([]);

    expect((await uncached()).status).toBe(200);

    expect(h.enqueue).not.toHaveBeenCalled();
    expect(h.bumpAccess).not.toHaveBeenCalled();
  });

  it('does not keep a pending copy warm either', async () => {
    h.lookupCacheRow.mockResolvedValue({ state: 'pending' });

    await uncached();

    expect(h.bumpAccess).not.toHaveBeenCalled();
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it.each(['off', 'enforce'])(
    'marks every segment of a playlist so none is queued, under %s',
    async (mode) => {
      federation.unrequestedMedia = mode;
      h.holders.mockResolvedValue([]);
      h.safeFetch.mockImplementation(async (url: string) =>
        url === PLAYLIST
          ? upstream(url, 'application/vnd.apple.mpegurl', '#EXTM3U\n#EXTINF:6.0,\nseg0.ts\n')
          : upstream(url, 'video/mp2t', 'segment'),
      );

      const playlist = await request(app)
        .get('/media/proxy')
        .query({ url: PLAYLIST, cache: 'none' })
        .buffer(true);
      const segment = (playlist.text ?? playlist.body.toString('utf8'))
        .split('\n')
        .find((line: string) => line.startsWith('/media/proxy'));

      expect(segment).toContain('cache=none');
      expect(segment).toContain('origin=1');
      expect((await request(app).get(segment ?? '')).status).toBe(200);
      expect(h.enqueue).not.toHaveBeenCalled();
    },
  );

  it('is the URL such a list hands out', () => {
    const url = new URL(resolveUncachedAvatarUrl(PHOTO) ?? '');
    expect(url.pathname).toBe('/media/proxy');
    expect(url.searchParams.get('url')).toBe(PHOTO);
    expect(url.searchParams.get('cache')).toBe('none');
    expect(resolveUncachedAvatarUrl('file-id')).toBeUndefined();
  });
});

describe('a host federation policy blocks', () => {
  it.each(['/media/proxy', '/media/poster'])('is refused by %s under enforce', async (path) => {
    federation.unrequestedMedia = 'enforce';

    const res = await request(app).get(path).query({ url: BLOCKED });

    expect(res.status).toBe(403);
    expect(h.safeFetch).not.toHaveBeenCalled();
    expect(h.lookupCacheRow).not.toHaveBeenCalled();
  });

  it.each(['proxy', 'poster'])(
    'is counted under the %s route that refused it',
    async (endpoint) => {
      federation.unrequestedMedia = 'enforce';
      metrics.reset();

      await request(app).get(`/media/${endpoint}`).query({ url: BLOCKED });

      expect(metrics.getSeries('media_proxy_blocked_host_total').map((s) => s.labels)).toEqual([
        { endpoint },
      ]);
    },
  );

  it('is refused when a redirect lands there', async () => {
    federation.unrequestedMedia = 'enforce';
    h.safeFetch.mockImplementation(async () => upstream(BLOCKED, 'image/jpeg', 'bytes'));

    expect((await get(PHOTO)).status).toBe(403);
  });

  it('is served as before under shadow', async () => {
    expect((await get(BLOCKED)).status).toBe(200);
  });
});
