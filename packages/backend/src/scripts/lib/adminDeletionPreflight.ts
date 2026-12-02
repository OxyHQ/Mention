import {
  and,
  arrayContains,
  eq,
  exists,
  inArray,
  ne,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { articles } from '../../db/schema/articles';
import {
  authorFollowerSnapshots,
  notifications,
  notificationsAboutPosts,
  pushTokens,
} from '../../db/schema/discovery';
import {
  bookmarkFolders,
  bookmarks,
  entityFollows,
  likes,
  muteWords,
  mutes,
  pokes,
  postOriginEngagement,
  postSubscriptions,
} from '../../db/schema/engagement';
import {
  customFeedMembers,
  customFeeds,
  feedGenerators,
  feedInteractions,
  feedLikes,
  feedReviews,
  userFeedPreferences,
} from '../../db/schema/feeds';
import { accountFollowerDaily } from '../../db/schema/followerHistory';
import {
  accountActivityDaily,
  accountActivityRollupAccounts,
} from '../../db/schema/accountActivityDaily';
import { postgates, threadgates } from '../../db/schema/gates';
import {
  accountListMembers,
  accountLists,
  starterPackMembers,
  starterPackUses,
  starterPacks,
} from '../../db/schema/lists';
import {
  contentLabels,
  labelers,
  moderationEnforcements,
  reports,
} from '../../db/schema/moderation';
import { endorsementOutbox, engagementOutbox } from '../../db/schema/outbox';
import { pollVotes, polls } from '../../db/schema/polls';
import {
  postAuthorships,
  postCorrections,
  postMentions,
  postRecentRepliers,
} from '../../db/schema/postContent';
import { posts } from '../../db/schema/posts';
import { postQuality, qualitySignals } from '../../db/schema/quality';
import { postDailyLinkMetrics } from '../../db/schema/traffic';
import { postEvaluations } from '../../db/schema/postEvaluations';
import { laneMutes, lanes } from '../../db/schema/channels';
import { mcpConnections } from '../../db/schema/mcp';
import { userBehaviorAuthors, userBehaviors, userSettings } from '../../db/schema/userProfile';
import {
  hasDeliveriesFromSender,
  hasDeliveriesReferencingObjects,
} from '../../db/federation/deliveryQueueRepository';
import { existsFollow } from '../../db/federation/followRepository';
import { hasActorKeyPair } from '../../db/federation/actorKeyPairRepository';
import { getDb } from '../../db/postgres';

export interface ReferenceProbe {
  name: string;
  hasReference: () => Promise<boolean>;
}

export interface PostDeletionTarget {
  id: string;
  uris?: readonly string[];
}

/**
 * Whether ANY row of `table` matches `where` — the Postgres analogue of
 * `Model.exists`, and the only shape a reference probe needs.
 *
 * EVERY probe in this file goes through this or `postExists`, against the live
 * tables. A probe that asked a store nothing writes would answer "no reference"
 * for every input — the preflight would clear EVERY deletion, silently, in the
 * permissive direction. A gate that fails open is worse than an absent one,
 * because the operator believes it ran.
 *
 * The columns here are all `text`, so they hold either id space (legacy 24-hex
 * and uuid v7).
 */
async function anyRow(
  table: PgTable,
  idColumn: PgColumn,
  where: SQL | undefined,
): Promise<boolean> {
  const [row] = await getDb().select({ id: idColumn }).from(table).where(where).limit(1);
  return row !== undefined;
}

/** `anyRow` for the posts table itself, which every actor probe also needs. */
async function postExists(where: SQL | undefined): Promise<boolean> {
  return anyRow(posts, posts.id, where);
}

export interface ActorDeletionTarget {
  oxyUserId?: string;
  actorUri: string;
}

export class DeletionPreflightError extends Error {
  readonly blockers: readonly string[];

  constructor(context: string, blockers: readonly string[]) {
    super(
      `[${context}] deletion preflight found references that are not covered by a cascade: ` +
        blockers.join(', '),
    );
    this.name = 'DeletionPreflightError';
    this.blockers = blockers;
  }
}

/**
 * Run every probe instead of returning after the first match so the operator gets
 * one complete, bounded remediation list. A failed probe rejects the preflight:
 * inability to prove absence is never interpreted as safe-to-delete.
 */
export async function collectReferenceBlockers(
  probes: readonly ReferenceProbe[],
): Promise<string[]> {
  const results = await Promise.all(
    probes.map(async (probe) => ({
      name: probe.name,
      found: await probe.hasReference(),
    })),
  );
  return results.filter((result) => result.found).map((result) => result.name);
}

export function assertNoDeletionBlockers(context: string, blockers: readonly string[]): void {
  if (blockers.length > 0) {
    throw new DeletionPreflightError(context, blockers);
  }
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values.filter((value) => value.length > 0))];
}

