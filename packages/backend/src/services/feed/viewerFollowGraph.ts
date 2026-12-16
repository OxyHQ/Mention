/**
 * The viewer's outbound follow graph, as Mention sees it: the Oxy following list
 * PLUS accepted federated (ActivityPub) follows, whose remote actors are linked to
 * Oxy users.
 *
 * Mention's notion of "someone I follow" is the union of both, so any surface that
 * branches on it — feed candidate sourcing, and the `exclude-following` scope on a
 * muted word — must read the same union or it will disagree with the feed about who
 * the viewer follows. This module owns that union so the two cannot diverge.
 */

import { acceptedOutboundAuthors } from '../../db/federation/followRepository';
import { getFollowingIds, type OxyClient } from '../../utils/privacyHelpers';
import { logger } from '../../utils/logger';
import { sql } from 'drizzle-orm';
import { getDb } from '../../db/postgres';
import { posts } from '../../db/schema/posts';

/**
 * Which of these accounts posts have been WRITTEN IN — the communities among
 * them, local or remote alike, as the feed needs them.
 *
 * A community is followed like any account, but what it publishes is written by
 * its members, so the Following feed reaches its posts by
 * `posts.community_oxy_user_id` instead of by author. Asking the column itself
 * is exact by construction — only a community is ever stored there (Oxy's kind
 * decides it at write time, `apCommunity.ts` and `communityPosting.ts`), and a
 * community nothing was written in has nothing to add — and it costs one probe
 * of the partial `post_community_chrono_v1` per followed account, with no
 * identity read.
 */
export async function communitiesAmong(accountIds: readonly string[]): Promise<string[]> {
  const ids = [...new Set(accountIds.filter(Boolean))];
  if (ids.length === 0) return [];
  const rows = await getDb().execute<{ id: string }>(
    sql`select candidate.id from unnest(${sql.param(ids)}::text[]) as candidate(id)
        where exists (select 1 from ${posts} where ${posts.communityOxyUserId} = candidate.id)`,
  );
  return [...rows].map((row) => row.id);
}

/**
 * Merge oxyUserIds from accepted federated (ActivityPub) outbound follows into
 * `followingIds`, deduplicating in-place, and return the COMMUNITIES the viewer
 * follows ({@link communitiesAmong}) — hosted here or on Lemmy, PieFed, Mbin.
 *
 * Share the pending URI → author lookup with the mutuals intersection.
 */
export async function mergeFederatedFollowIds(
  localUserId: string,
  followingIds: string[],
  outbound = acceptedOutboundAuthors(localUserId),
): Promise<string[]> {
  const authors = await outbound;
  if (authors.size > 0) {
    const existing = new Set(followingIds);
    for (const id of authors.values()) {
      if (existing.has(id)) continue;
      followingIds.push(id);
      existing.add(id);
    }
  }
  return communitiesAmong(followingIds);
}

/**
 * The viewer's followed-author ids as a lookup set — Oxy follows ∪ accepted
 * federated follows, exactly the union the feed context assembles.
 *
 * For surfaces that do NOT already carry the viewer's graph (search,
 * notifications) and need it only to evaluate an `exclude-following` muted word.
 * Pass the request's Oxy following read if it is also needed for hydration.
 *
 * Fail-soft per branch, like the feed context: a failed Oxy lookup or federated
 * merge degrades to the ids it did resolve rather than rejecting.
 */
export async function loadFollowedAuthorIds(
  userId: string | undefined,
  oxyClient: OxyClient | undefined,
  oxyFollowing?: Promise<readonly string[]>,
): Promise<ReadonlySet<string>> {
  if (!userId) return new Set<string>();

  const following = oxyFollowing ?? (oxyClient ? getFollowingIds(userId, oxyClient) : undefined);
  // Muted words only need author ids. The separate community classification
  // query used by feed sourcing does not contribute to this set.
  const [followingIds, federatedIds] = await Promise.all([
    following?.catch((error: unknown) => {
      logger.warn('[viewerFollowGraph] Failed to load following list', error);
      return [];
    }),
    acceptedOutboundAuthors(userId)
      .then((authors) => authors.values())
      .catch((error: unknown) => {
        logger.warn('[viewerFollowGraph] Failed to load federated following', error);
        return [];
      }),
  ]);
  return new Set([...(followingIds ?? []), ...federatedIds]);
}
