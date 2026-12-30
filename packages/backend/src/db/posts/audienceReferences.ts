import { and, arrayOverlaps, eq, inArray, isNotNull, not, sql, type SQL } from 'drizzle-orm';
import { getDb } from '../postgres';
import { posts } from '../schema/posts';
import { postAuthorships } from '../schema/postContent';
import { audienceMatchList, type AudienceViewer } from '../../mtn/feed/feedLanguage';
import { viewersPostSql } from '../../mtn/feed/feedSafety';

/**
 * Of these post ids (the originals of reposts, the subjects of quotes), the ones
 * targeted at languages `viewer` does not read and not theirs (author, channel
 * writer or accepted collaborator): a repost or quote pointing at one is hidden
 * from them in a feed. The in-memory twin of `audienceReferencesSql`, for the
 * engine's always-on check.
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
    // `coalesce`: `written_by_oxy_user_id = $viewer` is NULL on a post nobody
    // wrote for a channel, and `NOT NULL` would drop the row.
    viewer.currentUserId
      ? sql`not coalesce(${viewersPostSql(viewer.currentUserId)}, false)`
      : undefined,
  ];
  const rows = await getDb()
    .select({ id: posts.id })
    .from(posts)
    .where(and(...conditions));
  return new Set(rows.map((row) => row.id));
}

/**
 * Of these post ids, the ones `viewerId` is an ACCEPTED collaborator on (a pending
 * invitee is not one). For candidates assembled without their authorship rows
 * (shell records), so the engine's audience check can still let a collaborator
 * see a targeted post they co-wrote. Empty without a query when there is nothing
 * to ask.
 */
export async function findAcceptedCollaborations(
  ids: Iterable<string>,
  viewerId: string | undefined,
): Promise<Set<string>> {
  const lookup = [...new Set(ids)];
  if (!viewerId || lookup.length === 0) return new Set();
  const rows = await getDb()
    .select({ id: postAuthorships.postId })
    .from(postAuthorships)
    .where(
      and(
        inArray(postAuthorships.postId, lookup),
        eq(postAuthorships.oxyUserId, viewerId),
        eq(postAuthorships.status, 'accepted'),
      ),
    );
  return new Set(rows.map((row) => row.id));
}
