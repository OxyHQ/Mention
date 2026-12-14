import { eventAttendance } from '../../db/schema/events';
/**
 * Everything that has to happen when a `Post` row is deleted, for the LIVE
 * delete path — the route every user hits, not an administrative sweep.
 *
 * ## SEVEN references need this module, and the boundary is the database's
 *
 * {@link PostReferenceProbeName} enumerates the ways a row can name a post.
 * **Most of them are `ON DELETE CASCADE` on `posts.id`** — `polls`, `articles`,
 * `likes`, `bookmarks`, `post_recent_repliers`, `engagement_outbox`,
 * `post_evaluations`, `post_corrections`, `post_origin_engagement`,
 * `post_quality` and `quality_signals` (plus more
 * child tables nothing probes) — so Postgres removes them inside the same
 * `DELETE` statement that removes the post. Writing a leg for those would
 * re-implement work the database has already done, and it would be **permanently
 * untestable**: the residue check runs after the delete, when the rows are gone
 * either way, so it cannot tell "my leg ran" from "the FK ran". A leg nothing
 * can ever prove ran is indistinguishable from a leg that never worked.
 *
 * The seven that need explicit handling are exactly the shapes a foreign key
 * cannot express: polymorphic (`notifications.entity_id`,
 * `reports.reported_id`, `content_labels.target_id`), URI-keyed rather than
 * id-keyed (`feed_interactions.post_uri`), a JSON blob
 * (`federation_delivery_queue.activity_json`), and the two gate tables whose
 * `post_id` is plain `text()` because a gate is upserted on `post_uri` without
 * proving the post exists. **Do not "complete" this module by adding the
 * database's back.**
 *
 * Those are not claimed to the residue check either. Claiming them would make it
 * re-run their probes on a user-facing route to verify something the schema
 * guarantees structurally — and an FK that went missing is caught by the
 * schema/migration parity gate, which is where a schema regression belongs.
 * They are exported as {@link POST_REFERENCES_REMOVED_BY_DATABASE} so an
 * administrative caller can acknowledge them under a name that says who did it.
 *
 * ## `posts.repost_of` is a SELF-cascade, which is why the CAPTURE comes first
 *
 * Deleting a post deletes every boost of it, transitively, because a boost of a
 * boost cascades from the boost. That is main's whole `collectBoostClosure` /
 * `MAX_BOOST_CLOSURE` / "boost rows last" machinery performed by one statement,
 * so none of it is ported. But it means **the boost rows and their `repost_of`
 * links are gone before any leg here could run**, and those boosts carry
 * polymorphic references of their own with nothing left to find them by. The
 * caller therefore captures the closure BEFORE the delete; see
 * {@link collectDeletionTargets}.
 *
 * ## Two tiers: throw for the seven, COUNT for best-effort
 *
 * The seven legs run inside the caller's transaction, alongside the `DELETE`
 * itself, and they THROW. A leg that fails means a row survives that names a
 * post nobody can load — so the whole transaction rolls back, the post is NOT
 * deleted, and the 500 the caller answers with is honest and retryable. The
 * shape this replaces (swallow everything, log the residue) reported a
 * COMPLETED deletion whose leftovers no retry could ever reach.
 *
 * Best-effort work — the replier projection, the federation tombstone — runs
 * OUTSIDE the transaction, still swallowed, but every failure increments
 * {@link POST_DELETION_SIDE_EFFECT_FAILED_METRIC}.
 * **Fail-soft is fine, silent is not.**
 */

import { and, eq, inArray, isNotNull, isNull, ne, or, type SQL } from 'drizzle-orm';
import { enqueueFederatedMediaDeletionsForPosts } from '../../db/federation/mediaDeletionRepository';

