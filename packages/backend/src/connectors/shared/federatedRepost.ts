import { PostVisibility } from '@mention/shared-types';
import { isUniqueViolation } from '@oxy.so/db';
import type { FederationImportReason } from '../../db/schema/federationImports';
import { loadPostRecord } from '../../db/posts/postRepository';
import { getPostCreator } from '../../services/serviceRegistry';
import { createKeyedSerializer } from '../../utils/concurrency';
import { logger } from '../../utils/logger';
import { upstreamPostKey } from './upstreamPostKey';

/**
 * One booster's boosts are written one after another in this process.
 *
 * A boost's insert upserts the booster's `author_post_counts` row (the
 * `posts_author_counts_insert` trigger) and holds it until the boost's
 * transaction commits. The outbox backfill imports a page's announces several at
 * a time, and every one is by the outbox's owner, so those inserts waited for
 * each other on that row inside Postgres. The remote fetch of each boosted post
 * still overlaps; only the write takes turns. Never nested, so it cannot wait on
 * itself.
 */
const oneBoostPerBoosterAtATime = createKeyedSerializer();

/**
 * Store a federated boost — an ActivityPub `Announce`, a Bluesky repost — as a
 * native boost Post attributed to the booster, mirroring the native repost shape
 * (`type: 'boost'`, `boostOf: <local original id>`, empty content).
 *
 * The caller has already resolved the booster to a real, listable Oxy user and
 * the original to a LOCAL post id; this refuses an original that is not
 * published and public. Idempotent on `activityId` (the boost's own identity on
 * its network, held by the unique `federation.activityId` index) and on its
 * upstream key (a Bluesky repost reached natively and through Bridgy Fed is one
 * repost): a duplicate is `false`, not an error. The new row counts on the
 * original's `boostsCount` and, because it carries an activity id, on
 * `federatedBoostsCount` — in the insert's own transaction (`db/posts/postCounters`),
 * so `boostsCount - federatedBoostsCount` isolates the native ones.
 *
 * @returns true when a new boost Post was created.
 */
export async function createFederatedRepost(input: {
  activityId: string;
  originalPostId: string;
  boosterOxyUserId: string;
  actorUri?: string;
  url?: string;
  importReason?: FederationImportReason;
  /** When the BOOST happened; the embedded original keeps its own date. */
  createdAt?: Date;
}): Promise<boolean> {
  const originalPost = await loadPostRecord(input.originalPostId);
  if (originalPost?.status !== 'published' || originalPost.visibility !== PostVisibility.PUBLIC) {
    logger.info('[Federation] skipped non-public or unpublished boost');
    return false;
  }

  try {
    await oneBoostPerBoosterAtATime(input.boosterOxyUserId, () =>
      getPostCreator().create({
        oxyUserId: input.boosterOxyUserId,
        boostOf: input.originalPostId,
        // A boost carries no content of its own — mirror native reposts which
        // store an empty content body and rely on `boostOf` for hydration.
        content: { text: '' },
        visibility: PostVisibility.PUBLIC,
        federation: {
          activityId: input.activityId,
          ...(input.importReason ? { importReason: input.importReason } : {}),
          actorUri: input.actorUri,
          url: input.url ?? input.activityId,
          sourcePostKey: upstreamPostKey(input.activityId),
        },
        status: 'published',
        skipNotifications: true,
        skipSocketEmit: true,
        skipFederationDelivery: true,
        ...(input.createdAt ? { createdAt: input.createdAt, updatedAt: input.createdAt } : {}),
      }),
    );
  } catch (err) {
    // A unique violation means a concurrent import already created the
    // boost — treat as already-imported, not a failure.
    if (isUniqueViolation(err)) return false;
    logger.warn('[Federation] failed to create boost', {
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }

  return true;
}
