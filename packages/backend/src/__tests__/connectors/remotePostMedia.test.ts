import { beforeEach, describe, expect, it, vi } from 'vitest';

const deps = vi.hoisted(() => ({
  loadPost: vi.fn(),
  owner: vi.fn(),
  replace: vi.fn(),
  cacheRow: vi.fn(),
  persist: vi.fn(),
  fetchObject: vi.fn(),
  discard: vi.fn(),
  enrich: vi.fn(),
  showing: vi.fn(),
  xRendition: vi.fn(),
}));

vi.mock('../../db/posts/postRepository', () => ({ loadPostRecord: deps.loadPost }));
vi.mock('../../db/posts/remotePostMediaRepository', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../db/posts/remotePostMediaRepository')>();
  return {
    postMediaItems: actual.postMediaItems,
    findRemoteMediaOwner: deps.owner,
    findPostsShowingRemoteMedia: deps.showing,
    replaceRemoteMediaWithDurableFile: deps.replace,
    stillOwnedBy: () => async () => true,
  };
});
vi.mock('../../db/federation/mediaCacheRepository', () => ({ lookupMediaCacheRow: deps.cacheRow }));
vi.mock('../../db/federation/mediaDeletionRepository', () => ({
  enqueueFederatedMediaDeletions: deps.discard,
}));
vi.mock('../../services/media/mediaCache/cacheWorker', () => ({
  persistRemoteMediaForFederatedOwnerDetailed: deps.persist,
}));
vi.mock('../../services/media/mediaCache/oxyMediaStore', () => ({
  cachedMediaCdnUrl: (fileId: string) => `https://cloud.oxy.test/${fileId}`,
}));
vi.mock('../../services/media/mediaMetadataEnrichJob', () => ({
  enqueueMediaMetadataEnrich: deps.enrich,
}));
vi.mock('../../connectors/activitypub/xVideo', () => ({
  fittingBridgedXVideo: deps.xRendition,
}));
vi.mock('../../connectors/originEngagement/fetch', () => ({
  fetchActivityPubDocument: deps.fetchObject,
}));

import {
  copyPostMediaToOxy,
  copyPostsShowing,
  freshUrlFor,
} from '../../connectors/shared/remotePostMedia';

const NOW = new Date('2026-12-12T00:00:00Z');
/** `oe` is Meta's expiry in hex Unix seconds: 0x6B0A5173 is 2026-11-28. */
const expired = (name: string) =>
  `https://scontent-sea5-1.cdninstagram.com/v/t51/${name}_n.jpg?stp=dst&oh=00_A&oe=6B0A5173`;
const fresh = (name: string) =>
  `https://scontent-sea5-1.cdninstagram.com/v/t51/${name}_n.jpg?stp=dst&oh=00_B&oe=6C000000`;
const objectId = 'https://www.threads.net/ap/users/1/post/2/';
const owner = {
  ownerOxyUserId: 'owner',
  actorUri: 'https://www.threads.net/ap/users/1/',
  protocol: 'activitypub',
  activityId: objectId,
};
const file = (id: string) => ({
  ok: true,
  media: { oxyFileId: id, contentType: 'image/jpeg', sizeBytes: 10 },
});
const refused = { ok: false, reason: 'upstream-error', status: 403, permanent: false };

function post(media: Array<{ id: string; type: 'image' | 'video' }>) {
  return {
    id: 'post',
    oxyUserId: 'owner',
    federation: { actorUri: owner.actorUri, activityId: objectId },
    content: { media },
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  deps.owner.mockResolvedValue(owner);
  deps.cacheRow.mockResolvedValue(undefined);
  deps.replace.mockResolvedValue(true);
  deps.enrich.mockResolvedValue(true);
});

