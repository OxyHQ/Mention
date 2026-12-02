/**
 * The counts a reader is shown for an imported post, against real rows and
 * through the three surfaces that show them: the post DTO, the vote response and
 * the live post room. They answer the same number, a person's own like or unlike
 * moves it by exactly one, hiding applies after composing, and nothing stored
 * changes.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST_ENGAGEMENT_EVENTS } from '@mention/shared-types';
import { adultSafetyFixture } from '../helpers/adultSafety';

const state = vi.hoisted(() => ({
  emitted: [] as Array<Record<string, unknown>>,
}));

vi.mock('../../runtime/socketServer', () => ({
  getRuntimeSocketServer: () => ({
    to: () => ({
      emit: (_event: string, payload: Record<string, unknown>) => state.emitted.push(payload),
    }),
  }),
}));
vi.mock('../../services/posts/access/postReadAccess', () => ({
  canRequestReadPost: vi.fn(async () => true),
}));
vi.mock('../../runtime/oxyClient', () => ({
  getRuntimeOxyClient: () => ({
    getUserById: vi.fn(),
    getUserFollowing: vi.fn(async () => []),
    getUserFollowers: vi.fn(async () => []),
  }),
}));
vi.mock('../../utils/oxyHelpers', () => ({
  createScopedOxyClient: () => ({}),
  callerOxyUser: () => undefined,
  callerAccountAccess: () => undefined,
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
vi.mock('../../services/moderation/crowdSourceClient', () => ({
  getCrowdSourceClient: () => ({ communityNotes: { shown: async () => [] } }),
}));

import { eq } from 'drizzle-orm';
import { likePost, unlikePost } from '../../controllers/posts/likes';
import { config } from '../../config';
import * as originRepository from '../../db/posts/originEngagementRepository';
import { loadPostRecord, readPostCounters } from '../../db/posts/postRepository';
import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { likes, postOriginEngagement } from '../../db/schema/engagement';
import { posts } from '../../db/schema/posts';
import { userSettings } from '../../db/schema/userProfile';
import { composeShownCounts } from '../../services/engagement/shownEngagement';
import { broadcastPostEngagement } from '../../services/engagement/postEngagementBroadcast';
import { PostHydrationService } from '../../services/posts/PostHydrationService';
import { clearPostScope, postScope, seedPost } from '../helpers/postFixtures';

const scope = postScope('shown-engagement');
const AUTHOR = scope.user('author');
const VIEWER = scope.user('viewer');
const OTHER = scope.user('other');
const configured = config.federation.originTotalsDisplay;
const service = new PostHydrationService();

interface Stored {
  likes: number;
  reposts?: number;
  federatedReposts?: number;
  replies?: number;
}

async function imported(
  stored: Stored,
  origin?: Partial<typeof postOriginEngagement.$inferInsert>,
): Promise<string> {
  const post = await seedPost(scope, {
    oxyUserId: AUTHOR,
    federation: { activityId: `https://origin.test/notes/${Math.random().toString(36).slice(2)}` },
  });
  await getDb()
    .update(posts)
    .set({
      statsLikesCount: stored.likes,
      statsRepostsCount: stored.reposts ?? 0,
      statsFederatedRepostsCount: stored.federatedReposts ?? 0,
      statsCommentsCount: stored.replies ?? 0,
    })
    .where(eq(posts.id, post.id));
  if (origin) {
    await getDb()
      .insert(postOriginEngagement)
      .values({ postId: post.id, source: 'atproto', observedAt: new Date(), ...origin });
  }
  return post.id;
}

async function dto(postId: string, viewerId?: string) {
  const record = await loadPostRecord(postId);
  const [hydrated] = await service.hydratePosts([record as never], {
    viewerId,
    safetyRequester: { accessToken: viewerId ? 'token' : null },
    includeQuoteCounts: true,
  });
  return hydrated.engagement;
}

async function vote(
  handler: typeof likePost,
  postId: string,
  value?: 1 | -1,
): Promise<number | null> {
  let body: { likesCount?: number | null } = {};
  const res = {
    status: () => res,
    json: (payload: typeof body) => {
      body = payload;
      return res;
    },
  };
  await handler(
    {
      params: { id: postId },
      body: value ? { value } : {},
      query: {},
      headers: {},
      user: { id: VIEWER },
      accessToken: 'token',
    } as never,
    res as never,
  );
  return body.likesCount ?? null;
}

/** The number the room was last sent, once the detached broadcast has landed. */
async function roomLikes(sent: number): Promise<number | undefined> {
  await vi.waitFor(() => expect(state.emitted.length).toBeGreaterThan(sent));
  return state.emitted.at(-1)?.likesCount as number | undefined;
}

