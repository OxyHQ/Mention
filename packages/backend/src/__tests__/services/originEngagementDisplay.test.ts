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

const { snapshots, emissions, requested } = vi.hoisted(() => ({
  snapshots: new Map<string, unknown>(),
  emissions: [] as PostEngagementCountsPayload[],
  requested: vi.fn(),
}));

vi.mock('../../connectors/originEngagement/store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../connectors/originEngagement/store')>()),
  readOriginSnapshots: vi.fn(
    async (ids: string[]) =>
      new Map(ids.flatMap((id) => (snapshots.has(id) ? [[id, snapshots.get(id)]] : []))),
  ),
  readOriginSnapshot: vi.fn(async (id: string) => snapshots.get(id)),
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
  snapshots.clear();
  emissions.length = 0;
  requested.mockClear();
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
      originEngagementLive: true,
    });

    expect(dto.engagement).toMatchObject({ likes: 3, reposts: 18, replies: 1 });
    await vi.waitFor(() => expect(requested).toHaveBeenCalledTimes(1));
    expect(requested.mock.calls[0][0]).toMatchObject([
      { postId: post.id, live: true, target: { network: 'bluesky' } },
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

  it("moves the number for the reader's own like on a network that never hears of it", async () => {
    const post = await imported();
    origin(post.id);
    const viewer = scope.user('liker');

    await expect(vote(likePost, post.id, viewer)).resolves.toMatchObject({ likesCount: 36562 });
    const [dto] = await service.hydratePosts([post], {
      maxDepth: 0,
      viewerId: viewer,
      safetyRequester: { accessToken: 'viewer-session' },
    });
    expect(dto.engagement.likes).toBe(36562);
    await expect(vote(unlikePost, post.id, viewer)).resolves.toMatchObject({ likesCount: 36561 });
    expect(await storedLikes(post.id)).toBe(3);
    // The room is everybody: nobody's own like is added to what it is sent.
    await vi.waitFor(() => expect(emissions.length).toBeGreaterThanOrEqual(2));
    expect(emissions.every((payload) => payload.likesCount === 36561)).toBe(true);
  });

  it('counts a like once on an origin that receives it', async () => {
    const post = await imported('https://remote.example/users/a/statuses/origin-display-ap');
    origin(post.id, 'activitypub');
    const viewer = scope.user('ap-liker');

    // The total read before the like cannot hold it.
    await expect(vote(likePost, post.id, viewer)).resolves.toMatchObject({ likesCount: 36562 });
    // An unchanged vote adds nothing: a later total already holds the like.
    await expect(vote(likePost, post.id, viewer)).resolves.toMatchObject({ likesCount: 36561 });
  });

  it('sends the room the origin totals where they are larger', async () => {
    const post = await imported();
    origin(post.id);

    await broadcastPostEngagement({
      event: 'post:liked',
      postId: post.id,
      counts: { likes: 4, boosts: 19, replies: 2, saves: 7 },
    });

    expect(emissions[0]).toMatchObject({
      likesCount: 36561,
      repostsCount: 5465,
      repliesCount: 474,
      savesCount: 7,
    });
  });
});
