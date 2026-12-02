/**
 * `profile_daily_metrics` / `post_daily_link_metrics` reads and writes
 * (OxyHQ/Mention#2371).
 *
 * PRIVACY INVARIANT: these tables have no viewer column, and nothing here takes
 * or returns a viewer. Every write is an atomic upsert-increment of a day's
 * counter (never read-then-write, which loses concurrent increments), and every
 * read is a sum of counters.
 */

import { and, desc, eq, gte, lte, sql } from 'drizzle-orm';
import { getDb } from '../postgres';
import { posts } from '../schema/posts';
import { postDailyLinkMetrics, profileDailyMetrics } from '../schema/traffic';

/** The UTC calendar day `now` falls on, as the `date` the tables store. */
export function utcDay(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Count one visit to `oxyUserId`'s profile on `now`'s UTC day. */
export async function incrementProfileVisits(oxyUserId: string, now = new Date()): Promise<void> {
  await getDb()
    .insert(profileDailyMetrics)
    .values({ oxyUserId, day: utcDay(now), visits: 1 })
    .onConflictDoUpdate({
      target: [profileDailyMetrics.oxyUserId, profileDailyMetrics.day],
      set: { visits: sql`${profileDailyMetrics.visits} + 1` },
    });
}

/** Count one link click on, or one author-profile visit from, `postId` on `now`'s UTC day. */
export async function incrementPostLinkMetric(
  postId: string,
  metric: 'linkClicks' | 'profileVisits',
  now = new Date(),
): Promise<void> {
  const day = utcDay(now);
  const db = getDb();
  const target = [postDailyLinkMetrics.postId, postDailyLinkMetrics.day];
  if (metric === 'linkClicks') {
    await db
      .insert(postDailyLinkMetrics)
      .values({ postId, day, linkClicks: 1 })
      .onConflictDoUpdate({
        target,
        set: { linkClicks: sql`${postDailyLinkMetrics.linkClicks} + 1` },
      });
    return;
  }
  await db
    .insert(postDailyLinkMetrics)
    .values({ postId, day, profileVisits: 1 })
    .onConflictDoUpdate({
      target,
      set: { profileVisits: sql`${postDailyLinkMetrics.profileVisits} + 1` },
    });
}

export interface TrafficWindow {
  startDay: string;
  endDay: string;
}

/** Profile visits per UTC day in the window; days with none are absent. */
export async function profileVisitsByDay(
  oxyUserId: string,
  window: TrafficWindow,
): Promise<Map<string, number>> {
  const rows = await getDb()
    .select({ day: profileDailyMetrics.day, visits: profileDailyMetrics.visits })
    .from(profileDailyMetrics)
    .where(
      and(
        eq(profileDailyMetrics.oxyUserId, oxyUserId),
        gte(profileDailyMetrics.day, window.startDay),
        lte(profileDailyMetrics.day, window.endDay),
      ),
    );
  return new Map(rows.map((row) => [row.day, row.visits]));
}

const linkClicksSum = sql<string>`coalesce(sum(${postDailyLinkMetrics.linkClicks}), 0)`;
const profileVisitsSum = sql<string>`coalesce(sum(${postDailyLinkMetrics.profileVisits}), 0)`;

/** Only the owner's posts: authorship is read from the post row, never from the counters. */
function ownedPostsInWindow(oxyUserId: string, window: TrafficWindow) {
  return and(
    eq(posts.oxyUserId, oxyUserId),
    gte(postDailyLinkMetrics.day, window.startDay),
    lte(postDailyLinkMetrics.day, window.endDay),
  );
}

/** Link clicks and post-started profile visits across the owner's posts in the window. */
export async function postLinkTotals(
  oxyUserId: string,
  window: TrafficWindow,
): Promise<{ linkClicks: number; profileVisits: number }> {
  const [row] = await getDb()
    .select({ linkClicks: linkClicksSum, profileVisits: profileVisitsSum })
    .from(postDailyLinkMetrics)
    .innerJoin(posts, eq(posts.id, postDailyLinkMetrics.postId))
    .where(ownedPostsInWindow(oxyUserId, window));
  return {
    linkClicks: Number(row?.linkClicks ?? 0),
    profileVisits: Number(row?.profileVisits ?? 0),
  };
}

/** The owner's posts with the most link clicks, then post-started visits, in the window. */
export async function topPostsByLinkTraffic(
  oxyUserId: string,
  window: TrafficWindow,
  limit: number,
): Promise<Array<{ postId: string; linkClicks: number; profileVisits: number }>> {
  const rows = await getDb()
    .select({
      postId: postDailyLinkMetrics.postId,
      linkClicks: linkClicksSum,
      profileVisits: profileVisitsSum,
    })
    .from(postDailyLinkMetrics)
    .innerJoin(posts, eq(posts.id, postDailyLinkMetrics.postId))
    .where(ownedPostsInWindow(oxyUserId, window))
    .groupBy(postDailyLinkMetrics.postId)
    .orderBy(desc(linkClicksSum), desc(profileVisitsSum), postDailyLinkMetrics.postId)
    .limit(limit);
  return rows.map((row) => ({
    postId: row.postId,
    linkClicks: Number(row.linkClicks),
    profileVisits: Number(row.profileVisits),
  }));
}