/**
 * Every known reference to a post, by name.
 *
 * A caller may declare that its own awaited cascade removes some of these (see
 * {@link PostDeletionAcknowledgements.removedByCascade}), and the declaration is
 * checked by the COMPILER against this list — so a probe that is renamed, or a
 * NEW probe added here later, cannot be silently acknowledged by an existing
 * caller. A purge that has not been taught about a new reference type fails
 * closed on it, which is the whole point of a preflight.
 *
 * The post GRAPH probe is deliberately absent: it is the reply/boost graph, and
 * whether a dangling one is acceptable is a POLICY question with its own
 * narrower option rather than something a cascade can claim to have cleaned.
 *
 * Every name is the TABLE and COLUMN, not a model: the name is what a blocker
 * message prints, and an operator has to be able to go and look at the thing it
 * names.
 */
export const POST_REFERENCE_PROBE_NAMES = [
  'post_evaluations.post_id',
  'notifications.entity_id',
  'polls.post_id',
  'articles.post_id',
  'postgates.post_id/post_uri',
  'threadgates.post_id/post_uri',
  'post_recent_repliers.post_id',
  'engagement_outbox.payload_post_id',
  'reports.reported_id(post)',
  'content_labels.target_id(post)',
  'feed_interactions.post_uri',
  'federation_delivery_queue.activity_json',
  'likes.post_id',
  'bookmarks.post_id',
  'post_corrections.post_id',
  'post_origin_engagement.post_id',
  'post_quality.post_id',
  'quality_signals.post_id',
  'post_daily_link_metrics.post_id',
] as const;

export type PostReferenceProbeName = (typeof POST_REFERENCE_PROBE_NAMES)[number];

/**
 * The references that only describe the post (its network's totals, what was
 * judged and said about it) and cascade with it, so any caller that has decided a
 * post goes has decided they go too.
 */
export const POST_DESCRIPTION_REFERENCES = [
  'post_origin_engagement.post_id',
  'post_quality.post_id',
  'quality_signals.post_id',
  // Anonymous counts of link clicks and profile visits on the post.
  'post_daily_link_metrics.post_id',
] as const satisfies readonly PostReferenceProbeName[];

/** What a caller's own cascade covers, so the preflight can stop demanding it. */
export interface PostDeletionAcknowledgements {
  /**
   * Probes whose rows the caller deletes in the SAME awaited cascade, before the
   * posts themselves. Each name must be one the module actually probes, so this
   * reads as a manifest of what the caller cleans and breaks the build when the
   * probe list moves under it.
   */
  removedByCascade?: readonly PostReferenceProbeName[];
  /**
   * Probes whose rows the caller deliberately LEAVES IN PLACE, because a written
   * policy says they must outlive the post — `Report.reportedId(post)`, whose
   * removal strands an inbound CrowdSource decision on a retry loop, and the two
   * durable queues whose live backlog is cancelled while their completed rows
   * stay as a log.
   *
   * Kept SEPARATE from {@link removedByCascade} on purpose, even though the gate
   * treats both the same way. That one is a CLAIM that the rows are gone, and
   * {@link collectPostCascadeResidue} re-runs exactly those probes afterwards to
   * check it; this one is a decision that they stay, which the same check would
   * report as a failure. Collapsing them would make a deliberately retained
   * reference indistinguishable from a cascade leg that had silently stopped
   * working — the one confusion this module exists to remove.
   *
   * Compiler-checked against {@link POST_REFERENCE_PROBE_NAMES} like its sibling,
   * so a probe added upstream cannot be inherited into an existing caller's
   * policy without somebody deciding.
   */
  keptByPolicy?: readonly PostReferenceProbeName[];
  /**
   * The caller deliberately LEAVES `parent_post_id` / `quote_of` / `thread_id`
   * pointing at a removed post, because the referencing posts belong to OTHER
   * users and deleting them would destroy their content to remove someone
   * else's. `PostHydrationService` already tolerates all three: a reply whose
   * parent will not load still renders and simply loses its "Replying to @…"
   * handle, a quote resolves `quotedPost` to null and drops the quote card, and
   * a thread context resolves to a root that no longer exists.
   *
   * `repost_of` is NEVER covered by this. A boost has a deliberately empty body
   * and renders entirely from its original, so a dangling one is not degraded
   * content — it is a placeholder card with nothing behind it. A caller that
   * wants this allowance must still delete the boosts.
   *
   * All four columns are `ON DELETE SET NULL` rather than `RESTRICT`, so nothing
   * DANGLES in the referential sense — which is exactly why the probe matters:
   * the reference is silently erased instead of visibly broken, and this option
   * is the only place that trade is stated.
   */
  allowDanglingReplyReferences?: boolean;
}

/**
 * One executable probe per {@link POST_REFERENCE_PROBE_NAMES} entry, bound to a
 * target set. Built once and read by both the pre-delete gate and the
 * post-delete residue check, so the two can never test different queries.
 */