/** Vote, and require the response, the room and a reload to agree on one number. */
async function act(handler: typeof likePost, postId: string, value?: 1 | -1): Promise<number> {
  const sent = state.emitted.length;
  const answered = await vote(handler, postId, value);
  const room = await roomLikes(sent);
  const reloaded = (await dto(postId, VIEWER)).likes;
  expect({ room, reloaded }).toEqual({ room: answered, reloaded: answered });
  return answered as number;
}

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(() => {
  config.federation.originTotalsDisplay = 'on';
  state.emitted.length = 0;
});

afterEach(async () => {
  config.federation.originTotalsDisplay = configured;
  await getDb().delete(userSettings).where(eq(userSettings.oxyUserId, AUTHOR));
  await clearPostScope(scope);
});

afterAll(async () => {
  await closePostgres();
});

describe('composeShownCounts', () => {
  const origin = {
    likes: 100,
    reposts: 40,
    replies: 7,
    quotes: 3,
    includedLikes: 2,
    includedReposts: 1,
    localLikes: 5,
  };

  it('composes only the counts it is given, and keeps unknown ones stored', () => {
    expect(composeShownCounts({ likes: 9 }, origin)).toEqual({ likes: 103 });
    expect(composeShownCounts({ likes: 9 }, { ...origin, likes: null })).toEqual({ likes: 9 });
    expect(composeShownCounts({ likes: 9 }, undefined)).toEqual({ likes: 9 });
  });

  it('leaves reposts as stored when the federated ones are unknown', () => {
    expect(composeShownCounts({ reposts: 4 }, origin)).toEqual({ reposts: 4 });
    expect(composeShownCounts({ reposts: 4, federatedReposts: 1 }, origin)).toEqual({
      reposts: 42,
      federatedReposts: 1,
    });
  });
});

describe('the switch', () => {
  it('is off by default', () => {
    expect(configured).toBe('off');
  });

  it('off shows Mention’s own counters on every surface', async () => {
    config.federation.originTotalsDisplay = 'off';
    const postId = await imported({ likes: 3 }, { likes: 36_561, localLikes: 0 });
    expect((await dto(postId)).likes).toBe(3);
    await expect(act(likePost, postId, 1)).resolves.toBe(4);
  });
});

describe('what a reader is shown', () => {
  it('composes every count of the DTO, for every reader alike', async () => {
    const postId = await imported(
      { likes: 3, reposts: 18, federatedReposts: 17, replies: 1 },
      { likes: 36_561, reposts: 5_465, replies: 474, quotes: 160 },
    );
    const expected = { likes: 36_561, reposts: 5_466, boosts: 5_466, replies: 474, quotes: 160 };
    await expect(dto(postId)).resolves.toMatchObject(expected);
    await expect(dto(postId, VIEWER)).resolves.toMatchObject(expected);
  });

  it('shows the stored counters of a post with no row', async () => {
    const postId = await imported({ likes: 3, replies: 2 });
    await expect(dto(postId)).resolves.toMatchObject({ likes: 3, replies: 2 });
  });

  it('hides after composing, on every surface', async () => {
    const postId = await imported({ likes: 3, replies: 1 }, { likes: 500, replies: 20 });
    await getDb().insert(userSettings).values({ oxyUserId: AUTHOR, privacyHideLikeCounts: true });

    await expect(dto(postId)).resolves.toMatchObject({ likes: null, replies: 20 });
    await expect(vote(likePost, postId, 1)).resolves.toBeNull();
    state.emitted.length = 0;
    await broadcastPostEngagement({
      event: POST_ENGAGEMENT_EVENTS.LIKED,
      postId,
      authorOxyUserId: AUTHOR,
      counts: { likes: 4, replies: 1 },
    });
    expect(state.emitted.at(-1)).toMatchObject({ repliesCount: 20 });
    expect(state.emitted.at(-1)).not.toHaveProperty('likesCount');
  });

  it('composes the reposts the room is sent', async () => {
    const postId = await imported(
      { likes: 0, reposts: 2, federatedReposts: 1 },
      { reposts: 40, includedReposts: 0 },
    );
    await broadcastPostEngagement({
      event: POST_ENGAGEMENT_EVENTS.REPOSTED,
      postId,
      counts: { boosts: 2 },
    });
    expect(state.emitted.at(-1)).toMatchObject({ repostsCount: 41, boostsCount: 41 });
  });

  it('never writes a stored counter', async () => {
    const postId = await imported({ likes: 3, replies: 1 }, { likes: 500, replies: 20 });
    await dto(postId);
    const [row] = await getDb()
      .select({ likes: posts.statsLikesCount, replies: posts.statsCommentsCount })
      .from(posts)
      .where(eq(posts.id, postId));
    expect(row).toEqual({ likes: 3, replies: 1 });
  });
});

