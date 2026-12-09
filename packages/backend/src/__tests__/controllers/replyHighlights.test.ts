import { adultSafetyFixture } from '../helpers/adultSafety';
/**
 * A post author's pinned reply and creator hearts, against real rows: who may pin and heart
 * (`services/posts/replyHighlights.ts`), and how `getRepliesFeed` shows them — the pinned reply
 * first on the first page whatever the sort and never again after it, and `pinned` /
 * `creatorHeart` on the items. Hydration is a passthrough and Oxy is faked, as in
 * `getRepliesFeedSpine.test.ts`.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../../runtime/socketServer', () => ({
  getRuntimeSocketServer: () => undefined,
}));

vi.mock('../../services/posts/access/postReadAccess', () => ({
  canRequestReadPost: vi.fn(async () => true),
}));
vi.mock('../../services/posts/PostHydrationService', () => ({
  postHydrationService: {
    hydratePosts: vi.fn(async (records: Array<{ id: string; oxyUserId: string }>) =>
      records.map((record) => ({ ...record, user: { id: record.oxyUserId } })),
    ),
  },
  resolveUserSummaries: vi.fn(async () => new Map()),
}));

vi.mock('../../mtn/UserPrivacyManager', () => ({
  UserPrivacyManager: { loadPrivacyState: vi.fn(async () => ({ excludedUserIds: new Set() })) },
}));

const scopedClient = vi.hoisted(() => ({
  privacy: { blocked: async () => [], restricted: async () => [] },
  follows: { following: async () => [], followers: async () => [] },
}));
vi.mock('../../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => ({ safety: adultSafetyFixture() }),
  createScopedOxyClient: () => scopedClient,
  callerOxyUser: () => undefined,
  // No account access: only a post's own owner may manage it here.
  callerAccountAccess: () => undefined,
}));

import express from 'express';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { deletePostRecord } from '../../db/posts/postRepository';
import { postCreatorHearts, postReplyPins } from '../../db/schema/replyHighlights';
import { feedController } from '../../controllers/feed.controller';
import {
  heartPostReply,
  pinPostReply,
  unheartPostReply,
  unpinPostReply,
} from '../../controllers/posts/replyHighlights';
import { clearPostScope, postScope, seedPost } from '../helpers/postFixtures';

const scope = postScope('reply-highlights');
const OP = scope.user('op');
const OTHER = scope.user('other');

function makeApp(viewer: string | undefined) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (viewer) (req as typeof req & { user: { id: string } }).user = { id: viewer };
    next();
  });
  app.post('/posts/:id/pin-reply', pinPostReply);
  app.delete('/posts/:id/pin-reply', unpinPostReply);
  app.post('/posts/:id/creator-heart', heartPostReply);
  app.delete('/posts/:id/creator-heart', unheartPostReply);
  return app;
}

interface Item {
  id: string;
  pinned?: boolean;
  creatorHeart?: boolean;
}

async function fetchReplies(
  parentId: string,
  query: Record<string, string> = {},
): Promise<{ items: Item[]; hasMore?: boolean; nextCursor?: string }> {
  let body: unknown;
  const res = {
    status() {
      return this;
    },
    json(value: unknown) {
      body = value;
      return this;
    },
  };
  await feedController.getRepliesFeed(
    {
      query,
      params: { parentId },
      user: { id: 'viewer' },
      headers: { authorization: 'Bearer viewer-token' },
      accessToken: 'viewer-token',
    } as never,
    res as never,
  );
  if (!body) throw new Error('handler produced no response body');
  return body as { items: Item[]; hasMore?: boolean; nextCursor?: string };
}

/** A post by OP and `n` replies to it by OTHER, oldest first. */
async function seedConversation(n: number) {
  const post = await seedPost(scope, { oxyUserId: OP });
  const replies: string[] = [];
  for (let index = 0; index < n; index += 1) {
    const reply = await seedPost(scope, {
      oxyUserId: OTHER,
      parentPostId: post.id,
      createdAt: new Date(Date.now() - (n - index) * 1_000),
    });
    replies.push(reply.id);
  }
  return { postId: post.id, replies };
}

beforeAll(async () => {
  await connectPostgres();
});

afterEach(async () => {
  await clearPostScope(scope);
});

afterAll(async () => {
  await closePostgres();
});