function buildPostReferenceProbes(
  targets: readonly PostDeletionTarget[],
): Record<PostReferenceProbeName, () => Promise<boolean>> {
  const idStrings = unique(targets.map((target) => target.id));
  const postKeys = unique([...idStrings, ...targets.flatMap((target) => target.uris ?? [])]);

  return {
    'post_evaluations.post_id': () =>
      anyRow(postEvaluations, postEvaluations.id, inArray(postEvaluations.postId, idStrings)),
    'notifications.entity_id': () =>
      anyRow(notifications, notifications.id, notificationsAboutPosts(idStrings)),
    'polls.post_id': () => anyRow(polls, polls.id, inArray(polls.postId, idStrings)),
    'articles.post_id': () => anyRow(articles, articles.id, inArray(articles.postId, idStrings)),
    'postgates.post_id/post_uri': () =>
      anyRow(
        postgates,
        postgates.id,
        or(inArray(postgates.postId, idStrings), inArray(postgates.postUri, postKeys)),
      ),
    'threadgates.post_id/post_uri': () =>
      anyRow(
        threadgates,
        threadgates.id,
        or(inArray(threadgates.postId, idStrings), inArray(threadgates.postUri, postKeys)),
      ),
    'post_recent_repliers.post_id': () =>
      anyRow(
        postRecentRepliers,
        postRecentRepliers.id,
        inArray(postRecentRepliers.postId, idStrings),
      ),
    'engagement_outbox.payload_post_id': () =>
      anyRow(
        engagementOutbox,
        engagementOutbox.id,
        inArray(engagementOutbox.payloadPostId, idStrings),
      ),
    'reports.reported_id(post)': () =>
      anyRow(
        reports,
        reports.id,
        and(eq(reports.reportedType, 'post'), inArray(reports.reportedId, idStrings)),
      ),
    'content_labels.target_id(post)': () =>
      anyRow(
        contentLabels,
        contentLabels.id,
        and(eq(contentLabels.targetType, 'post'), inArray(contentLabels.targetId, idStrings)),
      ),
    'feed_interactions.post_uri': () =>
      anyRow(feedInteractions, feedInteractions.id, inArray(feedInteractions.postUri, postKeys)),
    // The probe NAME follows the storage: a blocker message has to name
    // something an operator can go and look at.
    'federation_delivery_queue.activity_json': () => hasDeliveriesReferencingObjects(postKeys),
    // These two now carry a real `ON DELETE CASCADE` to `posts.id`, so the
    // reference cannot be left DANGLING — which makes the probe MORE
    // load-bearing, not less: an unblocked delete destroys the engagement row
    // silently. A caller's
    // `removedByCascade` acknowledgement stays the only way past it.
    'likes.post_id': () => anyRow(likes, likes.id, inArray(likes.postId, idStrings)),
    'bookmarks.post_id': () =>
      anyRow(bookmarks, bookmarks.id, inArray(bookmarks.postId, idStrings)),
    'post_corrections.post_id': () =>
      anyRow(postCorrections, postCorrections.id, inArray(postCorrections.postId, idStrings)),
    'post_origin_engagement.post_id': () =>
      anyRow(
        postOriginEngagement,
        postOriginEngagement.postId,
        inArray(postOriginEngagement.postId, idStrings),
      ),
    'post_quality.post_id': () =>
      anyRow(postQuality, postQuality.postId, inArray(postQuality.postId, idStrings)),
    'quality_signals.post_id': () =>
      anyRow(qualitySignals, qualitySignals.id, inArray(qualitySignals.postId, idStrings)),
    'post_daily_link_metrics.post_id': () =>
      anyRow(
        postDailyLinkMetrics,
        postDailyLinkMetrics.postId,
        inArray(postDailyLinkMetrics.postId, idStrings),
      ),
  };
}

/**
 * Prove that deleting the supplied post rows will not leave a known reference
 * behind, except the ones the caller states its own cascade or its policy
 * covers (see {@link PostDeletionAcknowledgements}).
 */
export async function assertPostsSafeToDelete(
  context: string,
  targets: readonly PostDeletionTarget[],
  options: PostDeletionAcknowledgements = {},
): Promise<void> {
  if (targets.length === 0) return;

  const idStrings = unique(targets.map((target) => target.id));
  const acknowledged = new Set<PostReferenceProbeName>([
    ...(options.removedByCascade ?? []),
    ...(options.keptByPolicy ?? []),
  ]);
  const referenceProbes = buildPostReferenceProbes(targets);

  const danglingReferences = options.allowDanglingReplyReferences
    ? [inArray(posts.repostOf, idStrings)]
    : [
        inArray(posts.repostOf, idStrings),
        inArray(posts.quoteOf, idStrings),
        inArray(posts.parentPostId, idStrings),
        inArray(posts.threadId, idStrings),
      ];

  // The post graph is checked ALWAYS, and is the one probe no cascade may
  // acknowledge away — only `allowDanglingReplyReferences` narrows it, and only
  // ever to leave `repost_of` covered.
  //
  // One probe per reference column, not one `or()` across them: "a post outside
  // the batch whose repost_of OR quote_of OR parent OR thread is in it" is the
  // same question as "is there such a post for ANY one column", but only the
  // per-column form reaches each column's index. Asked as one `or()` under
  // `limit 1`, the planner walked `posts` in order hoping to stop early, and for
  // the usual answer — nothing references the batch — read all of it:
  // ~20 s per 500-post batch of `pruneFederatedRetention` on production
  // (2026-11-29), against 9 ms per column (production EXPLAIN). It stops at the
  // first column that finds a reference.
  const outsideTheBatch = notInArray(posts.id, idStrings);
  const probes: ReferenceProbe[] = [
    {
      name: options.allowDanglingReplyReferences
        ? 'posts.repost_of'
        : 'posts.repost_of/quote_of/parent_post_id/thread_id',
      hasReference: async () => {
        for (const reference of danglingReferences) {
          if (await postExists(and(outsideTheBatch, reference))) return true;
        }
        return false;
      },
    },
  ];

  for (const name of POST_REFERENCE_PROBE_NAMES) {
    if (acknowledged.has(name)) continue;
    probes.push({ name, hasReference: () => referenceProbes[name]() });
  }

  assertNoDeletionBlockers(context, await collectReferenceBlockers(probes));
}