import { getDb, type DatabaseOrTransaction } from '../../db/postgres';
import { posts } from '../../db/schema/posts';
import { deletePostRecord, lockPostContent } from '../../db/posts/postRepository';
import {
  deletePostRows,
  inPostRemovalTransaction,
  lockCountedTargets,
} from '../../db/posts/postCounters';
import type { PostRecord } from '../../db/posts/postRecord';
import { notifications, notificationsAboutPosts } from '../../db/schema/discovery';
import { contentLabels } from '../../db/schema/moderation';
import { postgates, threadgates } from '../../db/schema/gates';
import { feedInteractions } from '../../db/schema/feeds';
import { deletePendingDeliveriesReferencingObjects } from '../../db/federation/deliveryQueueRepository';
import { findClusterIdsForPosts } from '../../db/posts/postEquivalenceRepository';
import { reevaluateClusters } from './PostEquivalenceService';
import { invalidate as invalidatePostDetailCache } from './postDetailCache';
import { logger } from '../../utils/logger';
import { metrics } from '../../utils/metrics';
import {
  collectPostCascadeResidue,
  type PostDeletionTarget,
  type PostReferenceProbeName,
} from '../../scripts/lib/adminDeletionPreflight';
import { typeIsRepost } from '../../utils/repostType';
import { queueIndexNow } from '../webshell/indexNow';
import { purgePostPages } from '../webshell/postPageEdgePurge';
import { removedPostUrls } from '../webshell/seoSitemap';
import { findDependentPostIds } from '../webshell/postPageDependents';

/**
 * Best-effort work after a COMMITTED deletion that did not complete.
 *
 * A counter rather than a log line alone, for the reason
 * `ACTOR_UPSERT_FAILED_METRIC` exists: a `warn` says one deletion had a rough
 * edge, and the thing anybody actually needs to know is whether this is
 * happening to EVERY deletion. The `step` label turns "something after the
 * delete is failing" into a name.
 */
export const POST_DELETION_SIDE_EFFECT_FAILED_METRIC = 'post_deletion_side_effect_failed_total';

/** What the live delete path does about one known kind of post reference. */
type ReferenceDisposition =
  /** An explicit leg in this module, inside the caller's transaction. */
  | 'cascade'
  /**
   * Removed by `ON DELETE CASCADE` on `posts.id`, in the same statement as the
   * post. No leg, and deliberately NOT claimed — see the module comment.
   */
  | 'database'
  /**
   * A durable queue whose PENDING rows are cancelled and whose completed rows
   * are kept. Not claimed to the residue check: the claim would be false, and a
   * false claim reported as satisfied is the exact failure this module exists to
   * remove.
   */
  | 'cancel-pending'
  /** Deliberately kept. Every entry carries its reason in the table below. */
  | 'retain';

/**
 * A `Record` over the probe list ON PURPOSE: adding a reference type upstream
 * breaks THIS file's build until somebody decides what the delete route should
 * do about it. That is the property a plain array of claimed names does not
 * have, and it is what makes the cascade fail closed on a reference nobody has
 * thought about yet rather than silently leaving it behind.
 */
