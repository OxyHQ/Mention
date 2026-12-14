import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import express from 'express';
import request from 'supertest';
import type { OxyAuthRequest } from '@oxy.so/core/server';

const original = 'https://cdn.example.test/video-1';
const post = {
  id: 'upload',
  user: { id: 'owner' },
  metadata: { visibility: 'public' },
  content: {
    media: [
      { id: 'photo', type: 'image' },
      { id: 'video-1', type: 'video' },
    ],
  },
};
const file = {
  id: 'video-1',
  ownerUserId: 'owner',
  visibility: 'public',
  status: 'active',
  mime: 'video/mp4',
  size: 3,
};
const plus = mock(async () => true);
const read = mock(async () => [post]);
const metadata = mock(async () => ({ file }));
const attached = mock(async () => true);
const freshAccess = mock(async () => true);
const tickets = new Map<string, string>();
const set = mock(async (key: string, value: string) => {
  tickets.set(key, value);
  return 'OK';
});
const getDel = mock(async (key: string) => {
  const value = tickets.get(key);
  tickets.delete(key);
  return value ?? null;
});

mock.module('../../services/accounts/mentionPlusAccess', () => ({ hasMentionPlus: plus }));
mock.module('../../services/posts/postBatchReads', () => ({ loadReadablePosts: read }));
mock.module('../../services/posts/access/postReadAccess', () => ({
  canRequestReadPost: freshAccess,
}));
mock.module('../../services/watch/downloadableVideo', () => ({ isDownloadableVideo: attached }));
mock.module('../../services/watch/watchHistory', () => ({ MAX_WATCH_MEDIA_INDEX: 19 }));
mock.module('../../utils/redis', () => ({ getRedisClient: () => ({ set, getDel }) }));
mock.module('../../utils/oxyHelpers', () => ({
  callerOxyUser: (req: OxyAuthRequest) =>
    req.accessToken ? { assets: { get: metadata } } : undefined,
}));
mock.module('../../utils/oxyCdnUrlClient', () => ({
  oxyCdnUrlClient: { assets: { publicUrl: (id: string) => new URL(id, original).href } },
}));

const { watchDownloads, downloadVideoFile } = await import('../../routes/watchDownloads.routes');
const endpoint = '/watch/downloads/upload/1';
const probe = `${endpoint}/eligibility`;
function client(session: 'anonymous' | 'delegated' | 'person' = 'person') {
  const app = express();
  app.get('/watch/downloads/file/:token', downloadVideoFile);
  app.use((req: OxyAuthRequest, _res, next) => {
    if (session !== 'anonymous') req.user = { id: 'reader' };
    if (session === 'person') req.accessToken = 'session';
    next();
  });
  app.use('/watch/downloads', watchDownloads);
  return request(app);
}

function bytes() {
  return new Response(new Uint8Array([10, 20, 30]), {
    headers: { 'content-type': file.mime, 'content-length': String(file.size) },
  });
}

beforeEach(() => {
  tickets.clear();
  mock.clearAllMocks();
  spyOn(globalThis, 'fetch').mockImplementation(async () => bytes());
});

afterEach(() => mock.restore());

async function issue() {
  const response = await client().get(endpoint).expect(200);
  const path = new URL(response.body.url).pathname;
  expect(path).toMatch(/^\/watch\/downloads\/file\/[0-9a-f]{64}$/);
  expect(response.body.expiresIn).toBe(60);
  expect(response.headers['cache-control']).toContain('no-store');
  return path;
}