/**
 * Assert that a cascade which CLAIMED to remove a set of post references
 * actually did, by re-running those probes with nothing acknowledged.
 *
 * Run AFTER the posts are gone, so it verifies the end state rather than a
 * promise about it. `assertPostsSafeToDelete` can only ever check the probes a
 * caller did NOT claim; this closes that gap without inverting the gate, and its
 * failure is a signal to reconcile rather than a licence to keep deleting.
 */
export async function collectPostCascadeResidue(
  targets: readonly PostDeletionTarget[],
  claimed: readonly PostReferenceProbeName[],
): Promise<string[]> {
  if (targets.length === 0 || claimed.length === 0) return [];
  const referenceProbes = buildPostReferenceProbes(targets);
  return collectReferenceBlockers(
    claimed.map((name) => ({ name, hasReference: () => referenceProbes[name]() })),
  );
}

/**
 * Every known reference to an ACTOR, as executable probes.
 *
 * Exported so a test can assert which probes exist and which bucket each sits
 * in — the two facts that decide whether a reference is checked at all. A probe
 * that is missing here is invisible to every guard built on top of it, and
 * nothing else in the tree would notice its absence.
 *
 * `includeReferencesRemovedByGoneActorCascade` returns ONLY the probes that
 * cascade does not remove; everything appended afterwards is what it does.
 */
/**
 * Every ACTOR reference this module probes, as a closed union.
 *
 * The sibling {@link POST_REFERENCE_PROBE_NAMES} has always been one; this one
 * was not, and the asymmetry was invisible from any diff. Deleting a POST probe
 * breaks the build, while deleting an ACTOR probe compiled clean and left only a
 * test to notice — a test that can be resolved away at the same moment as the
 * probe when both sides of a merge conflict are taken together. Typing the probe
 * list against this union is what makes a removed actor probe a COMPILER error
 * rather than something a hand-written list has to remember.
 */
export const ACTOR_REFERENCE_PROBE_NAMES = [
  'bookmarks.user_id',
  'bookmark_folders.user_id',
  'mutes.user_id/muted_id',
  'mute_words.user_id',
  'feed_interactions.user_id',
  'feed_likes.user_id',
  'feed_reviews.reviewer_id',
  'post_subscriptions.subscriber_id/author_id',
  'push_tokens.user_id',
  'pokes.poker_id/poked_id',
  'reports.reporter/reported_id(user)',
  'polls.created_by/poll_votes.user_id',
  'articles.created_by',
  'postgates.created_by',
  'threadgates.created_by',
  'post_recent_repliers.oxy_user_id',
  'engagement_outbox.payload actor/owner',
  'account_lists owner/member',
  'custom_feeds owner/member',
  'starter_packs owner/member/used_by',
  'feed_generators.created_by',
  'labelers.creator_id',
  'content_labels created_by/target_id(user)',
  'federation_delivery_queue.sender_oxy_user_id',
  'endorsement_outbox pending owner/member',
  'user_behaviors references from another viewer',
  'posts non-owner authorship/federation.actor_uri',
  'federated_follows.local_user_id',
  'posts.written_by_oxy_user_id',
  'lanes.owner_id',
  'lane_mutes.viewer/lane_owner',
  'mcp_connections.oxy_user_id/active_oxy_user_id',
  'moderation_enforcements.subject_id',
  'user_settings privacy references from another viewer',
  'posts.federation_actor_uri without linked Oxy identity',
  'federated_follows.remote_actor_uri',
  'posts owner/authorship/mentions',
  'likes.user_id',
  'entity_follows.user_id',
  'notifications recipient/actor',
  'user_settings.oxy_user_id',
  'user_behaviors.oxy_user_id',
  'user_feed_preferences.oxy_user_id',
  'author_follower_snapshots.oxy_user_id',
  'account_follower_daily.oxy_user_id',
  'account_activity_daily.oxy_user_id',
  'account_activity_rollup_accounts.oxy_user_id',
  'actor_key_pairs.oxy_user_id',
] as const;

export type ActorReferenceProbeName = (typeof ACTOR_REFERENCE_PROBE_NAMES)[number];

/** A {@link ReferenceProbe} whose name is a declared actor reference. */
export type ActorReferenceProbe = ReferenceProbe & { name: ActorReferenceProbeName };

