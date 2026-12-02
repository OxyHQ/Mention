/**
 * `GET /statistics/user/activity` against real Postgres rows: every count is an
 * event dated inside the window, on any of the account's posts, never the
 * account's own action.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { getAccountActivity } from '../../controllers/statisticsActivity.controller';
import { activityWindow, queryAccountActivity } from '../../services/engagement/accountActivity';
import { closePostgres, connectPostgres, type Database } from '../../db/postgres';
import { posts } from '../../db/schema/posts';
import { postAuthorships } from '../../db/schema/postContent';
import { feedInteractions } from '../../db/schema/feeds';
import { likes } from '../../db/schema/engagement';

const DAY = 24 * 60 * 60 * 1000;
const now = new Date();
const daysAgo = (n: number) => new Date(now.getTime() - n * DAY);

let db: Database;
const createdPostIds: string[] = [];

async function seedPost(options: {
  owner: string;
  createdAt?: Date;
  type?: 'text' | 'boost' | 'quote';
  repostOf?: string;
  parentPostId?: string;
  quoteOf?: string;
}): Promise<string> {
  const createdAt = options.createdAt ?? now;
  const [post] = await db
    .insert(posts)
    .values({
      oxyUserId: options.owner,
      type: options.type ?? 'text',
      visibility: 'public',
      status: 'published',
      createdAt,
      ...(options.repostOf ? { repostOf: options.repostOf } : {}),
      ...(options.quoteOf ? { quoteOf: options.quoteOf } : {}),
      ...(options.parentPostId ? { parentPostId: options.parentPostId, isReply: true } : {}),
    })
    .returning({ id: posts.id, createdAt: posts.createdAt });
  createdPostIds.push(post.id);
  await db.insert(postAuthorships).values({
    postId: post.id,
    oxyUserId: options.owner,
    role: 'owner',
    status: 'accepted',
    postCreatedAt: post.createdAt,
  });
  return post.id;
}

async function seedEvent(
  postUri: string,
  viewer: string,
  event: 'impression' | 'click',
  createdAt: Date,
) {
  await db.insert(feedInteractions).values({
    userId: viewer,
    feedDescriptor: 'for_you',
    postUri,
    event,
    createdAt,
  });
}

beforeAll(async () => {
  db = await connectPostgres();
});

afterEach(async () => {
  if (createdPostIds.length > 0) {
    await db.delete(feedInteractions).where(inArray(feedInteractions.postUri, createdPostIds));
    await db.delete(posts).where(inArray(posts.id, createdPostIds.splice(0).reverse()));
  }
});

afterAll(async () => {
  await closePostgres();
});

describe('queryAccountActivity', () => {
  it('counts events dated in the window on any of the account’s posts, never its own', async () => {
    const account = `activity-${randomUUID()}`;
    const window = activityWindow(7, now);
    const today = window.dates[6];
    // An OLD post still receives events today; the window is about events.
    const old = await seedPost({ owner: account, createdAt: daysAgo(200) });

    await seedEvent(old, 'viewer-a', 'impression', now);
    await seedEvent(old, 'viewer-a', 'impression', now); // same viewer, post, day: one view
    await seedEvent(old, 'viewer-b', 'impression', now);
    await seedEvent(old, account, 'impression', now); // the author's own: excluded
    await seedEvent(old, 'viewer-c', 'click', now);
    await seedEvent(old, 'viewer-a', 'impression', daysAgo(10)); // previous period

    await db.insert(likes).values([
      { userId: 'liker-1', postId: old, createdAt: now },
      { userId: 'liker-2', postId: old, provenance: 'origin', createdAt: now }, // mirrored: not made on Mention
      { userId: account, postId: old, createdAt: now }, // self-like: excluded
      { userId: 'liker-3', postId: old, createdAt: daysAgo(10) }, // previous period
    ]);
    await seedPost({ owner: 'reposter', type: 'boost', repostOf: old });
    await seedPost({ owner: 'replier', parentPostId: old });
    await seedPost({ owner: account, parentPostId: old }); // self-reply: excluded
    await seedPost({ owner: 'quoter', type: 'quote', quoteOf: old });

    const activity = await queryAccountActivity(account, 7, now);

    expect(activity.period).toMatchObject({ days: 7, timezone: 'UTC' });
    expect(activity.totals).toEqual({
      impressions: 3,
      views: 2,
      reach: 2,
      uniqueViewers: 2,
      postOpens: 1,
      likes: 1,
      reposts: 1,
      replies: 1,
      quotes: 1,
      interactions: 4,
    });
    expect(activity.previous).toMatchObject({ impressions: 1, reach: 1, likes: 1, reposts: 0 });
    expect(activity.daily).toHaveLength(7);
    expect(activity.daily.find((d) => d.date === today)).toMatchObject({
      impressions: 3,
      views: 2,
      reach: 2,
      likes: 1,
    });
    expect(activity.daily[0]).toMatchObject({ impressions: 0, likes: 0 });
  });

  it('answers null previous telemetry once that window would start before the 90 days kept', async () => {
    const account = `activity-${randomUUID()}`;
    const activity = await queryAccountActivity(account, 60, now);

    expect(activity.totals.impressions).toBe(0);
    expect(activity.previous).toMatchObject({ impressions: null, reach: null, likes: 0 });
  });
});

describe('GET /statistics/user/activity', () => {
  it('clamps the window to 90 days and refuses a request with no session', async () => {
    const captured: { status: number; body: unknown } = { status: 200, body: undefined };
    const res = {
      status(code: number) {
        captured.status = code;
        return res;
      },
      json(body: unknown) {
        captured.body = body;
        return res;
      },
    };
    await getAccountActivity(
      { user: { id: `activity-${randomUUID()}` }, query: { days: '500' } } as never,
      res as never,
    );
    expect(captured.status).toBe(200);
    expect((captured.body as { period: { days: number } }).period.days).toBe(90);

    await getAccountActivity({ query: {} } as never, res as never);
    expect(captured.status).toBe(401);
  });
});