const POST_REFERENCE_DISPOSITION: Record<PostReferenceProbeName, ReferenceDisposition> = {
  'post_evaluations.post_id': 'database',
  // Polymorphic by a type column, so no foreign key can carry them.
  // Ordinary deletion retains minimal event_cancelled notices until normal inbox expiry.
  // Privileged erasure/admin paths still remove every notification.
  'notifications.entity_id': 'cascade',
  'content_labels.target_id(post)': 'cascade',
  // `post_id` is plain `text()` — a gate is upserted on `post_uri` without
  // proving the post exists, so the column cannot be constrained.
  'postgates.post_id/post_uri': 'cascade',
  'threadgates.post_id/post_uri': 'cascade',
  // Keyed by the post's AP URI, which is not `posts.id`.
  'feed_interactions.post_uri': 'cascade',

  /**
   * `ON DELETE CASCADE` on `posts.id`. Read off `pg_constraint` on a fully
   * migrated database, not inferred from the schema source.
   */
  'polls.post_id': 'database',
  'articles.post_id': 'database',
  'likes.post_id': 'database',
  'bookmarks.post_id': 'database',
  // The origin's totals for a post that is gone describe nothing.
  'post_origin_engagement.post_id': 'database',
  // So do the verdict on it and what was said about it.
  'post_quality.post_id': 'database',
  'quality_signals.post_id': 'database',
  // Anonymous daily link-click and profile-visit counts on the post.
  'post_daily_link_metrics.post_id': 'database',
  'post_recent_repliers.post_id': 'database',
  'engagement_outbox.payload_post_id': 'database',
  /**
   * The correction trail goes WITH the post, which is the opposite of the
   * evidence-row rule that keeps `repair_fetch_failures` and `reports` around.
   * Those record something that happened TO us; this holds the author's own
   * superseded bodies, so retaining it after they delete the post would keep
   * serving text they withdrew — through a route whose whole premise is that the
   * post it belongs to is readable.
   */
  'post_corrections.post_id': 'database',

  /**
   * The one queue that is cancelled rather than erased.
   *
   * Only a PENDING row can still act — deliver an activity about a post that is
   * gone. A `delivered` or `failed` row is a log entry, and a user erasing their
   * own post does not get to erase the record that it was once sent. Cancelling
   * is also right on its own terms: the `Delete(Tombstone)` this route sends is
   * what remote instances should receive, not a queued `Create(Note)` for a
   * post that no longer exists.
   */
  'federation_delivery_queue.activity_json': 'cancel-pending',

  /**
   * RETAINED, and the one entry where deleting would BREAK something rather
   * than merely lose an audit trail.
   *
   * An inbound CrowdSource decision is matched to local rows by
   * `Report.crowdSourceCaseId` — `ModerationDecisionWorker` throws a RETRYABLE
   * `ModerationDecisionDeferredError` when a case resolves to no report, so a
   * decision arriving after the reported post was deleted would back off and
   * retry until it expired. The delivery side already has a designed answer for
   * a subject that vanished (`ModerationDeliveryWorker` closes the report as
   * undeliverable rather than retrying), so the row is not stranded by being
   * kept — only by being removed.
   *
   * `purgeBlockedDomainContent` deletes these, which is a different call for a
   * different reason: it removes a blocked instance's content wholesale. A user
   * deleting their own post does not get to erase reports filed about it.
   */
  'reports.reported_id(post)': 'retain',
};

function referencesWithDisposition(
  disposition: ReferenceDisposition,
): readonly PostReferenceProbeName[] {
  return (Object.keys(POST_REFERENCE_DISPOSITION) as PostReferenceProbeName[]).filter(
    (name) => POST_REFERENCE_DISPOSITION[name] === disposition,
  );
}

/** The claim this cascade makes, in the shape the residue check verifies. */
export const CASCADED_POST_REFERENCES = referencesWithDisposition('cascade');

/**
 * The references `ON DELETE CASCADE` removes with the post row.
 *
 * Named separately from everything else so an administrative caller can
 * acknowledge them to `assertPostsSafeToDelete` while stating WHO removes them.
 * Folding them into the cascade's own claim would say this module deleted rows
 * it never touched; folding them into the kept list would say they survive.
 */
export const POST_REFERENCES_REMOVED_BY_DATABASE = referencesWithDisposition('database');

/**
 * The references this module deliberately does NOT remove — `retain` plus the
 * completed half of `cancel-pending`.
 *
 * Derived from the same `Record` rather than written out a second time, so a
 * disposition that changes moves both lists at once. Kept SEPARATE from the
 * cascade's claim because {@link collectPostCascadeResidue} re-runs exactly the
 * claimed probes to check them, and would report a deliberately retained
 * reference as a failure — the one confusion this module exists to remove.
 */
export const POST_REFERENCES_KEPT_BY_POLICY: readonly PostReferenceProbeName[] = [
  ...referencesWithDisposition('cancel-pending'),
  ...referencesWithDisposition('retain'),
];

/**
 * The fields the cascade reads off a post — every key it can be named BY.
 *
 * `repost_of`, a poll id and an article id are deliberately absent: each is
 * `ON DELETE CASCADE` on `posts.id`, so the row goes with the post, and a field carried for a leg that does
 * not exist is a field somebody will later write a leg for.
 */
export interface CascadedPostRow {
  id: string;
  oxyUserId?: string | null;
  parentPostId?: string | null;
  federationActivityId?: string | null;
  federationUrl?: string | null;
}

/** The columns {@link collectDeletionTargets} reads, as one reusable projection. */
const CASCADE_ROW_COLUMNS = {
  id: posts.id,
  oxyUserId: posts.oxyUserId,
  parentPostId: posts.parentPostId,
  federationActivityId: posts.federationActivityId,
  federationUrl: posts.federationUrl,
} as const;