export function actorReferenceProbes(
  target: ActorDeletionTarget,
  includeReferencesRemovedByGoneActorCascade: boolean,
): ActorReferenceProbe[] {
  const oxyUserId = target.oxyUserId?.trim();
  const actorUri = target.actorUri;
  const probes: ActorReferenceProbe[] = [];

  if (oxyUserId) {
    probes.push(
      {
        name: 'bookmarks.user_id',
        hasReference: () => anyRow(bookmarks, bookmarks.id, eq(bookmarks.userId, oxyUserId)),
      },
      {
        name: 'bookmark_folders.user_id',
        hasReference: () =>
          anyRow(bookmarkFolders, bookmarkFolders.id, eq(bookmarkFolders.userId, oxyUserId)),
      },
      {
        name: 'mutes.user_id/muted_id',
        hasReference: () =>
          anyRow(mutes, mutes.id, or(eq(mutes.userId, oxyUserId), eq(mutes.mutedId, oxyUserId))),
      },
      {
        name: 'mute_words.user_id',
        hasReference: () => anyRow(muteWords, muteWords.id, eq(muteWords.userId, oxyUserId)),
      },
      {
        name: 'feed_interactions.user_id',
        hasReference: () =>
          anyRow(feedInteractions, feedInteractions.id, eq(feedInteractions.userId, oxyUserId)),
      },
      {
        name: 'feed_likes.user_id',
        hasReference: () => anyRow(feedLikes, feedLikes.id, eq(feedLikes.userId, oxyUserId)),
      },
      {
        name: 'feed_reviews.reviewer_id',
        hasReference: () =>
          anyRow(feedReviews, feedReviews.id, eq(feedReviews.reviewerId, oxyUserId)),
      },
      {
        name: 'post_subscriptions.subscriber_id/author_id',
        hasReference: () =>
          anyRow(
            postSubscriptions,
            postSubscriptions.id,
            or(
              eq(postSubscriptions.subscriberId, oxyUserId),
              eq(postSubscriptions.authorId, oxyUserId),
            ),
          ),
      },
      {
        name: 'push_tokens.user_id',
        hasReference: () => anyRow(pushTokens, pushTokens.id, eq(pushTokens.userId, oxyUserId)),
      },
      {
        name: 'pokes.poker_id/poked_id',
        hasReference: () =>
          anyRow(pokes, pokes.id, or(eq(pokes.pokerId, oxyUserId), eq(pokes.pokedId, oxyUserId))),
      },
      {
        name: 'reports.reporter/reported_id(user)',
        hasReference: () =>
          anyRow(
            reports,
            reports.id,
            or(
              eq(reports.reporter, oxyUserId),
              and(eq(reports.reportedType, 'user'), eq(reports.reportedId, oxyUserId)),
            ),
          ),
      },
      {
        // Ballots are their own table, so the second arm is an EXISTS.
        name: 'polls.created_by/poll_votes.user_id',
        hasReference: () =>
          anyRow(
            polls,
            polls.id,
            or(
              eq(polls.createdBy, oxyUserId),
              exists(
                getDb()
                  .select({ one: sql`1` })
                  .from(pollVotes)
                  .where(and(eq(pollVotes.pollId, polls.id), eq(pollVotes.userId, oxyUserId))),
              ),
            ),
          ),
      },
      {
        name: 'articles.created_by',
        hasReference: () => anyRow(articles, articles.id, eq(articles.createdBy, oxyUserId)),
      },
      {
        name: 'postgates.created_by',
        hasReference: () => anyRow(postgates, postgates.id, eq(postgates.createdBy, oxyUserId)),
      },
      {
        name: 'threadgates.created_by',
        hasReference: () =>
          anyRow(threadgates, threadgates.id, eq(threadgates.createdBy, oxyUserId)),
      },
      {
        name: 'post_recent_repliers.oxy_user_id',
        hasReference: () =>
          anyRow(
            postRecentRepliers,
            postRecentRepliers.id,
            eq(postRecentRepliers.oxyUserId, oxyUserId),
          ),
      },
      {
        // `payload.postAuthorship.oxyUserId` has NO column: that snapshot is
        // reconstructible from `post_authorships`,
        // which the `posts non-owner authorship` probe below already covers.
        name: 'engagement_outbox.payload actor/owner',
        hasReference: () =>
          anyRow(
            engagementOutbox,
            engagementOutbox.id,
            or(
              eq(engagementOutbox.payloadActorOxyUserId, oxyUserId),
              eq(engagementOutbox.payloadPostOwnerOxyUserId, oxyUserId),
            ),
          ),
      },
      {
        // The member arrays became junction tables, so "owner or member" is a
        // union of two probes rather than one `$or` on a document.
        name: 'account_lists owner/member',
        hasReference: async () =>
          (await anyRow(
            accountLists,
            accountLists.id,
            eq(accountLists.ownerOxyUserId, oxyUserId),
          )) ||
          anyRow(
            accountListMembers,
            accountListMembers.id,
            eq(accountListMembers.oxyUserId, oxyUserId),
          ),
      },
      {
        name: 'custom_feeds owner/member',
        hasReference: async () =>
          (await anyRow(customFeeds, customFeeds.id, eq(customFeeds.ownerOxyUserId, oxyUserId))) ||
          anyRow(
            customFeedMembers,
            customFeedMembers.id,
            eq(customFeedMembers.oxyUserId, oxyUserId),
          ),
      },
      {
        name: 'starter_packs owner/member/used_by',
        hasReference: async () =>
          (await anyRow(
            starterPacks,
            starterPacks.id,
            eq(starterPacks.ownerOxyUserId, oxyUserId),
          )) ||
          (await anyRow(
            starterPackMembers,
            starterPackMembers.id,
            eq(starterPackMembers.oxyUserId, oxyUserId),
          )) ||
          anyRow(starterPackUses, starterPackUses.id, eq(starterPackUses.oxyUserId, oxyUserId)),
      },
      {
        name: 'feed_generators.created_by',
        hasReference: () =>
          anyRow(feedGenerators, feedGenerators.id, eq(feedGenerators.createdBy, oxyUserId)),
      },
      {
        name: 'labelers.creator_id',
        hasReference: () => anyRow(labelers, labelers.id, eq(labelers.creatorId, oxyUserId)),
      },
      {
        name: 'content_labels created_by/target_id(user)',
        hasReference: () =>
          anyRow(
            contentLabels,
            contentLabels.id,
            or(
              eq(contentLabels.createdBy, oxyUserId),
              and(eq(contentLabels.targetType, 'user'), eq(contentLabels.targetId, oxyUserId)),
            ),
          ),
      },
      {
        name: 'federation_delivery_queue.sender_oxy_user_id',
        hasReference: () => hasDeliveriesFromSender(oxyUserId),
      },
      {
        name: 'endorsement_outbox pending owner/member',
        hasReference: () =>
          anyRow(
            endorsementOutbox,
            endorsementOutbox.id,
            or(
              eq(endorsementOutbox.pendingRemoveOwnerId, oxyUserId),
              arrayContains(endorsementOutbox.pendingRemoveMemberIds, [oxyUserId]),
            ),
          ),
      },
      {
        // `preferredAuthors` became a child table; the three negative-signal
        // arrays stayed `text[]`, so they are containment tests (`@>`), not
        // equality — an `eq` against an array column matches nothing at all.
        name: 'user_behaviors references from another viewer',
        hasReference: () =>
          anyRow(
            userBehaviors,
            userBehaviors.id,
            and(
              ne(userBehaviors.oxyUserId, oxyUserId),
              or(
                exists(
                  getDb()
                    .select({ one: sql`1` })
                    .from(userBehaviorAuthors)
                    .where(
                      and(
                        eq(userBehaviorAuthors.behaviorId, userBehaviors.id),
                        eq(userBehaviorAuthors.authorId, oxyUserId),
                      ),
                    ),
                ),
                arrayContains(userBehaviors.hiddenAuthors, [oxyUserId]),
                arrayContains(userBehaviors.mutedAuthors, [oxyUserId]),
                arrayContains(userBehaviors.blockedAuthors, [oxyUserId]),
              ),
            ),
          ),
      },
      {
        name: 'posts non-owner authorship/federation.actor_uri',
        hasReference: () =>
          postExists(
            and(
              ne(posts.oxyUserId, oxyUserId),
              or(
                // The authorship AUTHORITY is a child table, so "someone else's
                // post lists this user as a collaborator" is an EXISTS over it —
                // not a dotted path on the post row.
                sql`exists (
                  select 1 from ${postAuthorships}
                  where ${postAuthorships.postId} = ${posts.id}
                    and ${postAuthorships.oxyUserId} = ${oxyUserId}
                )`,
                eq(posts.federationActorUri, actorUri),
              ),
            ),
          ),
      },
      {
        name: 'federated_follows.local_user_id',
        hasReference: () => existsFollow({ localUserId: oxyUserId }),
      },
      {
        /**
         * The writer behind a channel post, which is the ONE reference to a
         * person deliberately outside `authorship[]` — putting them in it would
         * both end the channel's anonymity and put the post back on their own
         * profile. That same choice puts the column outside every authorship
         * matcher and, until this probe, outside every guard: the gone-actor
         * cascade removes posts by owner and by authorship, so a channel post
         * written by this actor survives it holding their id.
         */
        name: 'posts.written_by_oxy_user_id',
        hasReference: () => anyRow(posts, posts.id, eq(posts.writtenByOxyUserId, oxyUserId)),
      },
      {
        name: 'lanes.owner_id',
        hasReference: () => anyRow(lanes, lanes.id, eq(lanes.ownerId, oxyUserId)),
      },
      {
        name: 'lane_mutes.viewer/lane_owner',
        hasReference: () =>
          anyRow(
            laneMutes,
            laneMutes.id,
            or(
              eq(laneMutes.viewerOxyUserId, oxyUserId),
              eq(laneMutes.laneOwnerOxyUserId, oxyUserId),
            ),
          ),
      },
      {
        name: 'mcp_connections.oxy_user_id/active_oxy_user_id',
        hasReference: () =>
          anyRow(
            mcpConnections,
            mcpConnections.id,
            or(
              eq(mcpConnections.oxyUserId, oxyUserId),
              eq(mcpConnections.activeOxyUserId, oxyUserId),
            ),
          ),
      },
      {
        /**
         * `subject_id` holds whichever id the case was about, so it names this
         * actor for an `identity.profile` subject. Kept as a BLOCKER rather than
         * something a cascade may remove: it is the record that an enforcement
         * action was carried out, and its `decisionId + revision + action`
         * uniqueness is what makes a later correction idempotent.
         */
        name: 'moderation_enforcements.subject_id',
        hasReference: () =>
          anyRow(
            moderationEnforcements,
            moderationEnforcements.id,
            eq(moderationEnforcements.subjectId, oxyUserId),
          ),
      },
      {
        /**
         * Another viewer's settings naming this actor. Scoped to OTHER rows for
         * the same reason `UserBehavior references from another viewer` is: the
         * actor's own settings row is covered by `user_settings.oxy_user_id`
         * below, which the gone-actor cascade removes, while a stranger's row
         * survives it holding the id.
         */
        name: 'user_settings privacy references from another viewer',
        hasReference: () =>
          anyRow(
            userSettings,
            userSettings.id,
            and(
              ne(userSettings.oxyUserId, oxyUserId),
              or(
                arrayContains(userSettings.privacyRestrictedUsers, [oxyUserId]),
                arrayContains(userSettings.privacySubscribedLabelers, [oxyUserId]),
              ),
            ),
          ),
      },
    );
  } else {
    probes.push({
      name: 'posts.federation_actor_uri without linked Oxy identity',
      hasReference: () => postExists(eq(posts.federationActorUri, actorUri)),
    });
  }

  if (includeReferencesRemovedByGoneActorCascade) {
    return probes;
  }

  probes.push({
    name: 'federated_follows.remote_actor_uri',
    hasReference: () => existsFollow({ remoteActorUri: actorUri }),
  });

  if (oxyUserId) {
    probes.push(
      {
        name: 'posts owner/authorship/mentions',
        hasReference: () =>
          postExists(
            or(
              eq(posts.oxyUserId, oxyUserId),
              sql`exists (
                select 1 from ${postAuthorships}
                where ${postAuthorships.postId} = ${posts.id}
                  and ${postAuthorships.oxyUserId} = ${oxyUserId}
              )`,
              sql`exists (
                select 1 from ${postMentions}
                where ${postMentions.postId} = ${posts.id}
                  and ${postMentions.oxyUserId} = ${oxyUserId}
              )`,
            ),
          ),
      },
      {
        name: 'likes.user_id',
        hasReference: () => anyRow(likes, likes.id, eq(likes.userId, oxyUserId)),
      },
      {
        name: 'entity_follows.user_id',
        hasReference: () =>
          anyRow(entityFollows, entityFollows.id, eq(entityFollows.userId, oxyUserId)),
      },
      {
        name: 'notifications recipient/actor',
        hasReference: () =>
          anyRow(
            notifications,
            notifications.id,
            or(eq(notifications.recipientId, oxyUserId), eq(notifications.actorId, oxyUserId)),
          ),
      },
      {
        name: 'user_settings.oxy_user_id',
        hasReference: () =>
          anyRow(userSettings, userSettings.id, eq(userSettings.oxyUserId, oxyUserId)),
      },
      {
        name: 'user_behaviors.oxy_user_id',
        hasReference: () =>
          anyRow(userBehaviors, userBehaviors.id, eq(userBehaviors.oxyUserId, oxyUserId)),
      },
      {
        name: 'user_feed_preferences.oxy_user_id',
        hasReference: () =>
          anyRow(
            userFeedPreferences,
            userFeedPreferences.id,
            eq(userFeedPreferences.oxyUserId, oxyUserId),
          ),
      },
      {
        name: 'author_follower_snapshots.oxy_user_id',
        hasReference: () =>
          anyRow(
            authorFollowerSnapshots,
            authorFollowerSnapshots.id,
            eq(authorFollowerSnapshots.oxyUserId, oxyUserId),
          ),
      },
      {
        name: 'account_follower_daily.oxy_user_id',
        hasReference: () =>
          anyRow(
            accountFollowerDaily,
            accountFollowerDaily.id,
            eq(accountFollowerDaily.oxyUserId, oxyUserId),
          ),
      },
      {
        name: 'account_activity_daily.oxy_user_id',
        hasReference: () =>
          anyRow(
            accountActivityDaily,
            accountActivityDaily.oxyUserId,
            eq(accountActivityDaily.oxyUserId, oxyUserId),
          ),
      },
      {
        name: 'account_activity_rollup_accounts.oxy_user_id',
        hasReference: () =>
          anyRow(
            accountActivityRollupAccounts,
            accountActivityRollupAccounts.oxyUserId,
            eq(accountActivityRollupAccounts.oxyUserId, oxyUserId),
          ),
      },
      {
        name: 'actor_key_pairs.oxy_user_id',
        hasReference: () => hasActorKeyPair(oxyUserId),
      },
    );
  }

  return probes;
}

