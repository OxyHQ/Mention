/**
 * `app.bsky.feed.post` from Jetstream: new posts of the accounts Mention
 * follows, and deletes of any Bluesky post Mention stores.
 *
 *  - **Creates** are imported only for followed accounts, by AT-URI, through
 *    `importPostsByUri` — AppView hydration plus the one post mapper, the same
 *    import an author-feed read uses. An account nobody follows is still read
 *    when someone opens it (profile-view sync); a create costs an AppView call
 *    and media mirroring, so it is not spent on every account that ever posted.
 *    With the poll backoff enforced, a create that could not be stored puts its
 *    account back in the next periodic read ({@link requestAtprotoCatchUp}).
 *  - **Deletes** apply to every stored post, whoever wrote it: a reply-context
 *    post, a quoted one, a viewed profile's. A delete costs one indexed lookup,
 *    and it is the only way Mention learns that a Bluesky post is gone.
 *  - **Updates** are ignored: Bluesky has no post editing, and an author-feed
 *    import is keyed on the AT-URI, so a re-written record would not re-import.
 */

import { inArray } from 'drizzle-orm';
import { config } from '../../../config';
import { requestAtprotoCatchUp } from '../../../db/federation/actorRepository';
import { getDb } from '../../../db/postgres';
import { posts } from '../../../db/schema/posts';
import {
  findTransportCopies,
  releaseTransportCopy,
} from '../../../db/posts/postTransportCopyRepository';
import { deleteFederatedPostSubtree } from '../../../services/federation/FederatedPostDeletionService';
import { isAccountHere } from '../../../services/federation/remoteAccountClassifier';
import { mapWithConcurrency } from '../../../utils/concurrency';
import { logger } from '../../../utils/logger';
import { POST_COLLECTION } from '../constants';
import { importPostsByUri } from '../post.mapper';
import type { JetstreamCollectionHandler } from './JetstreamConsumer';
import type { JetstreamCommit } from './protocol';
import { createFollowedBlueskyAccounts, type FollowedBlueskyAccounts } from './followedAccounts';
import type { RecentDeletions } from './recentDeletions';

/** Ownership questions one batch of deletes has in flight at once. */
const OWNERSHIP_READS_AT_ONCE = 8;

/**
 * Delete the stored posts these record deletes name, through the same cascade
 * an ActivityPub `Delete` runs (`deleteFederatedPostSubtree`). A post is only
 * deleted when it was stored under the deleting repository's DID, which the
 * AT-URI's authority already guarantees — the check keeps it explicit — and, as
 * for a `Delete`, never when a person here owns it now (`isAccountHere`). Where
 * Oxy cannot say who owns one, this throws and the consumer tries the deletes
 * again, one at a time, a few times.
 *
 * Collection-agnostic: a repost (stored as a boost under its own AT-URI) is
 * deleted the same way, so a repost handler can call it as it is.
 *
 * @returns how many posts were deleted.
 */
export async function deleteStoredAtprotoRecords(
  commits: readonly JetstreamCommit[],
): Promise<number> {
  const didByUri = new Map(commits.map((commit) => [commit.uri, commit.did]));
  if (didByUri.size === 0) return 0;
  const stored = await getDb()
    .select({
      id: posts.id,
      uri: posts.federationActivityId,
      actorUri: posts.federationActorUri,
      oxyUserId: posts.oxyUserId,
    })
    .from(posts)
    .where(inArray(posts.federationActivityId, [...didByUri.keys()]));

  const named = stored.flatMap((post) => {
    const did = post.uri ? didByUri.get(post.uri) : undefined;
    return did && post.uri && post.actorUri === did ? [{ ...post, uri: post.uri, did }] : [];
  });
  // Asked once an owner, and several at a time: the stream waits for this batch,
  // so a slow Oxy must not cost it one timeout after another.
  const ownerIds = [...new Set(named.flatMap((post) => (post.oxyUserId ? [post.oxyUserId] : [])))];
  const answers = await mapWithConcurrency(ownerIds, OWNERSHIP_READS_AT_ONCE, (oxyUserId) =>
    isAccountHere(oxyUserId, { stampedBySigner: true }),
  );
  const owners = new Map(ownerIds.map((oxyUserId, index) => [oxyUserId, answers[index]]));
  /** Throws where Oxy could not say, so the consumer tries again. */
  const ownedHere = (oxyUserId: string): boolean => {
    const answer = owners.get(oxyUserId);
    if (answer?.status === 'rejected') throw answer.reason;
    return answer?.value === true;
  };

  let deleted = 0;
  for (const post of named) {
    const { did } = post;
    // A post another transport (Bridgy Fed) still asserts keeps; only this copy goes.
    if (await releaseTransportCopy(post.id, post.uri)) continue;
    if (post.oxyUserId && ownedHere(post.oxyUserId)) {
      logger.info('[jetstream] kept a post a person here owns despite a record delete');
      continue;
    }
    if ((await deleteFederatedPostSubtree(post.id, did)) === 'deleted') deleted += 1;
  }
  // The native copy merged into a post Bridgy Fed stored first.
  for (const copy of await findTransportCopies([...didByUri.keys()])) {
    if (copy.actorUri !== didByUri.get(copy.objectUri)) continue;
    await releaseTransportCopy(copy.postId, copy.objectUri);
  }
  return deleted;
}

export interface PostHandlerOptions {
  /** The followed accounts (the follow table by default). */
  followed?: FollowedBlueskyAccounts;
  /** Where this handler notes the deletes, for imports other handlers start. */
  deletions?: RecentDeletions;
}

/** The `app.bsky.feed.post` handler. */
export function createPostJetstreamHandler(
  options: PostHandlerOptions = {},
): JetstreamCollectionHandler {
  const followed = options.followed ?? createFollowedBlueskyAccounts();

  return {
    collection: POST_COLLECTION,
    async handle(commits) {
      const deletes = commits.filter((commit) => commit.operation === 'delete');
      const creates = commits.filter((commit) => commit.operation === 'create');
      options.deletions?.note(deletes.map((commit) => commit.uri));

      if (creates.length > 0) {
        const tracked = await followed();
        const wanted = creates.filter((commit) => tracked.has(commit.did));
        if (wanted.length > 0) {
          const { created, missed } = await importPostsByUri(wanted.map((commit) => commit.uri));
          logger.debug('[jetstream] imported posts', { seen: wanted.length, created });
          if (missed.length > 0 && config.federation.followedPollBackoff === 'enforce') {
            const unstored = new Set(missed);
            await requestAtprotoCatchUp(
              wanted.filter((commit) => unstored.has(commit.uri)).map((commit) => commit.did),
            );
          }
        }
      }
      // After the creates: a post made and deleted inside one batch ends deleted.
      if (deletes.length > 0) {
        const deleted = await deleteStoredAtprotoRecords(deletes);
        if (deleted > 0) logger.info('[jetstream] deleted posts', { count: deleted });
      }
    },
    // A followed account's post the stream gave up on is read by the periodic
    // sync instead, as one that could not be stored is.
    async skipped(commits) {
      if (config.federation.followedPollBackoff !== 'enforce') return;
      const creates = commits.filter((commit) => commit.operation === 'create');
      if (creates.length === 0) return;
      const tracked = await followed();
      await requestAtprotoCatchUp(
        creates.filter((commit) => tracked.has(commit.did)).map((commit) => commit.did),
      );
    },
  };
}
