/**
 * The words of posts that live in child tables, read for search eligibility
 * (`indexability.ts`) where whole records would be too much: every rendition's
 * body and article title, and the media's alt text. For many posts at once
 * ({@link loadPostTexts}), or beside the rows of a few ({@link postWordColumns}).
 */
import { inArray, sql, type SQL } from 'drizzle-orm';
import { qualified } from '@oxy.so/db';
import { getDb } from '../../db/postgres';
import { readOriginRows } from '../../db/posts/originEngagementRepository';
import { postContentVariants, postMedia } from '../../db/schema/postContent';
import { posts } from '../../db/schema/posts';
import type { PostWords } from './indexability';

/**
 * {@link PostWords} as columns of a query over `posts`, so a short read is one
 * statement. Every column is `qualified()`: in a single-table query drizzle
 * prints a field's columns bare, and they would bind to the subquery's table.
 */
export function postWordColumns(): Record<keyof PostWords, SQL<string[]>> {
  const ofVariants = (
    column: typeof postContentVariants.body | typeof postContentVariants.articleTitle,
  ) =>
    sql<string[]>`array(select ${qualified(column)} from ${postContentVariants}
      where ${qualified(postContentVariants.postId)} = ${qualified(posts.id)})`;
  return {
    bodies: ofVariants(postContentVariants.body),
    titles: ofVariants(postContentVariants.articleTitle),
    alts: sql<string[]>`array(select ${qualified(postMedia.alt)} from ${postMedia}
      where ${qualified(postMedia.postId)} = ${qualified(posts.id)})`,
  };
}

export async function loadPostTexts(
  postIds: readonly string[],
  executor: Pick<ReturnType<typeof getDb>, 'select'> = getDb(),
): Promise<Map<string, PostWords>> {
  const texts = new Map<string, PostWords>();
  if (postIds.length === 0) return texts;
  const wordsOf = (postId: string): PostWords => {
    let words = texts.get(postId);
    if (!words) texts.set(postId, (words = { bodies: [], titles: [], alts: [] }));
    return words;
  };
  const [variants, media] = await Promise.all([
    executor
      .select({
        postId: postContentVariants.postId,
        body: postContentVariants.body,
        articleTitle: postContentVariants.articleTitle,
      })
      .from(postContentVariants)
      .where(inArray(postContentVariants.postId, [...postIds])),
    executor
      .select({ postId: postMedia.postId, alt: postMedia.alt })
      .from(postMedia)
      // Every attachment, alt text or not: a post with media is never thin.
      .where(inArray(postMedia.postId, [...postIds])),
  ]);
  for (const row of variants) {
    const words = wordsOf(row.postId);
    words.bodies.push(row.body);
    words.titles.push(row.articleTitle);
  }
  for (const row of media) wordsOf(row.postId).alts.push(row.alt);
  return texts;
}

/** The total of replies each post's origin reported; a post it never reported on is absent. */
export async function loadOriginReplies(postIds: readonly string[]): Promise<Map<string, number>> {
  const replies = new Map<string, number>();
  for (const [postId, row] of await readOriginRows(postIds)) {
    if (typeof row.replies === 'number') replies.set(postId, row.replies);
  }
  return replies;
}
