import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Which remote items may stay at their origin, and what materialization does with them. */

const h = vi.hoisted(() => ({
  persist: vi.fn(),
  recordAccess: vi.fn(),
  followed: vi.fn(),
  holders: vi.fn(),
}));

vi.mock('../../services/media/mediaCache/cacheWorker', () => ({
  persistRemoteMediaForFederatedOwnerDetailed: h.persist,
}));
vi.mock('../../services/media/mediaCache/cacheStore', () => ({
  recordAccessAndMaybeEnqueue: h.recordAccess,
}));
vi.mock('../../services/media/MediaMetadataService', () => ({
  mediaMetadataService: { enrichFromOxy: vi.fn(async (items: unknown) => items) },
}));
vi.mock('../../db/federation/followRepository', () => ({ distinctRemoteActorUris: h.followed }));
vi.mock('../../db/federation/mediaCacheRepository', () => ({ findPostMediaHolders: h.holders }));

import { config } from '../../config';
import { materializeFederatedMedia } from '../../connectors/shared/federatedMedia';
import {
  isServedFromOriginOnly,
  mayExpire,
  mediaHostingRule,
  type UnrequestedMediaImport,
  unrequestedEdit,
} from '../../connectors/shared/originMedia';

const federation = config.federation as { unrequestedMedia: string };
const defaults = { ...federation };

const ACTOR = 'https://remote.example/users/painter';
const PHOTO = 'https://files.remote.example/photo.jpg';
const UNASKED: UnrequestedMediaImport = { road: 'atproto', origin: 'custom_feed' };

beforeEach(() => {
  h.persist
    .mockReset()
    .mockResolvedValue({ ok: false, reason: 'upstream-error', permanent: false });
  h.recordAccess.mockReset();
  h.followed.mockReset().mockResolvedValue([]);
  h.holders.mockReset();
});

afterEach(() => {
  Object.assign(federation, defaults);
});

describe('mayExpire', () => {
  it.each([
    'https://scontent-mad1-1.cdninstagram.com/v/t51/photo.jpg',
    'https://scontent.xx.fbcdn.net/v/photo.jpg?oh=1&oe=68000000',
    'https://bucket.s3.amazonaws.com/a.jpg?X-Amz-Expires=300&X-Amz-Signature=x',
    'https://storage.googleapis.com/b/a.jpg?X-Goog-Signature=x',
    'https://d111.cloudfront.net/a.mp4?Expires=1&Signature=x&Key-Pair-Id=y',
    'https://media.remote.example/a.jpg?token=abc',
    'not a url',
  ])('holds %s as expiring', (url) => {
    expect(mayExpire(url)).toBe(true);
  });

  it.each([
    PHOTO,
    'https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:x/cid@jpeg',
    'https://video.twimg.com/ext_tw_video/1/pu/vid/a.mp4?tag=14',
    'https://notcdninstagram.com/a.jpg',
  ])('holds %s as stable', (url) => {
    expect(mayExpire(url)).toBe(false);
  });
});

describe('mediaHostingRule', () => {
  const video = (
    id: string,
    size: { width?: number; height?: number } = { width: 9, height: 16 },
  ) => mediaHostingRule({ id, type: 'video', ...size }, undefined);

  it('leaves a stable picture at the origin, with or without a declared size', () => {
    expect(mediaHostingRule({ id: PHOTO, type: 'image' }, undefined)).toBe('unrequested');
  });

  it('leaves a sized MP4, QuickTime or HLS video there', () => {
    for (const file of ['a.mp4', 'a.m4v', 'a.MOV', 'playlist.m3u8']) {
      expect(video(`https://files.remote.example/${file}`)).toBe('unrequested');
    }
  });

  it('hosts a video the origin cannot be relied on to play', () => {
    expect(video('https://pds.example/xrpc/com.atproto.sync.getBlob?did=d&cid=c')).toBe(
      'video_format',
    );
    expect(video('https://files.remote.example/a.webm')).toBe('video_format');
  });

  it('hosts a video that declares no size, which the Videos lanes need', () => {
    expect(video('https://files.remote.example/a.mp4', {})).toBe('video_geometry');
    expect(video('https://files.remote.example/a.mp4', { width: 9 })).toBe('video_geometry');
  });

  it('answers with the import’s own rule first', () => {
    expect(mediaHostingRule({ id: PHOTO, type: 'image' }, 'requested')).toBe('requested');
  });
});

