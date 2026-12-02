import { and, eq, isNotNull, isNull, or } from 'drizzle-orm';
import { getDb } from '../../db/postgres';
import { posts } from '../../db/schema/posts';
import { logger } from '../../utils/logger';
import { repairRecentRepliersAfterPostDelete } from '../posts/PostRecentReplierService';
import {
  allDeletionTargets,
  deletePostSubtree,
  MAX_DELETION_TARGETS,
  PostDeletionTooLargeError,
  type ReplyRemoval,
  recordDeletionSideEffectFailure,
  reportResidue,
} from '../posts/PostDeletionCascade';
import {
  boundedUserLookup,
  createRemoteAccountClassifier,
  type RemoteAccountClassifier,
} from './remoteAccountClassifier';

/** The authors of `postId`'s federated direct replies that are provably remote. */
async function remoteReplyAuthors(
  postId: string,
  classifyRemote: RemoteAccountClassifier,
): Promise<ReadonlySet<string>> {
  const authors = await getDb()
    .selectDistinct({ oxyUserId: posts.oxyUserId })
    .from(posts)
    .where(
      and(
        eq(posts.parentPostId, postId),
        isNotNull(posts.oxyUserId),
        or(isNotNull(posts.federationActorUri), isNotNull(posts.federationActivityId)),
      ),
    )
    // Past this many authors the rest are not asked about, so their replies stay.
    .limit(MAX_DELETION_TARGETS + 1);
  const ids = authors.flatMap((row) => (row.oxyUserId ? [row.oxyUserId] : []));
  return ids.length > 0 ? classifyRemote(ids) : new Set();
}

/**
 * Remove a remote actor's post through the canonical transactional cascade.
 * The actor URI remains part of the DELETE claim for inbox authorization and
 * for administrative cleanup of old federated rows alike. `null` claims a row
 * stored with no actor at all (the dependency import once stored boosted
 * originals without one): an inbound caller first matches it to the signer's own
 * path, an administrative one names it.
 *
 * Replies people HERE wrote are kept: the post's network takes back only what
 * came from it (`ReplyRemoval`). A reply whose author Oxy cannot answer for is
 * kept too. `keepReplies` keeps every one of them, for a caller that judges each
 * post on its own.
 */
export async function deleteFederatedPostSubtree(
  postId: string,
  actorUri: string | null,
  options: { classifyRemote?: RemoteAccountClassifier; keepReplies?: boolean } = {},
): Promise<'deleted' | 'not-found' | 'too-large'> {
  const replyRemoval: ReplyRemoval = options.keepReplies
    ? 'none'
    : {
        remoteAuthorIds: await remoteReplyAuthors(
          postId,
          options.classifyRemote ??
            createRemoteAccountClassifier(boundedUserLookup(), 'federation.deletion'),
        ),
      };
  let deletion: Awaited<ReturnType<typeof deletePostSubtree>>;
  try {
    deletion = await deletePostSubtree(
      postId,
      actorUri === null ? isNull(posts.federationActorUri) : eq(posts.federationActorUri, actorUri),
      'privileged-removal',
      replyRemoval,
    );
  } catch (error) {
    if (error instanceof PostDeletionTooLargeError) {
      logger.warn('[Federation] refused oversized federated post deletion', {
        found: error.found,
      });
      return 'too-large';
    }
    throw error;
  }
  if (!deletion) return 'not-found';

  try {
    await repairRecentRepliersAfterPostDelete({
      postId,
      parentPostId: deletion.post.parentPostId,
    });
  } catch (error) {
    recordDeletionSideEffectFailure('recent_replier_projection', error);
  }
  reportResidue(allDeletionTargets(deletion.targets), postId);
  return 'deleted';
}
