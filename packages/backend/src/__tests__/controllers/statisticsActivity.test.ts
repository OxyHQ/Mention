/**
 * `GET /statistics/user/activity` against real Postgres rows: every count is an
 * event dated inside the window, on any of the account's posts, never the
 * account's own action. Windows up to 30 days read the raw rows; longer ones
 * read the daily summaries plus the raw days not summarised yet.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { getAccountActivity } from '../../controllers/statisticsActivity.controller';
import { activityWindow, queryAccountActivity } from '../../services/engagement/accountActivity';
import { closePostgres, connectPostgres, type Database } from '../../db/postgres';
import { posts } from '../../db/schema/posts';
import { postAuthorships } from '../../db/schema/postContent';
import { feedInteractions } from '../../db/schema/feeds';
import { likes } from '../../db/schema/engagement';
import {
  accountActivityDaily,
  accountActivityRollupAccounts,
} from '../../db/schema/accountActivityDaily';

const DAY = 24 * 60 * 60 * 1000;
const now = new Date();
const daysAgo = (n: number) => new Date(now.getTime() - n * DAY);

let db: Database;
const createdPostIds: string[] = [];

async function seedPost(options: {
  owner: string;
  createdAt?: Date;
  type?: 'text' | 'boost' | 'quote' | 'film';
  visibility?: 'public' | 'catalog';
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
      visibility: options.visibility ?? 'public',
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
    expect(activity.source).toBe('events');
    expect(activity.coverage).toMatchObject({ daysCovered: 7, complete: true });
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

  it("leaves the catalog's films out: their views are Mention Watch's, not the account's", async () => {
    const account = `activity-${randomUUID()}`;
    const post = await seedPost({ owner: account, createdAt: daysAgo(3) });
    const film = await seedPost({ owner: account, type: 'film', visibility: 'catalog' });
    await seedEvent(post, 'viewer-a', 'impression', now);
    await seedEvent(film, 'viewer-a', 'impression', now);
    await seedEvent(film, 'viewer-b', 'impression', now);
    await seedEvent(film, 'viewer-b', 'click', now);
    await db.insert(likes).values({ userId: 'liker-1', postId: film, createdAt: now });

    const activity = await queryAccountActivity(account, 7, now);

    expect(activity.totals).toMatchObject({
      impressions: 1,
      views: 1,
      reach: 1,
      postOpens: 0,
      likes: 0,
    });
  });

  it('reads a window over 30 days from the daily summaries, today raw, and leaves gaps out', async () => {
    const account = `activity-${randomUUID()}`;
    const window = activityWindow(60, now);
    const [today, yesterday, twoDaysAgo] = [...window.dates].reverse();
    const post = await seedPost({ owner: account, createdAt: daysAgo(200) });
    await seedEvent(post, 'viewer-a', 'impression', now);
    await db
      .insert(accountActivityRollupAccounts)
      .values({ oxyUserId: account, requestedAt: daysAgo(1), rolledThrough: yesterday });
    // Two summarised days; every other day of the window was never measured.
    await db.insert(accountActivityDaily).values([
      { oxyUserId: account, day: yesterday, impressions: 5, views: 4, reach: 3, likes: 2 },
      { oxyUserId: account, day: twoDaysAgo, impressions: 1, views: 1, reach: 1, replies: 1 },
    ]);

    try {
      const activity = await queryAccountActivity(account, 60, now);

      expect(activity.source).toBe('daily-summaries');
      expect(activity.daily.map((day) => day.date)).toEqual([twoDaysAgo, yesterday, today]);
      expect(activity.daily[2]).toMatchObject({ impressions: 1, reach: 1 });
      expect(activity.totals).toMatchObject({
        impressions: 7,
        views: 6,
        likes: 2,
        replies: 1,
        interactions: 3,
        reach: null,
        uniqueViewers: null,
      });
      expect(activity.coverage).toEqual({ since: twoDaysAgo, daysCovered: 3, complete: false });
      // The previous 60 days were not summarised, so nothing is compared.
      expect(activity.previous).toMatchObject({ impressions: null, likes: null, reach: null });
      // Reading a long window refreshes the account's tracking.
      const [state] = await db
        .select()
        .from(accountActivityRollupAccounts)
        .where(eq(accountActivityRollupAccounts.oxyUserId, account));
      expect(state.requestedAt.getTime()).toBe(now.getTime());
    } finally {
      await db.delete(accountActivityDaily).where(eq(accountActivityDaily.oxyUserId, account));
      await db
        .delete(accountActivityRollupAccounts)
        .where(eq(accountActivityRollupAccounts.oxyUserId, account));
    }
  });
});

describe('GET /statistics/user/activity', () => {
  it('clamps the window to 400 days and refuses a request with no session', async () => {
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
    const account = `activity-${randomUUID()}`;
    await getAccountActivity(
      { user: { id: account }, query: { days: '500' } } as never,
      res as never,
    );
    await db
      .delete(accountActivityRollupAccounts)
      .where(eq(accountActivityRollupAccounts.oxyUserId, account));
    expect(captured.status).toBe(200);
    expect((captured.body as { period: { days: number } }).period.days).toBe(400);

    await getAccountActivity({ query: {} } as never, res as never);
    expect(captured.status).toBe(401);
  });
});
