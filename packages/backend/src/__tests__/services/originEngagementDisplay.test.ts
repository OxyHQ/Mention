// This domain fixture already replaces Oxy identity. Community notes are a
// separate network boundary; the workload transport has its own real HTTP gate.
vi.mock('../../services/moderation/crowdSourceClient', () => ({
  getCrowdSourceClient: () => ({ communityNotes: { shown: async () => [] } }),
}));
import { adultSafetyFixture } from '../helpers/adultSafety';
/**
 * Where an imported post's origin totals show, and where they never go.
 *
 * The totals live in Redis (in memory here). A post DTO, the vote response and
 * the live room show `max(stored, origin)`; `posts.stats_*`, which ranking
 * reads, keeps counting only what Mention holds.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { PostVisibility, type PostEngagementCountsPayload } from '@mention/shared-types';

const { snapshots, emissions, requested, reads } = vi.hoisted(() => {
  // The operator's switch, on: `config` reads the environment once at import.
  vi.stubEnv('ORIGIN_ENGAGEMENT_ENABLED', 'true');
  return {
    snapshots: new Map<string, Record<string, unknown>>(),
    emissions: [] as PostEngagementCountsPayload[],
    requested: vi.fn(),
    reads: vi.fn(),
  };
});

// The Redis half, in memory; its scripts have their own suite.
vi.mock('../../connectors/originEngagement/store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../connectors/originEngagement/store')>()),
  readOriginRecords: vi.fn(async (ids: string[]) => {
    reads(ids);
    return new Map(
      ids.flatMap((id) => {
        const snapshot = snapshots.get(id);
        return snapshot ? [[id, { attemptedAt: snapshot.fetchedAt, snapshot }]] : [];
      }),
    );
  }),
  adjustOriginCount: vi.fn(async (id: string, field: string, delta: number) => {
    const snapshot = snapshots.get(id);
    if (snapshot?.network !== 'activitypub') return;
    snapshot[field] = Math.max(0, (snapshot[field] as number) + delta);
  }),
}));
vi.mock('../../connectors/originEngagement/refresh', () => ({
  requestOriginRefresh: requested,
}));
vi.mock('../../runtime/socketServer', () => ({
  getRuntimeSocketServer: () => ({
    to: () => ({
      emit: (_event: string, payload: PostEngagementCountsPayload) => emissions.push(payload),
    }),
  }),
}));
vi.mock('../../services/posts/access/postReadAccess', () => ({
  canRequestReadPost: vi.fn(async () => true),
}));
vi.mock('../../runtime/oxyClient', () => ({
  getRuntimeOxyClient: () => ({
    getUserById: vi.fn(async () => null),
    getUserFollowing: vi.fn(async () => []),
    getUserFollowers: vi.fn(async () => []),
  }),
}));
vi.mock('../../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => ({
    safety: adultSafetyFixture(),
    getUsersByIds: vi.fn(async () => []),
    getClarityDocuments: vi.fn(async () => ({})),
    getFileDownloadUrl: (id: string) => `https://cdn.test/${id}`,
  }),
}));
vi.mock('../../utils/privacyHelpers', () => ({
  getBlockedUserIds: vi.fn(async () => []),
  getRestrictedUserIds: vi.fn(async () => []),
  extractFollowingIds: vi.fn(() => []),
  extractFollowersIds: vi.fn(() => []),
}));
vi.mock('../../services/accounts/userSummaryCache', () => ({
  mget: vi.fn(async () => new Map()),
  mset: vi.fn(async () => undefined),
}));

import { config } from '../../config';
import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { userSettings } from '../../db/schema/userProfile';
import { posts } from '../../db/schema/posts';
import { likePost, unlikePost } from '../../controllers/posts/likes';
import { broadcastPostEngagement } from '../../services/engagement/postEngagementBroadcast';
import { PostHydrationService } from '../../services/posts/PostHydrationService';
import { clearPostScope, postScope, seedPost } from '../helpers/postFixtures';

const scope = postScope('origin-engagement-display');
const AUTHOR = scope.user('author');
const service = new PostHydrationService();
let sequence = 0;

/** An imported post holding 3 likes, 18 reposts and 1 reply of Mention's own. */
async function imported(activityId?: string) {
  sequence += 1;
  const uri =
    activityId ??
    `at://did:plc:npxkz3ci2tg5zkernh72s5ki/app.bsky.feed.post/${scope.name}-${sequence}`;
  const post = await seedPost(scope, { oxyUserId: AUTHOR, federation: { activityId: uri } });
  await getDb()
    .update(posts)
    .set({ statsLikesCount: 3, statsRepostsCount: 18, statsCommentsCount: 1 })
    .where(eq(posts.id, post.id));
  return { ...post, stats: { ...post.stats, likesCount: 3, boostsCount: 18, commentsCount: 1 } };
}