/**
 * Prove that deleting a FederatedActor anchor cannot strand a known Mention
 * reference. The gone-actor purge may acknowledge only the references its
 * awaited cascade actually removes; own-domain anchor cleanup acknowledges none.
 */
export async function assertActorSafeToDelete(
  context: string,
  target: ActorDeletionTarget,
  options: { allowGoneActorCascade?: boolean } = {},
): Promise<void> {
  const blockers = await collectReferenceBlockers(
    actorReferenceProbes(target, options.allowGoneActorCascade === true),
  );
  assertNoDeletionBlockers(context, blockers);
}

/**
 * Every reference the ANCHOR check probes — the third of the three unions in
 * this file, and the last to get one.
 *
 * `POST_REFERENCE_PROBE_NAMES` and `ACTOR_REFERENCE_PROBE_NAMES` have had this
 * protection for a while; the anchor path built its two probes inline, untyped,
 * so a deleted probe compiled cleanly and nothing enumerated what it claimed.
 * Two probes is small, and the exposure is the same class one function over: a
 * gate that silently stops checking something is worse than an absent one,
 * because the operator believes it ran.
 *
 * **The two unions OVERLAP, and the overlap is correct — measured, because the
 * obvious guess is wrong.** A first version of this pinned them as disjoint and
 * the assertion failed immediately: `federated_follows.remote_actor_uri` is
 * declared and BUILT in both, which is right, because a uri-keyed reference
 * dangles whether the identity survives or not, so both checks must prove it
 * absent. What is anchor-ONLY is `posts.federation_actor_uri`.
 *
 * That asymmetry is the reason this union exists rather than being folded into
 * `ACTOR_REFERENCE_PROBE_NAMES`: a first version of THAT union declared
 * `posts.federation_actor_uri`, and its set-equality test rejected it within a
 * minute as a declared name nothing builds. Widening it to cover the anchor path
 * would type the wrong thing. No test pins the disjointness, deliberately —
 * there is none to pin, and the equality tests on each union already catch a
 * name declared in the wrong one.
 */