/**
 * A hard cap on how many rows one delete may drag in.
 *
 * The closure is unbounded in principle — a widely boosted post has as many
 * boosts as it has boosters — and a live HTTP request is the wrong place to
 * discover that. It means something narrow, and the difference matters:
 * Postgres deletes every boost whatever this says, because
 * the FK cascades. What the cap bounds is how many rows this module can CLEAN
 * UP AFTER. Past it the deletion is refused outright rather than committed
 * half-cleaned, and the operator is told.
 */
export const MAX_DELETION_TARGETS = 500;

/** The AP identifiers a post can additionally be named by. */
function postUris(post: CascadedPostRow): string[] {
  return [post.federationActivityId, post.federationUrl].filter(
    (value): value is string => typeof value === 'string' && value.length > 0,
  );
}

/** Raised when one deletion would drag in more rows than {@link MAX_DELETION_TARGETS}. */
export class PostDeletionTooLargeError extends Error {
  constructor(readonly found: number) {
    super(`Post deletion touches more than ${MAX_DELETION_TARGETS} rows`);
    this.name = 'PostDeletionTooLargeError';
  }
}

export interface PostDeletionTargets {
  /** The post itself, as it stands before the delete. */
  post: CascadedPostRow;
  /** The direct replies deleted with it ({@link ReplyRemoval}), and NOT by any foreign key. */
  replies: CascadedPostRow[];
  /** Every boost of the post or of one of those replies, transitively. */
  boosts: CascadedPostRow[];
}

/** Every row one deletion removes, in one list. */
export function allDeletionTargets(targets: PostDeletionTargets): CascadedPostRow[] {
  return [targets.post, ...targets.replies, ...targets.boosts];
}

/**
 * Which direct replies leave with a post.
 *
 * - `all`: the post's own author or an operator removes it here. A DRAFT reply
 *   stays: nobody sees it, and only its author asks for it to be deleted.
 * - `remoteAuthorIds`: the removal came from the post's own network, which can
 *   take back what arrived from there and nothing a person here wrote. A reply
 *   goes only when it carries federation provenance AND its author is one of
 *   these (or it has no author); every other reply stays, as `is_reply` with no
 *   parent.
 * - `none`: every reply stays — a bulk purge that judges each post on its own.
 */
export type ReplyRemoval = 'all' | 'none' | { remoteAuthorIds: ReadonlySet<string> };

/** The direct replies of `postId` that `removal` takes. */
function removedRepliesSql(
  postId: string,
  removal: Exclude<ReplyRemoval, 'none'>,
): SQL | undefined {
  const direct = eq(posts.parentPostId, postId);
  if (removal === 'all') return and(direct, ne(posts.status, 'draft'));
  return and(
    direct,
    or(isNotNull(posts.federationActorUri), isNotNull(posts.federationActivityId)),
    or(isNull(posts.oxyUserId), inArray(posts.oxyUserId, [...removal.remoteAuthorIds])),
  );
}

/**
 * Read everything one deletion will remove, WHILE THE LINKS ARE STILL LIVE.
 *
 * This must run before the `DELETE`, inside the same transaction, and both
 * halves of that are load-bearing:
 *
 * - `posts.parent_post_id` is `ON DELETE SET NULL`, so the moment the post is
 *   deleted the replies that were to go with it stop being findable and stay, with
 *   no parent. (Before `is_reply` was stored, they also read as root posts.)
 * - `posts.repost_of` is `ON DELETE CASCADE`, so the boosts are deleted with the
 *   post and their polymorphic references become unreachable.
 *
 * Same transaction, because a capture on one snapshot and a delete on another
 * lets a reply created in between survive its parent.
 */