const origin = (postId: string, network = 'bluesky', fetchedAt = Date.now()) =>
  snapshots.set(postId, {
    network,
    fetchedAt,
    likes: 36561,
    reposts: 5465,
    replies: 474,
    quotes: 160,
  });

async function storedLikes(postId: string): Promise<number> {
  const [row] = await getDb()
    .select({ likes: posts.statsLikesCount })
    .from(posts)
    .where(eq(posts.id, postId));
  return row.likes;
}

async function vote(handler: typeof likePost, postId: string, userId: string) {
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
  await handler(
    { user: { id: userId }, params: { id: postId }, body: {}, headers: {} } as never,
    res as never,
  );
  return res.json.mock.calls[0][0] as { likesCount: number | null };
}

beforeAll(async () => {
  await connectPostgres();
});
beforeEach(() => {
  config.originEngagement.enabled = true;
  snapshots.clear();
  emissions.length = 0;
  requested.mockClear();
  reads.mockClear();
});
afterEach(async () => {
  await getDb().delete(userSettings).where(eq(userSettings.oxyUserId, AUTHOR));
  await clearPostScope(scope);
});
afterAll(async () => {
  await closePostgres();
});

describe('origin engagement totals', () => {
  it("shows an imported post's origin totals and leaves its counters alone", async () => {
    const post = await imported();
    origin(post.id);

    const [dto] = await service.hydratePosts([post], { maxDepth: 0, includeQuoteCounts: true });

    expect(dto.engagement).toMatchObject({
      likes: 36561,
      reposts: 5465,
      boosts: 5465,
      replies: 474,
      quotes: 160,
    });
    expect(await storedLikes(post.id)).toBe(3);
  });

  it('shows the stored counters until a total is known, and queues the read', async () => {
    const post = await imported();

    const [dto] = await service.hydratePosts([post], {
      maxDepth: 0,
      originEngagementPriority: true,
    });

    expect(dto.engagement).toMatchObject({ likes: 3, reposts: 18, replies: 1 });
    await vi.waitFor(() => expect(requested).toHaveBeenCalledTimes(1));
    expect(requested.mock.calls[0][0]).toMatchObject([
      { postId: post.id, priority: true, target: { network: 'bluesky' } },
    ]);
  });

  it('never shows less than Mention holds, and never touches a native post', async () => {
    const post = await imported();
    snapshots.set(post.id, { network: 'bluesky', fetchedAt: Date.now(), likes: 1 });
    const native = await seedPost(scope, { oxyUserId: AUTHOR });
    origin(native.id);

    const [dto, nativeDto] = await service.hydratePosts([post, native], { maxDepth: 0 });

    expect(dto.engagement).toMatchObject({ likes: 3, reposts: 18 });
    expect(nativeDto.engagement).toMatchObject({ likes: 0, reposts: 0, replies: 0 });
  });

  it('asks nothing about a post that is not public', async () => {
    const post = await imported();
    await getDb()
      .update(posts)
      .set({ visibility: PostVisibility.PRIVATE })
      .where(eq(posts.id, post.id));

    await service.hydratePosts([{ ...post, visibility: PostVisibility.PRIVATE }], {
      maxDepth: 0,
    });
    await new Promise((resolve) => setImmediate(resolve));

    expect(requested).not.toHaveBeenCalled();
  });

  it("keeps a hidden count hidden, whatever the origin's total", async () => {
    const post = await imported();
    origin(post.id);
    await getDb().insert(userSettings).values({ oxyUserId: AUTHOR, privacyHideLikeCounts: true });

    const [dto] = await service.hydratePosts([post], { maxDepth: 0 });

    expect(dto.engagement.likes).toBeNull();
    expect(dto.engagement.reposts).toBe(5465);
  });

  const reload = async (post: object, viewerId?: string) => {
    const [dto] = await service.hydratePosts([post], {
      maxDepth: 0,
      ...(viewerId ? { viewerId, safetyRequester: { accessToken: 'viewer-session' } } : {}),
    });
    return dto.engagement.likes;
  };

  it("moves the number for the reader's own like on a network that never hears of it", async () => {
    const post = await imported();
    origin(post.id);
    const viewer = scope.user('liker');

    await expect(vote(likePost, post.id, viewer)).resolves.toMatchObject({ likesCount: 36562 });
    expect(await reload(post, viewer)).toBe(36562);
    expect(await reload(post)).toBe(36561);
    await expect(vote(unlikePost, post.id, viewer)).resolves.toMatchObject({ likesCount: 36561 });
    expect(await reload(post, viewer)).toBe(36561);
    expect(await storedLikes(post.id)).toBe(3);
    // The room is not sent a number that would take a liker's own off the screen.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(emissions.every((payload) => payload.likesCount === undefined)).toBe(true);
  });

  it('answers a vote and a reload with one number on an origin that receives it', async () => {
    const post = await imported('https://remote.example/users/a/statuses/origin-display-ap');
    origin(post.id, 'activitypub');
    const viewer = scope.user('ap-liker');

    await expect(vote(likePost, post.id, viewer)).resolves.toMatchObject({ likesCount: 36562 });
    expect(await reload(post, viewer)).toBe(36562);
    expect(await reload(post)).toBe(36562);
    // A repeated like moves nothing.
    await expect(vote(likePost, post.id, viewer)).resolves.toMatchObject({ likesCount: 36562 });
    await expect(vote(unlikePost, post.id, viewer)).resolves.toMatchObject({ likesCount: 36561 });
    expect(await reload(post, viewer)).toBe(36561);
    await vi.waitFor(() => expect(emissions.length).toBeGreaterThanOrEqual(2));
    expect(emissions.map((payload) => payload.likesCount)).toEqual([36562, 36561]);
  });

  it('sends a room only what is the same for everybody in it', async () => {
    const post = await imported();
    origin(post.id);

    await broadcastPostEngagement({
      event: 'post:liked',
      postId: post.id,
      counts: { likes: 4, boosts: 19, replies: 2, saves: 7 },
    });

    expect(emissions[0]).toMatchObject({ repliesCount: 474, savesCount: 7 });
    expect(emissions[0].likesCount).toBeUndefined();
    expect(emissions[0].repostsCount).toBeUndefined();

    // A stored counter above the origin's total is the same number for all.
    await broadcastPostEngagement({
      event: 'post:liked',
      postId: post.id,
      counts: { likes: 40000 },
    });
    expect(emissions[1].likesCount).toBe(40000);
  });

  it('applies no held total to a post that stopped being public', async () => {
    const post = await imported();
    origin(post.id);
    await getDb()
      .update(posts)
      .set({ visibility: PostVisibility.FOLLOWERS_ONLY })
      .where(eq(posts.id, post.id));

    await expect(vote(likePost, post.id, scope.user('late'))).resolves.toMatchObject({
      likesCount: 4,
    });
    await vi.waitFor(() => expect(emissions.length).toBe(1));
    expect(emissions[0].likesCount).toBe(4);
  });

  it('touches neither Redis nor a remote while the switch is off', async () => {
    const post = await imported();
    origin(post.id);
    config.originEngagement.enabled = false;

    expect(await reload(post)).toBe(3);
    await expect(vote(likePost, post.id, scope.user('off'))).resolves.toMatchObject({
      likesCount: 4,
    });
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(reads).not.toHaveBeenCalled();
    expect(requested).not.toHaveBeenCalled();
    expect(snapshots.get(post.id)?.likes).toBe(36561);
  });
});