describe('what a broadcast reads', () => {
  it('reads no origin row for a post written here, and one for an imported one', async () => {
    const reads = vi.spyOn(originRepository, 'readOriginRows');
    const native = await seedPost(scope, { oxyUserId: AUTHOR });
    await vote(likePost, native.id, 1);
    await vi.waitFor(() => expect(state.emitted.length).toBeGreaterThan(0));
    expect(reads).not.toHaveBeenCalled();
    for (const [boosts, imported] of [
      [1, (await readPostCounters(native.id))?.imported],
      [0, false],
    ] as const) {
      await broadcastPostEngagement({
        event: POST_ENGAGEMENT_EVENTS.REPOSTED,
        postId: native.id,
        counts: { boosts },
        imported,
      });
    }
    expect(reads).not.toHaveBeenCalled();

    const mirrored = await imported({ likes: 1 }, { likes: 9 });
    expect((await readPostCounters(mirrored))?.imported).toBe(true);
    await act(likePost, mirrored, 1);
    expect(reads).toHaveBeenCalled();
    reads.mockRestore();
  });
});

describe('a person’s own vote moves the shown number by exactly one', () => {
  it.each([
    ['the origin is far ahead', { likes: 3 }, { likes: 36_561 }],
    ['Mention is ahead of the origin', { likes: 40 }, { likes: 2 }],
    ['the two are level', { likes: 10 }, { likes: 10 }],
    ['the total includes likes made here', { likes: 5 }, { likes: 8, includedLikes: 5 }],
    ['more is included than the total', { likes: 1 }, { likes: 1, includedLikes: 4 }],
    ['the origin publishes no likes', { likes: 3 }, { replies: 9 }],
  ])('when %s', async (_label, stored, origin) => {
    // `local_likes` starts at the upvotes made here: another account's.
    const postId = await imported(stored, { localLikes: 1, ...origin });
    await getDb().insert(likes).values({ postId, userId: OTHER, value: 1 });
    const before = (await dto(postId, VIEWER)).likes as number;

    await expect(act(likePost, postId, 1)).resolves.toBe(before + 1);
    await expect(act(unlikePost, postId)).resolves.toBe(before);
    await expect(act(likePost, postId, 1)).resolves.toBe(before + 1);
    // A switch to a downvote takes the like back, and back again gives it.
    await expect(act(likePost, postId, -1)).resolves.toBe(before);
    await expect(act(likePost, postId, 1)).resolves.toBe(before + 1);
  });

  it.each([
    ['removed', unlikePost, undefined],
    ['switched to a downvote', likePost, -1 as const],
  ])('when a like mirrored from the origin is %s and made again', async (_label, take, value) => {
    // The person liked it on the origin: the like is in both totals.
    const postId = await imported({ likes: 1 }, { likes: 50, localLikes: 0 });
    await getDb().insert(likes).values({ postId, userId: VIEWER, value: 1, provenance: 'origin' });
    const before = (await dto(postId, VIEWER)).likes as number;
    expect(before).toBe(50);

    await expect(act(take, postId, value)).resolves.toBe(before - 1);
    await expect(act(likePost, postId, 1)).resolves.toBe(before);
  });

  it('keeps stored counters moving as they did', async () => {
    const postId = await imported({ likes: 3 }, { likes: 500 });
    await act(likePost, postId, 1);
    const [row] = await getDb()
      .select({ likes: posts.statsLikesCount })
      .from(posts)
      .where(eq(posts.id, postId));
    expect(row?.likes).toBe(4);
  });
});