export async function collectDeletionTargets(
  postId: string,
  tx: DatabaseOrTransaction,
  replyRemoval: ReplyRemoval = 'all',
): Promise<PostDeletionTargets | null> {
  const [post] = await tx.select(CASCADE_ROW_COLUMNS).from(posts).where(eq(posts.id, postId));
  if (!post) return null;

  const replies =
    replyRemoval === 'none'
      ? []
      : await tx
          .select(CASCADE_ROW_COLUMNS)
          .from(posts)
          .where(removedRepliesSql(postId, replyRemoval))
          .limit(MAX_DELETION_TARGETS + 1);

  // Transitive, because `repost_of` can name a boost. One level would leave a
  // boost of a boost pointing at a row the FK removed — the same blank card the
  // expansion exists to prevent.
  const seeds = [post.id, ...replies.map((reply) => reply.id)];
  const seen = new Set(seeds);
  const reposts: CascadedPostRow[] = [];
  let frontier = seeds;

  while (frontier.length > 0) {
    if (seen.size > MAX_DELETION_TARGETS) throw new PostDeletionTooLargeError(seen.size);
    const next = await tx
      .select(CASCADE_ROW_COLUMNS)
      .from(posts)
      .where(and(typeIsRepost(posts.type), inArray(posts.repostOf, frontier)))
      .limit(MAX_DELETION_TARGETS + 1);

    frontier = [];
    for (const repost of next) {
      if (seen.has(repost.id)) continue;
      seen.add(repost.id);
      reposts.push(repost);
      frontier.push(repost.id);
    }
  }

  if (seen.size > MAX_DELETION_TARGETS) throw new PostDeletionTooLargeError(seen.size);
  return { post, replies, boosts: reposts };
}

/**
 * The posts that stay but lose a link to one of `ids`: replies to it, and posts
 * whose thread it starts. Read before the delete, while the links are live, and
 * capped like the deletion itself (the rest age out of the cache).
 */
async function findDetachedPostIds(
  ids: readonly string[],
  tx: DatabaseOrTransaction,
): Promise<string[]> {
  const removed = new Set(ids);
  // Two reads, one per index.
  const replies = await tx
    .select({ id: posts.id })
    .from(posts)
    .where(inArray(posts.parentPostId, [...ids]))
    .limit(MAX_DELETION_TARGETS);
  const continuations = await tx
    .select({ id: posts.id })
    .from(posts)
    .where(inArray(posts.threadId, [...ids]))
    .limit(MAX_DELETION_TARGETS);
  return [
    ...new Set(
      [...replies, ...continuations].map((row) => row.id).filter((id) => !removed.has(id)),
    ),
  ];
}

/** One reference deletion, named so a failure says which leg failed. */
interface CascadeLeg {
  reference: PostReferenceProbeName;
  run: () => Promise<unknown>;
}

/**
 * The reference-deleting legs, over the whole target set.
 *
 * Every predicate here is the one the matching probe in
 * `adminDeletionPreflight` asks — `entity_type` on notifications,
 * `target_type` on content labels, both keys on the gate tables. Two copies of
 * a predicate is how a gate starts clearing rows its cascade does not remove.
 */
function referenceLegs(
  targets: readonly CascadedPostRow[],
  tx: DatabaseOrTransaction,
  preserveCancellationNotices = false,
): CascadeLeg[] {
  const ids = [...new Set(targets.map((row) => row.id))];
  // Both keys a post can be named by: its id, and the AP identifiers a
  // federated post also travels under. Split between the two exactly as the
  // preflight's probes are.
  const postKeys = [...new Set([...ids, ...targets.flatMap(postUris)])];

  return [
    {
      reference: 'notifications.entity_id',
      run: () =>
        tx
          .delete(notifications)
          .where(
            and(
              notificationsAboutPosts(ids),
              preserveCancellationNotices ? ne(notifications.type, 'event_cancelled') : undefined,
            ),
          ),
    },
    {
      reference: 'content_labels.target_id(post)',
      run: () =>
        tx
          .delete(contentLabels)
          .where(and(eq(contentLabels.targetType, 'post'), inArray(contentLabels.targetId, ids))),
    },
    {
      reference: 'postgates.post_id/post_uri',
      run: () =>
        tx
          .delete(postgates)
          .where(or(inArray(postgates.postId, ids), inArray(postgates.postUri, postKeys))),
    },
    {
      reference: 'threadgates.post_id/post_uri',
      run: () =>
        tx
          .delete(threadgates)
          .where(or(inArray(threadgates.postId, ids), inArray(threadgates.postUri, postKeys))),
    },
    {
      reference: 'feed_interactions.post_uri',
      run: () => tx.delete(feedInteractions).where(inArray(feedInteractions.postUri, postKeys)),
    },
    {
      reference: 'federation_delivery_queue.activity_json',
      run: () => deletePendingDeliveriesReferencingObjects(postKeys, tx),
    },
  ];
}

