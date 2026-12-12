/**
 * A like or a save sent with a plain repost's id lands on its original, the post
 * every client draws for the repost: never a silent vote kept on the repost row,
 * whose counts nobody is shown. A quote keeps its own.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../../runtime/socketServer', () => ({
  getRuntimeSocketServer: () => undefined,
}));
vi.mock('../../services/posts/access/postReadAccess', () => ({
  canRequestReadPost: vi.fn(async () => true),
}));

import { and, eq } from 'drizzle-orm';
import { savePost, unsavePost } from '../../controllers/posts/bookmarks';
import { likePost, unlikePost } from '../../controllers/posts/likes';
import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { bookmarks, likes } from '../../db/schema/engagement';
import { posts } from '../../db/schema/posts';
import { engagementTargetId } from '../../services/engagement/PostEngagementCommandService';
import { clearPostScope, postScope, seedPost } from '../helpers/postFixtures';

const scope = postScope('repost-engagement-target');
const AUTHOR = scope.user('author');
const REPOSTER = scope.user('reposter');
const VIEWER = scope.user('viewer');

/** An original and a plain repost of it by another account. */
async function repostOf(): Promise<{ original: string; repost: string }> {
  const original = await seedPost(scope, { oxyUserId: AUTHOR });
  const repost = await seedPost(scope, { oxyUserId: REPOSTER });
  await getDb()
    .update(posts)
    .set({ type: 'boost', repostOf: original.id })
    .where(eq(posts.id, repost.id));
  return { original: original.id, repost: repost.id };
}

/** Calls a handler as the viewer on `id` and answers its status and body. */
async function call(
  handler: typeof likePost,
  id: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const out = { status: 200, body: {} as Record<string, unknown> };
  const res = {
    status: (code: number) => {
      out.status = code;
      return res;
    },
    json: (payload: Record<string, unknown>) => {
      out.body = payload;
      return res;
    },
  };
  await handler(
    {
      params: { id },
      body: {},
      query: {},
      headers: {},
      user: { id: VIEWER },
      accessToken: 'token',
    } as never,
    res as never,
  );
  return out;
}

async function counters(id: string) {
  const [row] = await getDb()
    .select({ likes: posts.statsLikesCount, saves: posts.statsSavesCount })
    .from(posts)
    .where(eq(posts.id, id));
  return row;
}

async function liked(id: string): Promise<boolean> {
  const rows = await getDb()
    .select({ id: likes.id })
    .from(likes)
    .where(and(eq(likes.userId, VIEWER), eq(likes.postId, id)));
  return rows.length > 0;
}

async function saved(id: string): Promise<boolean> {
  const rows = await getDb()
    .select({ id: bookmarks.id })
    .from(bookmarks)
    .where(and(eq(bookmarks.userId, VIEWER), eq(bookmarks.postId, id)));
  return rows.length > 0;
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

describe('engagement on a repost id', () => {
  it('names the original for a plain repost, and itself for any other post', async () => {
    const { original, repost } = await repostOf();
    expect(await engagementTargetId(repost)).toBe(original);
    expect(await engagementTargetId(original)).toBe(original);
    expect(await engagementTargetId('no-such-post')).toBe('no-such-post');
  });

  it("likes and unlikes the original, its count answered, the repost's untouched", async () => {
    const { original, repost } = await repostOf();

    const like = await call(likePost, repost);
    expect(like.status).toBe(200);
    expect(like.body).toMatchObject({ likesCount: 1, liked: true });
    expect(await liked(original)).toBe(true);
    expect(await liked(repost)).toBe(false);
    expect((await counters(original))?.likes).toBe(1);
    expect((await counters(repost))?.likes).toBe(0);

    const unlike = await call(unlikePost, repost);
    expect(unlike.body).toMatchObject({ likesCount: 0, liked: false });
    expect(await liked(original)).toBe(false);
    expect((await counters(original))?.likes).toBe(0);
  });

  it("saves and unsaves the original, the repost's untouched", async () => {
    const { original, repost } = await repostOf();

    const save = await call(savePost, repost);
    expect(save.body).toMatchObject({ savesCount: 1 });
    expect(await saved(original)).toBe(true);
    expect(await saved(repost)).toBe(false);
    expect((await counters(repost))?.saves).toBe(0);

    const unsave = await call(unsavePost, repost);
    expect(unsave.body).toMatchObject({ savesCount: 0 });
    expect(await saved(original)).toBe(false);
  });

  it('a missing id still answers 404', async () => {
    expect((await call(likePost, 'no-such-post')).status).toBe(404);
  });
});