describe('pinning a reply', () => {
  it("is the post author's alone, and only for a direct reply", async () => {
    const { postId, replies } = await seedConversation(2);
    const nested = await seedPost(scope, { oxyUserId: OP, parentPostId: replies[0] });

    await request(makeApp(undefined))
      .post(`/posts/${postId}/pin-reply`)
      .send({ replyId: replies[0] })
      .expect(401);
    const stranger = await request(makeApp(OTHER))
      .post(`/posts/${postId}/pin-reply`)
      .send({ replyId: replies[0] });
    expect([403, 404]).toContain(stranger.status);
    await request(makeApp(OP)).post(`/posts/${postId}/pin-reply`).send({}).expect(400);
    await request(makeApp(OP))
      .post(`/posts/${postId}/pin-reply`)
      .send({ replyId: nested.id })
      .expect(404);

    const pinned = await request(makeApp(OP))
      .post(`/posts/${postId}/pin-reply`)
      .send({ replyId: replies[0] })
      .expect(200);
    expect(pinned.body).toEqual({ pinnedReplyId: replies[0] });

    // A second pin replaces the first.
    await request(makeApp(OP))
      .post(`/posts/${postId}/pin-reply`)
      .send({ replyId: replies[1] })
      .expect(200);
    const rows = await getDb().select().from(postReplyPins).where(eq(postReplyPins.postId, postId));
    expect(rows.map((row) => row.replyId)).toEqual([replies[1]]);

    await request(makeApp(OP)).delete(`/posts/${postId}/pin-reply`).expect(204);
    expect(
      await getDb().select().from(postReplyPins).where(eq(postReplyPins.postId, postId)),
    ).toEqual([]);
  });

  it('leads the first page whatever the sort, and never repeats on a later page', async () => {
    const { postId, replies } = await seedConversation(4);
    const pinnedId = replies[2];
    await request(makeApp(OP))
      .post(`/posts/${postId}/pin-reply`)
      .send({ replyId: pinnedId })
      .expect(200);

    for (const sort of ['newest', 'oldest', 'best']) {
      const seen: string[] = [];
      let cursor: string | undefined;
      let first = true;
      for (let guard = 0; guard < 6; guard += 1) {
        const body = await fetchReplies(postId, {
          sort,
          limit: '2',
          ...(cursor ? { cursor } : {}),
        });
        if (first) {
          expect(body.items[0]).toMatchObject({ id: pinnedId, pinned: true });
          first = false;
        }
        seen.push(...body.items.map((item) => item.id));
        if (!body.hasMore || !body.nextCursor) break;
        cursor = body.nextCursor;
      }
      expect(seen.filter((id) => id === pinnedId)).toHaveLength(1);
      expect(new Set(seen)).toEqual(new Set(replies));
    }
  });

  it('goes with its reply', async () => {
    const { postId, replies } = await seedConversation(1);
    await request(makeApp(OP))
      .post(`/posts/${postId}/pin-reply`)
      .send({ replyId: replies[0] })
      .expect(200);
    await deletePostRecord(replies[0], undefined);
    expect(
      await getDb().select().from(postReplyPins).where(eq(postReplyPins.postId, postId)),
    ).toEqual([]);
    expect((await fetchReplies(postId)).items).toEqual([]);
  });
});

describe('the creator heart', () => {
  it('is given by the author of the post the reply answers, and shows on the reply', async () => {
    const { postId, replies } = await seedConversation(2);
    const stranger = await request(makeApp(OTHER)).post(`/posts/${replies[0]}/creator-heart`);
    expect([403, 404]).toContain(stranger.status);
    await request(makeApp(OP)).post(`/posts/${postId}/creator-heart`).expect(400);

    await request(makeApp(OP)).post(`/posts/${replies[0]}/creator-heart`).expect(200);
    // Idempotent.
    await request(makeApp(OP)).post(`/posts/${replies[0]}/creator-heart`).expect(200);

    const items = (await fetchReplies(postId)).items;
    expect(items.find((item) => item.id === replies[0])?.creatorHeart).toBe(true);
    expect(items.find((item) => item.id === replies[1])?.creatorHeart).toBeUndefined();

    await request(makeApp(OP)).delete(`/posts/${replies[0]}/creator-heart`).expect(204);
    expect(
      await getDb()
        .select()
        .from(postCreatorHearts)
        .where(eq(postCreatorHearts.replyId, replies[0])),
    ).toEqual([]);
  });
});