/**
 * Delete every reference this cascade handles, inside the caller's transaction.
 *
 * THROWS on the first leg that fails, naming it. That is the whole difference
 * from the shape this replaces: a `Promise.allSettled` whose result was
 * discarded could not fail visibly — it never rejects, so a leg that threw was
 * indistinguishable from one that deleted nothing, which is how a cascade step
 * that had never worked at all survived unnoticed.
 *
 * Sequential rather than concurrent: they share one transaction and therefore
 * one connection, so they serialise anyway, and running them in order means the
 * error names the FIRST leg that failed rather than an arbitrary one.
 */
export async function cascadePostReferences(
  targets: readonly CascadedPostRow[],
  tx: DatabaseOrTransaction,
  preserveCancellationNotices = false,
): Promise<void> {
  if (targets.length === 0) return;
  for (const leg of referenceLegs(targets, tx, preserveCancellationNotices)) {
    try {
      await leg.run();
    } catch (error) {
      logger.error('Post deletion cascade leg failed', { reference: leg.reference, error });
      throw error;
    }
  }
}

/**
 * A post deletion that COMMITTED, and everything the best-effort stage needs.
 *
 * `removedIds` is every row this transaction took — the post plus its boost
 * closure plus its replies.
 */
export interface DeletedPostSubtree {
  post: PostRecord;
  targets: PostDeletionTargets;
  removedIds: ReadonlySet<string>;
}

/**
 * DELETE A POST AND THE SUBTREE IT OWNS, IN ONE TRANSACTION — the single
 * implementation, because there are two callers and only one of them used to
 * have it.
 *
 * `deletePost` grew this ordering as the fix for a defect that shipped (#126);
 * `PostMaterializer.materializeTombstone` reached `deletePostRecord` directly
 * and therefore kept the defect, on a path the fix did not cover. The failure is
 * specific and silent: `posts.parent_post_id` is `ON DELETE SET NULL`, so
 * deleting the parent row alone leaves every direct reply alive with a null
 * parent. A person deleting their own post here takes its direct replies with it.
 *
 * Which replies go is {@link ReplyRemoval}: a removal that arrives from the
 * post's own network keeps what people here wrote, and those stay as replies with
 * no parent (`is_reply` keeps them out of the root feeds).
 *
 * The ORDER inside the transaction is the fix and is not a preference:
 *
 *   1. CAPTURE the closure first. `posts.repost_of` is `ON DELETE CASCADE`, so
 *      the instant the post row goes, every boost of it is removed by the
 *      database along with the only link that could have found the boosts' own
 *      polymorphic references.
 *   2. The reference legs, which THROW — coherent only because they are in here
 *      with the `DELETE`. A leg that fails rolls the whole thing back, the post
 *      is NOT deleted, and the caller's 500 is honest and retryable.
 *   3. The replies {@link ReplyRemoval} takes, explicitly. No foreign key removes
 *      them, and after the post row goes there is nothing left to find them by.
 *   4. The post itself, claimed by `ownership` in the DELETE's own `WHERE`, so
 *      this is one statement that authorizes and removes rather than a read
 *      followed by a write.
 *
 * Returns `null` for BOTH "no such post" and "the ownership claim matched
 * nothing", which is what every caller wants: they answer 404 to each. The
 * second case ROLLS BACK — a plain return would commit the reference and reply
 * deletions for a post the caller was never allowed to delete, which is the
 * security-relevant half of the claim.
 *
 * Throws {@link PostDeletionTooLargeError} unchanged, so a caller can answer 409.
 *
 * The counters on surviving rows (a parent's replies, an original's reposts) move
 * inside this transaction, with the rows that carried them
 * (`db/posts/postCounters`).
 *
 * Best-effort work — the replier projection, the federation tombstone — is
 * deliberately NOT here: it runs after the commit, in the caller, so a failure
 * cannot turn a completed deletion into an error.
 *
 * ## The one exception, and why it cannot be the caller's
 *
 * Cross-post equivalence clusters are repaired HERE, after the commit. Every
 * other best-effort step can be performed from what the caller already has; this
 * one cannot, because `post_equivalence_members.post_id` is `ON DELETE CASCADE`
 * — the moment the post rows go, the only thing that could find the clusters
 * goes with them. So the ids are read INSIDE the transaction, before the delete,
 * and the repair runs on the way out.
 *
 * Leaving it to the caller would mean the knowledge is captured in one place and
 * acted on in three, and a fourth caller that forgot would leave a surviving
 * variant collapsed forever — invisible on every feed, with no symptom except an
 * author asking where their post went. `reevaluateClusters` swallows its own
 * failures, so this keeps the guarantee the paragraph above makes.
 */