describe('copying a synced post’s media into Oxy', () => {
  it('copies from the media cache’s copy without asking the origin', async () => {
    deps.loadPost.mockResolvedValue(post([{ id: expired('a'), type: 'image' }]));
    deps.cacheRow.mockResolvedValue({ state: 'cached', oxyFileId: 'cache-file' });
    deps.persist.mockResolvedValue(file('durable'));

    const outcome = await copyPostMediaToOxy('post', () => NOW);

    expect(outcome).toEqual({ kind: 'done', items: ['copied'], refreshed: false });
    expect(deps.persist).toHaveBeenCalledWith(
      'https://cloud.oxy.test/cache-file',
      'owner',
      expect.anything(),
    );
    expect(deps.replace).toHaveBeenCalledWith(
      'post',
      expired('a'),
      file('durable').media,
      expect.any(Function),
    );
    expect(deps.fetchObject).not.toHaveBeenCalled();
  });

  it('reads the origin object again for an expired URL and copies its fresh URL', async () => {
    deps.loadPost.mockResolvedValue(
      post([
        { id: expired('a'), type: 'image' },
        { id: expired('b'), type: 'image' },
      ]),
    );
    deps.fetchObject.mockResolvedValue({
      kind: 'ok',
      document: {
        id: objectId,
        attachment: [
          { type: 'Document', mediaType: 'image/jpeg', url: fresh('b') },
          { type: 'Document', mediaType: 'image/jpeg', url: fresh('a') },
        ],
      },
    });
    deps.persist.mockImplementation(async (url: string) => file(url.includes('/a_') ? 'fa' : 'fb'));

    const outcome = await copyPostMediaToOxy('post', () => NOW);

    expect(outcome).toEqual({ kind: 'done', items: ['copied', 'copied'], refreshed: true });
    // The expired URLs are never fetched; the origin is read once for the post.
    expect(deps.persist.mock.calls.map(([url]) => url).sort()).toEqual(
      [fresh('a'), fresh('b')].sort(),
    );
    expect(deps.fetchObject).toHaveBeenCalledTimes(1);
    expect(deps.replace).toHaveBeenCalledWith(
      'post',
      expired('a'),
      file('fa').media,
      expect.any(Function),
    );
    expect(deps.replace).toHaveBeenCalledWith(
      'post',
      expired('b'),
      file('fb').media,
      expect.any(Function),
    );
  });

  it('refreshes from the origin when a URL with no stated expiry is refused', async () => {
    const stale = 'https://media.example/a.jpg?token=old';
    deps.loadPost.mockResolvedValue(post([{ id: stale, type: 'image' }]));
    deps.persist.mockResolvedValueOnce(refused).mockResolvedValueOnce(file('fa'));
    deps.fetchObject.mockResolvedValue({
      kind: 'ok',
      document: {
        id: objectId,
        attachment: [{ type: 'Image', url: 'https://media.example/a.jpg?token=new' }],
      },
    });

    const outcome = await copyPostMediaToOxy('post', () => NOW);

    expect(outcome).toMatchObject({ kind: 'done', items: ['copied'] });
    expect(deps.persist.mock.calls.map(([url]) => url)).toEqual([
      stale,
      'https://media.example/a.jpg?token=new',
    ]);
  });

  it('calls an item unavailable when its origin object is gone, and defers one it cannot read', async () => {
    deps.loadPost.mockResolvedValue(post([{ id: expired('a'), type: 'image' }]));
    deps.fetchObject.mockResolvedValueOnce({ kind: 'status', status: 410 });
    expect(await copyPostMediaToOxy('post', () => NOW)).toMatchObject({ items: ['unavailable'] });

    deps.fetchObject.mockResolvedValueOnce({ kind: 'unreachable' });
    expect(await copyPostMediaToOxy('post', () => NOW)).toMatchObject({ items: ['deferred'] });
    expect(deps.replace).not.toHaveBeenCalled();
  });

  it('stops at Oxy’s write budget and says how long to wait', async () => {
    deps.loadPost.mockResolvedValue(post([{ id: 'https://media.example/a.jpg', type: 'image' }]));
    deps.persist.mockResolvedValue({
      ok: false,
      reason: 'budget-spent',
      permanent: false,
      retryAfterMs: 5000,
    });

    expect(await copyPostMediaToOxy('post', () => NOW)).toEqual({
      kind: 'budget-spent',
      items: [],
      retryAfterMs: 5000,
    });
  });

  it('queues the file for deletion when an edit wins the race', async () => {
    deps.loadPost.mockResolvedValue(post([{ id: 'https://media.example/a.jpg', type: 'image' }]));
    deps.persist.mockResolvedValue(file('orphan'));
    deps.replace.mockResolvedValue(false);

    expect(await copyPostMediaToOxy('post', () => NOW)).toMatchObject({ items: ['deferred'] });
    expect(deps.discard).toHaveBeenCalledWith(['orphan']);
  });

  it('copies X’s best rendition that fits when the bridged X video is too large', async () => {
    const note = 'https://bird.makeup/users/brivael/statuses/2131517208438153349';
    const huge = 'https://video.twimg.com/amplify_video/1/vid/avc1/3840x2160/a.mp4';
    const fits = 'https://video.twimg.com/amplify_video/1/vid/avc1/1920x1080/b.mp4?tag=29';
    deps.owner.mockResolvedValue({ ...owner, activityId: note });
    deps.loadPost.mockResolvedValue(post([{ id: huge, type: 'video' }]));
    deps.persist
      .mockResolvedValueOnce({ ok: false, reason: 'too-large', permanent: false })
      .mockResolvedValueOnce(file('fits'));
    deps.xRendition.mockResolvedValue(fits);

    expect(await copyPostMediaToOxy('post', () => NOW)).toMatchObject({ items: ['copied'] });
    expect(deps.xRendition).toHaveBeenCalledWith(note, huge);
    expect(deps.persist.mock.calls.map(([url]) => url)).toEqual([huge, fits]);
    // The stored item (the bridge's address) is the one that becomes the file.
    expect(deps.replace).toHaveBeenCalledWith(
      'post',
      huge,
      file('fits').media,
      expect.any(Function),
    );
  });

  it('leaves a too-large video with no smaller rendition for a later pass', async () => {
    deps.loadPost.mockResolvedValue(post([{ id: 'https://media.example/a.mp4', type: 'video' }]));
    deps.persist.mockResolvedValue({ ok: false, reason: 'too-large', permanent: false });
    deps.xRendition.mockResolvedValue(undefined);

    expect(await copyPostMediaToOxy('post', () => NOW)).toMatchObject({ items: ['deferred'] });
    expect(deps.persist).toHaveBeenCalledTimes(1);
  });

  it('copies nothing for a post with no federated author account', async () => {
    deps.loadPost.mockResolvedValue(post([{ id: 'https://media.example/a.jpg', type: 'image' }]));
    deps.owner.mockResolvedValue(undefined);

    expect(await copyPostMediaToOxy('post', () => NOW)).toEqual({ kind: 'not-synced' });
    expect(deps.persist).not.toHaveBeenCalled();
  });
});