describe('materializeFederatedMedia under enforce', () => {
  const run = (
    context: { unrequested?: UnrequestedMediaImport; actorUri?: string },
    owner: string | null = 'oxy-owner',
  ) =>
    materializeFederatedMedia(
      [{ id: PHOTO, type: 'image' }],
      [{ type: 'media', id: PHOTO, mediaType: 'image' }],
      owner,
      context,
    );
  const unaskedFrom = { unrequested: UNASKED, actorUri: ACTOR };

  beforeEach(() => {
    federation.unrequestedMedia = 'enforce';
  });

  it.each(['oxy-owner', null])(
    'neither downloads nor queues what nobody asked for (owner %s)',
    async (owner) => {
      const result = await run(unaskedFrom, owner);

      expect(result.media).toEqual([
        { id: PHOTO, type: 'image', remoteUrl: PHOTO, cachedFromFederation: false },
      ]);
      expect(result.attachments).toEqual([{ type: 'media', id: PHOTO, mediaType: 'image' }]);
      expect(h.persist).not.toHaveBeenCalled();
      expect(h.recordAccess).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['a requested import', { actorUri: ACTOR }],
    ['an import naming no author', { unrequested: UNASKED }],
  ])('copies %s', async (_name, context) => {
    await run(context);

    expect(h.persist).toHaveBeenCalledTimes(1);
  });

  it('copies an author followed here, the context of another’s post included', async () => {
    h.followed.mockResolvedValue([ACTOR]);

    await run(unaskedFrom);

    expect(h.persist).toHaveBeenCalledTimes(1);
  });

  it('copies when the follows cannot be read', async () => {
    h.followed.mockRejectedValue(new Error('down'));

    await run(unaskedFrom);

    expect(h.persist).toHaveBeenCalledTimes(1);
  });
});

describe('unrequestedEdit', () => {
  const item = (cachedFromFederation?: boolean) => ({
    id: PHOTO,
    type: 'image' as const,
    cachedFromFederation,
  });

  it('holds only for a post whose media was left at the origin and none hosted', () => {
    expect(unrequestedEdit([item(false)])).toEqual({ road: 'activitypub_inbox', origin: 'edit' });
    for (const media of [[item(false), item(true)], [item()], [], undefined]) {
      expect(unrequestedEdit(media)).toBeUndefined();
    }
  });
});

describe('isServedFromOriginOnly', () => {
  const holder = (cachedFromFederation: boolean | null) => ({
    cachedFromFederation,
    actorUri: ACTOR,
  });

  it('needs every holder to have left it there, by an author nobody follows', async () => {
    h.holders.mockResolvedValue([holder(false), holder(false)]);
    expect(await isServedFromOriginOnly(PHOTO)).toBe(true);

    h.followed.mockResolvedValue([ACTOR]);
    expect(await isServedFromOriginOnly(PHOTO)).toBe(false);
  });

  it.each([
    ['nobody holds', []],
    ['a post kept as a soft failure also holds', [holder(false), holder(null)]],
  ])('is false for a URL %s', async (_name, holders) => {
    h.holders.mockResolvedValue(holders);

    expect(await isServedFromOriginOnly(PHOTO)).toBe(false);
  });

  it('queues no copy when it cannot tell', async () => {
    h.holders.mockRejectedValue(new Error('down'));

    expect(await isServedFromOriginOnly(PHOTO)).toBe(true);
  });
});
