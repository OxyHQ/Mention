/**
 * What a hashtag or an account posted lately: its newest posts, read the way the
 * sitemap walk samples them (`seoSitemap.ts`), flagged ones and all.
 */
import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import { getDb } from '../../db/postgres';
import { CHRONO_DESC, loadPostRecords } from '../../db/posts/postRepository';
import { posts } from '../../db/schema/posts';
import { RECENT_POST_SAMPLE, isAdultHashtagShare, isAdultRecord } from './indexability';

/** How many of the newest posts were read, and how many of those are adult. */
export interface RecentPosts {
  adult: number;
  sampled: number;
}

async function recentPosts(where: SQL): Promise<RecentPosts> {
  const rows = await getDb()
    .select({ id: posts.id })
    .from(posts)
    .where(
      and(
        eq(posts.visibility, 'public'),
        eq(posts.status, 'published'),
        isNull(posts.repostOf),
        where,
      ),
    )
    .orderBy(...CHRONO_DESC)
    .limit(RECENT_POST_SAMPLE);
  const records = await loadPostRecords(rows.map((row) => row.id));
  return { adult: records.filter(isAdultRecord).length, sampled: records.length };
}

/** For a (normalized) hashtag. */
export async function hashtagIsMostlyAdult(tag: string): Promise<boolean> {
  const { adult, sampled } = await recentPosts(sql`${posts.hashtags} @> array[${tag}]::text[]`);
  return isAdultHashtagShare(adult, sampled);
}

/** For an account's own posts. */
export function recentAccountPosts(oxyUserId: string): Promise<RecentPosts> {
  return recentPosts(eq(posts.oxyUserId, oxyUserId));
}