describe('matching a stored item to the origin’s fresh one', () => {
  const items = (...urls: string[]) => urls.map((id) => ({ id, type: 'image' as const }));

  it('matches by file name whatever the order', () => {
    expect(freshUrlFor(expired('a'), 0, 2, items(fresh('b'), fresh('a')))).toBe(fresh('a'));
  });

  it('falls back to the position when no name matches and the counts agree', () => {
    expect(
      freshUrlFor(
        'https://x.example/1?sig=a',
        1,
        2,
        items('https://x.example/p', 'https://x.example/q'),
      ),
    ).toBe('https://x.example/q');
  });

  it('gives nothing when neither the name nor the count tells', () => {
    expect(
      freshUrlFor('https://x.example/1?sig=a', 0, 2, items('https://x.example/p')),
    ).toBeUndefined();
  });
});

describe('copying the posts that show media the cache just cached', () => {
  it('copies each post from the cache’s copy, and stops at Oxy’s write budget', async () => {
    const url = 'https://media.example/a.jpg';
    deps.showing.mockResolvedValue(['post']);
    deps.loadPost.mockResolvedValue(post([{ id: url, type: 'image' }]));
    deps.cacheRow.mockResolvedValue({ state: 'cached', oxyFileId: 'cache-file' });
    deps.persist.mockResolvedValueOnce(file('durable')).mockResolvedValue({
      ok: false,
      reason: 'budget-spent',
      permanent: false,
      retryAfterMs: 1000,
    });

    await copyPostsShowing([url, 'https://media.example/b.jpg', 'https://media.example/c.jpg']);

    expect(deps.replace).toHaveBeenCalledWith(
      'post',
      url,
      file('durable').media,
      expect.any(Function),
    );
    // The second URL hit the budget, so the third was never tried.
    expect(deps.showing).toHaveBeenCalledTimes(2);
  });

  it('never throws when a lookup fails', async () => {
    deps.showing.mockRejectedValue(new Error('database down'));
    await expect(copyPostsShowing(['https://media.example/a.jpg'])).resolves.toBeUndefined();
  });
});