export const ACTOR_ANCHOR_PROBE_NAMES = [
  'posts.federation_actor_uri',
  'federated_follows.remote_actor_uri',
] as const;

export type ActorAnchorProbeName = (typeof ACTOR_ANCHOR_PROBE_NAMES)[number];

/** A {@link ReferenceProbe} whose name is a declared anchor reference. */
export type ActorAnchorProbe = ReferenceProbe & { name: ActorAnchorProbeName };

/**
 * What the anchor check is deleting: the row, identified by its uri.
 *
 * Deliberately NOT `ActorDeletionTarget` — that carries an optional
 * `oxyUserId`, and accepting one here would invite a caller to pass the identity
 * to a check that by construction says nothing about it.
 */
export interface ActorAnchorDeletionTarget {
  actorUri: string;
}

/**
 * The anchor probes, extracted so they can be ENUMERATED rather than only run.
 *
 * ONE call shape, unlike `actorReferenceProbes`, and that is a property of the
 * target rather than an omission: there is no optional field to vary, so every
 * probe is built on every call and a single shape cannot under-report.
 */
export function actorAnchorProbes(target: ActorAnchorDeletionTarget): ActorAnchorProbe[] {
  const { actorUri } = target;
  return [
    {
      name: 'posts.federation_actor_uri',
      hasReference: () => postExists(eq(posts.federationActorUri, actorUri)),
    },
    {
      name: 'federated_follows.remote_actor_uri',
      hasReference: () => existsFollow({ remoteActorUri: actorUri }),
    },
  ];
}