export class EventCancellationRequiredError extends Error {
  constructor() {
    super(
      'Cancel attended events from their event management screen before deleting this post or thread. Attendees must be notified first.',
    );
  }
}

export async function deletePostSubtree(
  postId: string,
  ownership: SQL | undefined,
  eventPolicy: 'require-cancellation' | 'privileged-removal' = 'require-cancellation',
  replyRemoval: ReplyRemoval = 'all',
): Promise<DeletedPostSubtree | null> {
  let result: DeletedPostSubtree | null = null;
  let equivalenceClusterIds: string[] = [];
  let dependentPageIds: string[] = [];
  let detachedIds: string[] = [];
  let removedUrls: string[] = [];
  try {
    // Runs again from the start after a deadlock, so every outer variable is
    // assigned by the attempt that commits.
    await inPostRemovalTransaction(async (tx) => {
      result = null;
      const collected = await collectDeletionTargets(postId, tx, replyRemoval);
      if (!collected) return;

      const all = allDeletionTargets(collected);
      const ids = all.map((row) => row.id).sort();
      // Same lock order as event registration/edit. No attendee can register
      // between this check and the DELETE. Bulk/thread closures share the gate.
      for (const id of ids) await lockPostContent(tx, id);
      // Rows top-down: what the post counts on, then the post, then what goes with
      // it. An unrepost, or a reply's own delete, takes the same order
      // (`db/posts/postCounters`).
      await lockCountedTargets(tx, eq(posts.id, postId));
      await tx.select({ id: posts.id }).from(posts).where(eq(posts.id, postId)).for('update');
      await tx
        .select({ id: posts.id })
        .from(posts)
        .where(inArray(posts.id, ids))
        .orderBy(posts.id)
        .for('update');
      const [authorizedRoot] = await tx
        .select({ id: posts.id })
        .from(posts)
        .where(and(eq(posts.id, postId), ownership))
        .limit(1);
      if (!authorizedRoot) return;
      if (eventPolicy === 'require-cancellation') {
        const [active] = await tx
          .select({ id: posts.id })
          .from(posts)
          .innerJoin(eventAttendance, eq(eventAttendance.postId, posts.id))
          .where(and(inArray(posts.id, ids), eq(posts.contentEventCancelled, false)))
          .limit(1);
        if (active) throw new EventCancellationRequiredError();
      }

      // Read before anything is deleted — see the docblock.
      equivalenceClusterIds = await findClusterIdsForPosts(
        all.map((row) => row.id),
        tx,
      );
      dependentPageIds = await findDependentPostIds(ids, tx);
      detachedIds = await findDetachedPostIds(ids, tx);
      removedUrls = await removedPostUrls(ids, tx);
      // The whole subtree's re-hosted federated media, in this transaction.
      await enqueueFederatedMediaDeletionsForPosts(
        all.map((row) => row.id),
        tx,
      );
      await cascadePostReferences(all, tx, eventPolicy === 'require-cancellation');

      if (collected.replies.length > 0) {
        // The replies count on the post that goes next, so there is nothing to
        // move on it. The post's own parent and original are moved by its delete.
        await deletePostRows(
          tx,
          inArray(
            posts.id,
            collected.replies.map((reply) => reply.id),
          ),
          { leaving: new Set([postId]) },
        );
      }

      const claimed = await deletePostRecord(postId, ownership, tx);
      if (!claimed) throw new PostDeletionClaimFailedError();

      result = { post: claimed, targets: collected, removedIds: new Set(all.map((row) => row.id)) };
    });
  } catch (error) {
    if (error instanceof PostDeletionClaimFailedError) return null;
    throw error;
  }

  // A reply or continuation that stays lost its parent or thread link by the
  // foreign key: its cached record still names the post that is gone.
  await Promise.all(detachedIds.map((id) => invalidatePostDetailCache(id)));
  // A cluster that has lost a member may have lost its PREFERRED one, which
  // would leave the survivor collapsed behind a card that no longer exists.
  // Never throws.
  if (equivalenceClusterIds.length > 0) {
    await reevaluateClusters(equivalenceClusterIds);
  }
  // Every page this removed — the post, its replies, the boosts of it — and
  // every surviving page that repeated one (quotes, the parent) leaves
  // Cloudflare's edge now rather than when `s-maxage` runs out. After the
  // commit, so the origin answers the purged URL with the 404. Never throws.
  const deleted = result as DeletedPostSubtree | null;
  if (deleted) {
    await purgePostPages([...deleted.removedIds, ...dependentPageIds, ...detachedIds], 'delete');
    void queueIndexNow(removedUrls);
  }
  return result;
}

