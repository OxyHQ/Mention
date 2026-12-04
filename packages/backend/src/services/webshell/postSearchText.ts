/**
 * The words of posts that live in child tables, read for search eligibility
 * (`indexability.ts`) where whole records would be too much: every rendition's
 * body and article title, and the media's alt text.
 */
import { and, inArray, isNotNull } from 'drizzle-orm';
import { getDb } from '../../db/postgres';
import { postContentVariants, postMedia } from '../../db/schema/postContent';

export async function loadPostTexts(postIds: readonly string[]): Promise<Map<string, string[]>> {
  const texts = new Map<string, string[]>();
  if (postIds.length === 0) return texts;
  const add = (postId: string, ...values: (string | null)[]): void => {
    const held = texts.get(postId) ?? [];
    for (const value of values) if (value) held.push(value);
    texts.set(postId, held);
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
  for (const row of variants) add(row.postId, row.body, row.articleTitle);
  for (const row of media) add(row.postId, row.alt);
  return texts;
}