/**
 * Prove that deleting a `FederatedActor` ANCHOR ROW alone cannot strand a
 * reference, for a caller that deliberately RETAINS the actor's Oxy identity.
 *
 * This is a strictly narrower claim than {@link assertActorSafeToDelete}, and the
 * difference is which side of the actor the reference names. Every probe in the
 * full check is keyed on one of two things:
 *  - the actor's Oxy USER id — `bookmarks.user_id`, `mutes.muted_id`, `reports`,
 *    `content_labels`, `user_settings`, and the rest. Those only dangle if the
 *    Oxy `User` is DELETED; while it lives they are ordinary, valid references
 *    and demanding their absence would block a purge that never touches it.
 *  - the actor URI / the anchor row itself. Those dangle the moment the row goes,
 *    whatever happens to the identity — so they are exactly what a
 *    identity-retaining caller must still prove absent.
 *
 * The blocked-domain purge is the caller: it removes a blocked instance's content
 * but makes no claim that the account ceased to exist (unlike the gone-actor
 * purge, which re-verifies a 410 first), so it keeps the identity and only has to
 * clear the uri-keyed references its own cascade removes.
 */
export async function assertActorAnchorSafeToDelete(
  context: string,
  target: ActorAnchorDeletionTarget,
): Promise<void> {
  const blockers = await collectReferenceBlockers(actorAnchorProbes(target));
  assertNoDeletionBlockers(context, blockers);
}