/**
 * Internal only — the signal that rolls the transaction back when the ownership
 * claim matches no row. It never escapes {@link deletePostSubtree}, because a
 * caller cannot act on it differently from "no such post": both are 404, and
 * distinguishing them in a response would disclose that the post exists.
 */
class PostDeletionClaimFailedError extends Error {
  constructor() {
    super('Post deletion claim matched no row');
    this.name = 'PostDeletionClaimFailedError';
  }
}

/**
 * Record that a best-effort step after a COMMITTED deletion did not complete.
 *
 * The step keeps failing softly — the post is gone and the user was told so, and
 * a projection that could not be repaired is not a reason to report a completed
 * deletion as a failure. What changes is that it is now COUNTED.
 */
export function recordDeletionSideEffectFailure(step: string, error: unknown): void {
  metrics.incrementCounter(POST_DELETION_SIDE_EFFECT_FAILED_METRIC, 1, { step });
  logger.error('Post deletion side effect failed', { step, error });
}

/**
 * Verify the claim rather than trusting it, using the same probes the
 * administrative purge is checked with — the end state, with nothing
 * acknowledged.
 *
 * Runs OUTSIDE the transaction on purpose. Inside it, the probes would read the
 * transaction's own uncommitted deletes and pass by construction, which is a
 * check that cannot fail.
 *
 * DETACHED from the caller: it checks every committed deletion, but its only
 * outcome is a log line (and a counted failure if the check itself cannot
 * run), so the request that deleted the post does not wait for it. Every probe
 * is an index lookup and they run concurrently, so it costs one round trip.
 */
export function reportResidue(
  targets: readonly CascadedPostRow[],
  postId: string,
  preserveCancellationNotices = false,
): void {
  collectResidue(targets, preserveCancellationNotices).then(
    (residue) => {
      if (residue.length === 0) return;
      logger.error('Post deletion cascade left references behind', { postId, residue });
    },
    (error: unknown) => recordDeletionSideEffectFailure('residue_check', error),
  );
}

async function collectResidue(
  targets: readonly CascadedPostRow[],
  preserveCancellationNotices: boolean,
): Promise<string[]> {
  if (targets.length === 0) return [];
  const probeTargets: PostDeletionTarget[] = targets.map((row) => ({
    id: row.id,
    uris: postUris(row),
  }));
  if (!preserveCancellationNotices) {
    return collectPostCascadeResidue(probeTargets, CASCADED_POST_REFERENCES);
  }
  // The cascade kept `event_cancelled` notices on purpose, so the shared
  // probe would report them; ask the leg's own narrower question instead.
  const [residue, [unexpected]] = await Promise.all([
    collectPostCascadeResidue(
      probeTargets,
      CASCADED_POST_REFERENCES.filter((name) => name !== 'notifications.entity_id'),
    ),
    getDb()
      .select({ id: notifications.id })
      .from(notifications)
      .where(
        and(
          notificationsAboutPosts(targets.map((row) => row.id)),
          ne(notifications.type, 'event_cancelled'),
        ),
      )
      .limit(1),
  ]);
  return unexpected ? [...residue, 'notifications.entity_id'] : residue;
}
