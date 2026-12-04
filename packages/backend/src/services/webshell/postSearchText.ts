/**
 * The words of posts that live in child tables, read for search eligibility
 * (`indexability.ts`) where whole records would be too much: every rendition's
 * body and article title, and the media's alt text.
 */
import { and, inArray, isNotNull } from 'drizzle-orm';
import { getDb } from '../../db/postgres';
import { postContentVariants, postMedia } from '../../db/schema/postContent';
import type { PostWords } from './indexability';

export async function loadPostTexts(postIds: readonly string[]): Promise<Map<string, PostWords>> {
  const texts = new Map<string, PostWords>();
  if (postIds.length === 0) return texts;
  const wordsOf = (postId: string): PostWords => {
    let words = texts.get(postId);
    if (!words) texts.set(postId, (words = { bodies: [], titles: [], alts: [] }));
    return words;
  };
  const [variants, media] = await Promise.all([
    getDb()
      .select({
        postId: postContentVariants.postId,
        body: postContentVariants.body,
        articleTitle: postContentVariants.articleTitle,
      })
      .from(postContentVariants)
      .where(inArray(postContentVariants.postId, [...postIds])),
    getDb()
      .select({ postId: postMedia.postId, alt: postMedia.alt })
      .from(postMedia)
      .where(and(inArray(postMedia.postId, [...postIds]), isNotNull(postMedia.alt))),
  ]);
  for (const row of variants) {
    const words = wordsOf(row.postId);
    words.bodies.push(row.body);
    words.titles.push(row.articleTitle);
  }
  for (const row of media) wordsOf(row.postId).alts.push(row.alt);
  return texts;
}
