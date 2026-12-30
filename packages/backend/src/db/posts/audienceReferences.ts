import { and, arrayOverlaps, inArray, isNotNull, not, or, isNull, ne, type SQL } from 'drizzle-orm';
import { getDb } from '../postgres';
import { posts } from '../schema/posts';
import { audienceMatchList, type AudienceViewer } from '../../mtn/feed/feedLanguage';

/**
 * Of these post ids (the originals of reposts, the subjects of quotes), the ones
 * targeted at languages `viewer` does not read and not written by them: a
 * repost or quote pointing at one is hidden from them in a feed. The in-memory
 * twin of `audienceReferencesSql`, for the engine's always-on check.
 *
 * Empty, without a query, when the reader's languages are unknown or there is
 * nothing to look up. One primary-key read otherwise, and almost always an empty
 * answer: only targeted posts can come back.
 */
export async function findReferencesOutsideAudience(
  ids: Iterable<string>,
  viewer: AudienceViewer,
): Promise<Set<string>> {
  const languages = viewer.viewerBaseLanguages;
  const lookup = [...new Set(ids)];
  if (!languages?.length || lookup.length === 0) return new Set();
  const conditions: Array<SQL | undefined> = [
    inArray(posts.id, lookup),
    isNotNull(posts.audienceLanguages),
    not(arrayOverlaps(posts.audienceLanguages, audienceMatchList(languages))),
    viewer.currentUserId
      ? (or(isNull(posts.oxyUserId), ne(posts.oxyUserId, viewer.currentUserId)) as SQL)
      : undefined,
  ];
  const rows = await getDb()
    .select({ id: posts.id })
    .from(posts)
    .where(and(...conditions));
  return new Set(rows.map((row) => row.id));
}
