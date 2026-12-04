/**
 * Whether a hashtag or an account is mostly adult lately: its newest posts, read
 * the way the sitemap walk samples them (`seoSitemap.ts`), flagged ones and all.
 */
import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import { getDb } from '../../db/postgres';
import { CHRONO_DESC, loadPostRecords } from '../../db/posts/postRepository';
import { posts } from '../../db/schema/posts';
import {
  RECENT_POST_SAMPLE,
  isAdultAccountShare,
  isAdultHashtagShare,
  isAdultRecord,
} from './indexability';

async function recentPosts(where: SQL): Promise<{ adult: number; sampled: number }> {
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
export async function accountIsMostlyAdult(oxyUserId: string): Promise<boolean> {
  const { adult, sampled } = await recentPosts(eq(posts.oxyUserId, oxyUserId));
  return isAdultAccountShare(adult, sampled);
}