describe('Mention Plus video downloads', () => {
  it('requires a foreground session before reading a post', async () => {
    await client('anonymous').get(endpoint).expect(401);
    await client('delegated').get(endpoint).expect(403);
    expect(read).not.toHaveBeenCalled();
  });

  it('always checks the live grant, including when other Plus features are unrestricted', async () => {
    plus.mockResolvedValueOnce(false).mockResolvedValueOnce(false);
    await client().get(probe).expect(200, { allowed: false });
    const response = await client().get(endpoint).expect(403);
    expect(response.body.code).toBe('MENTION_PLUS_REQUIRED');
    expect(plus).toHaveBeenCalledWith({ accountId: 'reader' });
    expect(read).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });

  it('fails closed when the grant lookup fails', async () => {
    plus.mockRejectedValueOnce(new Error('unavailable'));
    const response = await client().get(endpoint).expect(503);
    expect(response.body.code).toBe('MENTION_PLUS_ACCESS_UNAVAILABLE');
    expect(set).not.toHaveBeenCalled();
  });

  it('probes the visible video without minting a ticket or reading any bytes', async () => {
    await client().get(probe).expect(200, { allowed: true });
    expect(attached).toHaveBeenCalledWith(post.id, file.id, file.ownerUserId);
    expect(metadata).toHaveBeenCalledWith(file.id);
    expect(set).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses hidden posts, catalog metadata and a file held by a catalog mirror', async () => {
    read.mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...post, film: { slug: 'movie' } }]);
    await client().get(endpoint).expect(404);
    await client().get(probe).expect(200, { allowed: false });
    attached.mockResolvedValueOnce(false).mockResolvedValueOnce(false);
    await client().get(probe).expect(200, { allowed: false });
    await client().get(endpoint).expect(404);
    expect(metadata).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });

  it('rejects a photo, out-of-range or ambiguous indices, remote media and HLS segments', async () => {
    for (const index of ['0', '2', '-1', '01', '1.5', '20']) {
      await client().get(`/watch/downloads/upload/${index}`).expect(404);
    }
    for (const id of [
      'https://example.test/video.mp4',
      'master.m3u8',
      'clip/0001.ts',
      'temp-video',
    ]) {
      read.mockResolvedValueOnce([
        { ...post, content: { media: [post.content.media[0], { type: 'video', id }] } },
      ]);
      await client().get(endpoint).expect(404);
    }
    expect(metadata).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });

  it('checks owner, identity, public visibility, status and actual media format on Oxy', async () => {
    for (const change of [
      { ownerUserId: 'someone-else' },
      { id: 'different' },
      { visibility: 'private' },
      { status: 'blocked' },
      { mime: 'image/png' },
      { mime: 'video/mp2t' },
      { size: 0 },
    ]) {
      metadata.mockResolvedValueOnce({ file: { ...file, ...change } });
      await client().get(endpoint).expect(404);
    }
    freshAccess.mockResolvedValueOnce(false).mockResolvedValueOnce(false);
    await client().get(probe).expect(200, { allowed: false });
    await client().get(endpoint).expect(404);
    expect(set).not.toHaveBeenCalled();
  });

  it('streams an attachment exactly once and never forwards client URLs or headers', async () => {
    const path = await issue();
    const [key, value, expiry] = set.mock.calls[0];
    expect(key).not.toContain(path.split('/').at(-1));
    expect(value).not.toContain('session');
    expect(expiry).toEqual({ EX: 60, NX: true });
    await client('anonymous').head(path).expect(405);
    const response = await client('anonymous')
      .get(path)
      .query({ url: 'https://another.example.test' })
      .expect(200);
    expect(response.headers['content-disposition']).toBe(
      'attachment; filename="mention-video.mp4"',
    );
    expect(response.headers['cache-control']).toContain('no-store');
    expect(response.headers['content-length']).toBe('3');
    expect(fetch).toHaveBeenCalledWith(new URL(original), {
      redirect: 'manual',
      signal: expect.any(AbortSignal),
    });
    await client('anonymous').get(path).expect(404);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('invalidates tickets on account or media changes and rejects malformed tokens', async () => {
    await client().get('/watch/downloads/file/invalid').expect(404);
    expect(getDel).not.toHaveBeenCalled();
    const first = await issue();
    plus.mockResolvedValueOnce(false);
    await client().get(first).expect(404);
    const second = await issue();
    attached.mockResolvedValueOnce(false);
    await client().get(second).expect(404);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('follows only one same-origin CDN resolution, refusing remote redirects and wrong bytes', async () => {
    const network = spyOn(globalThis, 'fetch');
    network.mockResolvedValueOnce(Response.redirect('https://other.example.test/redirect'));
    await client()
      .get(await issue())
      .expect(404);
    expect(network).toHaveBeenCalledTimes(1);
    network.mockResolvedValueOnce(new Response('not a video'));
    await client()
      .get(await issue())
      .expect(404);
    network.mockResolvedValueOnce(Response.redirect(new URL('/objects/hash', original)));
    await client()
      .get(await issue())
      .expect(200);
    expect(network).toHaveBeenCalledTimes(4);
  });
});
