import { atprotoAccounts } from '../../../db/schema/atproto';
import { membershipReviewAudits } from '../../../db/schema/membershipModeration';
import { accountStorefronts } from '../../../db/schema/commerce';
import { membershipBillingReceipts } from '../../../db/schema/membershipBilling';
import { creatorTipAccounts, tips } from '../../../db/schema/tips';
import {
  postBoostAds,
  postBoostContributions,
  postBoostDecisions,
  postBoostImpressions,
  postPromotionImpressions,
  postPromotions,
} from '../../../db/schema/promotions';
import {
  membershipCommunities,
  communityMemberships,
  membershipContents,
  membershipMedia,
  membershipPollVotes,
  membershipReports,
} from '../../../db/schema/memberships';
import { eventAttendance } from '../../../db/schema/events';
import { storyCloseFriends, storyMutes, storyOverlays } from '../../../db/schema/stories';
import { playlists, watchHistory, watchHistorySettings } from '../../../db/schema/watch';
import { deckWorkspaces } from '../../../db/schema/deck';
import { profileDailyMetrics } from '../../../db/schema/traffic';
/**
 * THE TABLE — the ONE place a manifest step's Postgres shape is written down.
 *
 * Kept in manifest order so the two files diff against each other, and because
 * within a phase the executor runs steps in that order.
 */

import { and, eq, inArray, sql, type SQL } from 'drizzle-orm';
import type { DeletionTargets } from './channelDeletionTargets';
import { getDb } from '../../../db/postgres';
import { qualified } from '@oxy.so/db';
import {
  postAuthorships,
  postMentions,
  postRecentRepliers,
  postRecipients,
} from '../../../db/schema/postContent';
import { articles } from '../../../db/schema/articles';
import { authorPostCounts } from '../../../db/schema/posts';
import { accountQuality, qualitySignals } from '../../../db/schema/quality';
import { polls, pollVotes } from '../../../db/schema/polls';
import { postgates, threadgates } from '../../../db/schema/gates';
import { accountFollowerDaily } from '../../../db/schema/followerHistory';
import {
  accountActivityDaily,
  accountActivityRollupAccounts,
} from '../../../db/schema/accountActivityDaily';
import {
  authorFollowerSnapshots,
  notifications,
  pushTokens,
  trending,
} from '../../../db/schema/discovery';
import {
  bookmarkFolders,
  bookmarks,
  entityFollows,
  likes,
  muteWords,
  mutes,
  pokes,
  postSubscriptions,
} from '../../../db/schema/engagement';
import {
  customFeedMembers,
  customFeeds,
  feedGenerators,
  feedInteractions,
  feedLikes,
  feedReviews,
  userFeedPreferences,
} from '../../../db/schema/feeds';
import {
  accountListMembers,
  accountLists,
  starterPackMembers,
  starterPackUses,
  starterPacks,
} from '../../../db/schema/lists';
import {
  contentLabels,
  labelers,
  moderationEnforcements,
  moderationStatements,
  reports,
} from '../../../db/schema/moderation';
import { endorsementOutbox, engagementOutbox } from '../../../db/schema/outbox';
import { repairFetchFailures } from '../../../db/schema/adminScripts';
import { lanes, laneMutes } from '../../../db/schema/channels';
import {
  actorKeyPairs,
  federatedActors,
  federatedFollows,
  federationDeliveryQueue,
} from '../../../db/schema/federation';
import { mcpAuthCodes, mcpConnections, mcpEffectReceipts } from '../../../db/schema/mcp';
import { userBehaviorAuthors, userBehaviors, userSettings } from '../../../db/schema/userProfile';
import {
  accountEq,
  arrayContainsAccount,
  pullValue,
  type StepBinding,
} from './channelCascadeBinding';
import { countOrDelete, countRows, deleteBatchPosts } from './channelCascadeQueries';
import { postKeysOf } from './channelDeletionTargets';
import {
  removeAccountBookmarks,
  removeAccountLikes,
} from '../../engagement/accountRelationshipRemoval';

/** Likes or bookmarks removed per statement. */
const ENGAGEMENT_BATCH_SIZE = 1_000;

/**
 * The ONE place a manifest step's Postgres shape is written down: which table,
 * which phase, and — where the step is not a plain delete — exactly how.
 *
 * Kept in manifest order so the two files diff against each other, and because
 * within a phase the executor runs steps in that order.
 *
 * A manifest step whose action is `'database'` has NO entry here, on purpose: it
 * is performed by a constraint, and a binding for it would be a query that
 * re-runs the `DELETE`'s own work and could never be shown to have run. A step
 * whose action is `'retain'` has none either — a binding for one would be a query
 * nobody may run.
 */
/** The channel's queued deliveries, the `Delete`s among them spared. */
function undrainedActivities(targets: DeletionTargets): SQL {
  return sql`${federationDeliveryQueue.senderOxyUserId} = ${targets.channelOxyUserId}
    and coalesce(${federationDeliveryQueue.activityJson} ->> 'type', '') <> 'Delete'`;
}

export const STEP_BINDINGS: Readonly<Record<string, StepBinding>> = {
  'account_storefronts.oxyAccountId|channel-account': {
    phase: 'account',
    table: accountStorefronts,
    where: accountEq(accountStorefronts.oxyAccountId),
  },
  // --- Post references no foreign key can express, DELEGATED ------------------
  // `PostDeletionCascade.cascadePostReferences` is the live delete route's own
  // implementation of these dispositions, and its `POST_REFERENCE_DISPOSITION` is
  // a `Record` over the preflight's probe list — so a reference type added
  // upstream breaks ITS build until somebody decides. A second copy here would
  // destroy that property.
  'notifications.entityId|channel-posts': { delegated: true, leg: 'notifications.entity_id' },
  'content_labels.targetId|channel-posts': {
    delegated: true,
    leg: 'content_labels.target_id(post)',
  },
  'postgates.postId|channel-posts': { delegated: true, leg: 'postgates.post_id/post_uri' },
  'postgates.postUri|channel-post-uris': { delegated: true, leg: 'postgates.post_id/post_uri' },
  'threadgates.postId|channel-posts': { delegated: true, leg: 'threadgates.post_id/post_uri' },
  'threadgates.postUri|channel-post-uris': {
    delegated: true,
    leg: 'threadgates.post_id/post_uri',
  },
  'feed_interactions.postUri|channel-post-uris': {
    delegated: true,
    leg: 'feed_interactions.post_uri',
  },

  // --- Post references executed by the batch loop -----------------------------
  // Scoped to the batch's captured id set, so they cannot be ordinary phase steps
  // — the ids only exist inside the loop, and only until the `DELETE`.
  'moderation_enforcements.subjectId|channel-posts': {
    inBatch: true,
    run: (batch, dryRun) =>
      countOrDelete(
        moderationEnforcements,
        sql`${eq(moderationEnforcements.subjectType, 'post')} and ${inArray(
          moderationEnforcements.subjectId,
          batch.rows.map((row) => row.id),
        )}`,
        dryRun,
      ),
  },
  'moderation_statements.subjectId|channel-posts': {
    inBatch: true,
    run: (batch, dryRun) =>
      countOrDelete(
        moderationStatements,
        sql`${inArray(moderationStatements.subjectType, ['post', 'comment'])} and ${inArray(
          moderationStatements.subjectId,
          batch.rows.map((row) => row.id),
        )}`,
        dryRun,
      ),
  },
  'repair_fetch_failures.postId|channel-posts': {
    inBatch: true,
    run: (batch, dryRun) =>
      countOrDelete(
        repairFetchFailures,
        inArray(
          repairFetchFailures.postId,
          batch.rows.map((row) => row.id),
        ),
        dryRun,
      ),
  },
  // Somebody else's postgate listing a doomed post among its detached quotes: the
  // row is theirs and stays, only the entry goes. NOT delegated — the delegate
  // deletes the postgate rows that BELONG to a doomed post, which is a different
  // question from an entry naming one inside a stranger's row.
  'postgates.detachedQuoteUris|channel-post-uris': {
    inBatch: true,
    run: async (batch, dryRun) => {
      const keys = postKeysOf(batch.rows);
      const where = sql`${postgates.detachedQuoteUris} && ${sql.param(keys)}::text[]`;
      if (dryRun) return countRows(postgates, where);
      const changed = await getDb()
        .update(postgates)
        .set({
          detachedQuoteUris: sql`(select coalesce(array_agg(elem), '{}'::text[]) from unnest(${qualified(postgates.detachedQuoteUris)}) as elem where elem <> all(${sql.param(keys)}::text[]))`,
        })
        .where(where)
        .returning({ id: postgates.id });
      return changed.length;
    },
  },

  // --- The channel's own posts -----------------------------------------------
  // Both are performed by the batch loop's own `DELETE`, which is what fires every
  // `ON DELETE CASCADE` above it. `writtenByOxyUserId` is counted BEFORE that
  // statement, because afterwards there is nothing left to count — and the number
  // means something on its own: how many of the channel's posts had a human behind
  // them. It is never used to reattribute one.
  'posts.oxyUserId|channel-account': {
    inBatch: true,
    run: (batch, dryRun) => deleteBatchPosts(batch, dryRun),
  },
  'posts.writtenByOxyUserId|channel-posts': {
    inBatch: true,
    run: (batch) =>
      Promise.resolve(batch.channelPosts.filter((row) => row.writtenByOxyUserId != null).length),
  },
  'post_authorships.oxyUserId|channel-account': {
    phase: 'account',
    table: postAuthorships,
    where: accountEq(postAuthorships.oxyUserId),
  },
  'post_mentions.oxyUserId|channel-account': {
    phase: 'account',
    table: postMentions,
    where: accountEq(postMentions.oxyUserId),
  },
  'post_recipients.oxyUserId|channel-account': {
    phase: 'account',
    table: postRecipients,
    where: accountEq(postRecipients.oxyUserId),
  },

  // --- Lanes -----------------------------------------------------------------
  // The lanes go LAST in their phase, so the mutes keyed on the publisher have
  // already been swept by the time the row that cascades the rest disappears.
  'lanes.ownerId|channel-account': {
    phase: 'lanes',
    order: 1,
    table: lanes,
    where: accountEq(lanes.ownerId),
  },
  'lane_mutes.laneOwnerOxyUserId|channel-account': {
    phase: 'lanes',
    order: 0,
    table: laneMutes,
    where: accountEq(laneMutes.laneOwnerOxyUserId),
  },
  'lane_mutes.viewerOxyUserId|channel-account': {
    phase: 'lanes',
    order: 0,
    table: laneMutes,
    where: accountEq(laneMutes.viewerOxyUserId),
  },

  // --- Federation ------------------------------------------------------------
  'federation_delivery_queue.senderOxyUserId|channel-account': {
    phase: 'federation-drain',
    table: federationDeliveryQueue,
    // A re-run must not cancel the Deletes an earlier attempt queued.
    where: undrainedActivities,
  },
  'federated_follows.localUserId|channel-account': {
    phase: 'account',
    table: federatedFollows,
    where: accountEq(federatedFollows.localUserId),
  },
  'atproto_accounts.oxyUserId|channel-account': {
    phase: 'account',
    table: atprotoAccounts,
    where: accountEq(atprotoAccounts.oxyUserId),
  },
  'actor_key_pairs.oxyUserId|channel-account': {
    phase: 'account',
    table: actorKeyPairs,
    where: accountEq(actorKeyPairs.oxyUserId),
  },
  'federated_actors.oxyUserId|channel-account': {
    phase: 'account',
    table: federatedActors,
    where: accountEq(federatedActors.oxyUserId),
  },

  // --- Rows keyed on the channel ACCOUNT -------------------------------------
  'event_attendance.oxyUserId|channel-account': {
    phase: 'account',
    table: eventAttendance,
    where: accountEq(eventAttendance.oxyUserId),
  },
  'notifications.entityId|channel-account': {
    phase: 'account',
    table: notifications,
    where: (targets) =>
      and(
        eq(notifications.entityType, 'profile'),
        eq(notifications.entityId, targets.channelOxyUserId),
      ),
  },
  'notifications.recipientId|channel-account': {
    phase: 'account',
    table: notifications,
    where: accountEq(notifications.recipientId),
  },
  'notifications.actorId|channel-account': {
    phase: 'account',
    table: notifications,
    where: accountEq(notifications.actorId),
  },
  'content_labels.targetId|channel-account': {
    phase: 'account',
    table: contentLabels,
    where: (targets) =>
      and(
        eq(contentLabels.targetType, 'user'),
        eq(contentLabels.targetId, targets.channelOxyUserId),
      ),
  },
  'content_labels.createdBy|channel-account': {
    phase: 'account',
    table: contentLabels,
    where: accountEq(contentLabels.createdBy),
  },
  'moderation_statements.subjectOxyUserId|channel-account': {
    phase: 'account',
    table: moderationStatements,
    where: accountEq(moderationStatements.subjectOxyUserId),
  },
  'reports.reporter|channel-account': {
    phase: 'account',
    table: reports,
    where: accountEq(reports.reporter),
  },
  'profile_daily_metrics.oxyUserId|channel-account': {
    phase: 'account',
    table: profileDailyMetrics,
    where: accountEq(profileDailyMetrics.oxyUserId),
  },
  'deck_workspaces.oxyUserId|channel-account': {
    phase: 'account',
    table: deckWorkspaces,
    where: accountEq(deckWorkspaces.oxyUserId),
  },
  'user_settings.oxyUserId|channel-account': {
    phase: 'account',
    table: userSettings,
    where: accountEq(userSettings.oxyUserId),
  },
  // Another person's privacy settings naming the channel; their row is theirs so
  // only the entry goes.
  'user_settings.privacyRestrictedUsers|channel-account': {
    phase: 'account',
    table: userSettings,
    where: arrayContainsAccount(userSettings.privacyRestrictedUsers),
    update: async (targets, where) =>
      (
        await getDb()
          .update(userSettings)
          .set({ privacyRestrictedUsers: pullValue(userSettings.privacyRestrictedUsers, targets) })
          .where(where)
          .returning({ id: userSettings.id })
      ).length,
  },
  'account_quality.oxyUserId|channel-account': {
    phase: 'account',
    table: accountQuality,
    where: accountEq(accountQuality.oxyUserId),
  },
  'quality_signals.subjectOxyUserId|channel-account': {
    phase: 'account',
    table: qualitySignals,
    where: accountEq(qualitySignals.subjectOxyUserId),
  },
  'quality_signals.actorOxyUserId|channel-account': {
    phase: 'account',
    table: qualitySignals,
    where: accountEq(qualitySignals.actorOxyUserId),
  },
  'author_post_counts.oxyUserId|channel-account': {
    phase: 'account',
    table: authorPostCounts,
    where: accountEq(authorPostCounts.oxyUserId),
  },
  'account_follower_daily.oxyUserId|channel-account': {
    phase: 'account',
    table: accountFollowerDaily,
    where: accountEq(accountFollowerDaily.oxyUserId),
  },
  'account_activity_daily.oxyUserId|channel-account': {
    phase: 'account',
    table: accountActivityDaily,
    where: accountEq(accountActivityDaily.oxyUserId),
  },
  'account_activity_rollup_accounts.oxyUserId|channel-account': {
    phase: 'account',
    table: accountActivityRollupAccounts,
    where: accountEq(accountActivityRollupAccounts.oxyUserId),
  },
  'author_follower_snapshots.oxyUserId|channel-account': {
    phase: 'account',
    table: authorFollowerSnapshots,
    where: accountEq(authorFollowerSnapshots.oxyUserId),
  },
  'engagement_outbox.payloadActorOxyUserId|channel-account': {
    phase: 'account',
    table: engagementOutbox,
    where: accountEq(engagementOutbox.payloadActorOxyUserId),
  },
  'engagement_outbox.payloadPostOwnerOxyUserId|channel-account': {
    phase: 'account',
    table: engagementOutbox,
    where: accountEq(engagementOutbox.payloadPostOwnerOxyUserId),
  },
  'user_behaviors.oxyUserId|channel-account': {
    phase: 'account',
    table: userBehaviors,
    where: accountEq(userBehaviors.oxyUserId),
  },
  'user_behavior_authors.authorId|channel-account': {
    phase: 'account',
    table: userBehaviorAuthors,
    where: accountEq(userBehaviorAuthors.authorId),
  },
  'user_behaviors.hiddenAuthors|channel-account': {
    phase: 'account',
    table: userBehaviors,
    where: arrayContainsAccount(userBehaviors.hiddenAuthors),
    update: async (targets, where) =>
      (
        await getDb()
          .update(userBehaviors)
          .set({ hiddenAuthors: pullValue(userBehaviors.hiddenAuthors, targets) })
          .where(where)
          .returning({ id: userBehaviors.id })
      ).length,
  },
  'user_behaviors.mutedAuthors|channel-account': {
    phase: 'account',
    table: userBehaviors,
    where: arrayContainsAccount(userBehaviors.mutedAuthors),
    update: async (targets, where) =>
      (
        await getDb()
          .update(userBehaviors)
          .set({ mutedAuthors: pullValue(userBehaviors.mutedAuthors, targets) })
          .where(where)
          .returning({ id: userBehaviors.id })
      ).length,
  },
  'user_behaviors.blockedAuthors|channel-account': {
    phase: 'account',
    table: userBehaviors,
    where: arrayContainsAccount(userBehaviors.blockedAuthors),
    update: async (targets, where) =>
      (
        await getDb()
          .update(userBehaviors)
          .set({ blockedAuthors: pullValue(userBehaviors.blockedAuthors, targets) })
          .where(where)
          .returning({ id: userBehaviors.id })
      ).length,
  },
  'user_feed_preferences.oxyUserId|channel-account': {
    phase: 'account',
    table: userFeedPreferences,
    where: accountEq(userFeedPreferences.oxyUserId),
  },
  'mutes.mutedId|channel-account': {
    phase: 'account',
    table: mutes,
    where: accountEq(mutes.mutedId),
  },
  'mutes.userId|channel-account': {
    phase: 'account',
    table: mutes,
    where: accountEq(mutes.userId),
  },
  'story_mutes.mutedId|channel-account': {
    phase: 'account',
    table: storyMutes,
    where: accountEq(storyMutes.mutedId),
  },
  'story_close_friends.memberOxyUserId|channel-account': {
    phase: 'account',
    table: storyCloseFriends,
    where: accountEq(storyCloseFriends.memberOxyUserId),
  },
  'story_overlays.mentionedOxyUserId|channel-account': {
    phase: 'account',
    table: storyOverlays,
    where: accountEq(storyOverlays.mentionedOxyUserId),
  },
  'mute_words.userId|channel-account': {
    phase: 'account',
    table: muteWords,
    where: accountEq(muteWords.userId),
  },
  // The row and the counter it is counted on, in one statement.
  'likes.userId|channel-account': {
    phase: 'account',
    table: likes,
    where: accountEq(likes.userId),
    update: (targets) => removeAccountLikes(targets.channelOxyUserId, ENGAGEMENT_BATCH_SIZE),
  },
  'bookmarks.userId|channel-account': {
    phase: 'account',
    table: bookmarks,
    where: accountEq(bookmarks.userId),
    update: (targets) => removeAccountBookmarks(targets.channelOxyUserId, ENGAGEMENT_BATCH_SIZE),
  },
  'watch_history.oxyUserId|channel-account': {
    phase: 'account',
    table: watchHistory,
    where: accountEq(watchHistory.oxyUserId),
  },
  'watch_history_settings.oxyUserId|channel-account': {
    phase: 'account',
    table: watchHistorySettings,
    where: accountEq(watchHistorySettings.oxyUserId),
  },
  'playlists.ownerOxyUserId|channel-account': {
    phase: 'account',
    table: playlists,
    where: accountEq(playlists.ownerOxyUserId),
  },
  'bookmark_folders.userId|channel-account': {
    phase: 'account',
    table: bookmarkFolders,
    where: accountEq(bookmarkFolders.userId),
  },
  'post_subscriptions.subscriberId|channel-account': {
    phase: 'account',
    table: postSubscriptions,
    where: accountEq(postSubscriptions.subscriberId),
  },
  'post_subscriptions.authorId|channel-account': {
    phase: 'account',
    table: postSubscriptions,
    where: accountEq(postSubscriptions.authorId),
  },
  'post_recent_repliers.oxyUserId|channel-account': {
    phase: 'account',
    table: postRecentRepliers,
    where: accountEq(postRecentRepliers.oxyUserId),
  },
  'entity_follows.userId|channel-account': {
    phase: 'account',
    table: entityFollows,
    where: accountEq(entityFollows.userId),
  },
  'feed_interactions.userId|channel-account': {
    phase: 'account',
    table: feedInteractions,
    where: accountEq(feedInteractions.userId),
  },
  'feed_likes.userId|channel-account': {
    phase: 'account',
    table: feedLikes,
    where: accountEq(feedLikes.userId),
  },
  'feed_reviews.reviewerId|channel-account': {
    phase: 'account',
    table: feedReviews,
    where: accountEq(feedReviews.reviewerId),
  },
  'feed_generators.createdBy|channel-account': {
    phase: 'account',
    table: feedGenerators,
    where: accountEq(feedGenerators.createdBy),
  },
  'labelers.creatorId|channel-account': {
    phase: 'account',
    table: labelers,
    where: accountEq(labelers.creatorId),
  },
  'pokes.pokerId|channel-account': {
    phase: 'account',
    table: pokes,
    where: accountEq(pokes.pokerId),
  },
  'pokes.pokedId|channel-account': {
    phase: 'account',
    table: pokes,
    where: accountEq(pokes.pokedId),
  },
  'push_tokens.userId|channel-account': {
    phase: 'account',
    table: pushTokens,
    where: accountEq(pushTokens.userId),
  },
  'polls.createdBy|channel-account': {
    phase: 'account',
    table: polls,
    where: accountEq(polls.createdBy),
  },
  'poll_votes.userId|channel-account': {
    phase: 'account',
    table: pollVotes,
    where: accountEq(pollVotes.userId),
  },
  'articles.createdBy|channel-account': {
    phase: 'account',
    table: articles,
    where: accountEq(articles.createdBy),
  },
  'postgates.createdBy|channel-account': {
    phase: 'account',
    table: postgates,
    where: accountEq(postgates.createdBy),
  },
  'threadgates.createdBy|channel-account': {
    phase: 'account',
    table: threadgates,
    where: accountEq(threadgates.createdBy),
  },
  'membership_review_audits.operatorOxyUserId|channel-account': {
    phase: 'account',
    table: membershipReviewAudits,
    where: accountEq(membershipReviewAudits.operatorOxyUserId),
    update: async (_targets, where) =>
      (
        await getDb()
          .update(membershipReviewAudits)
          .set({ operatorOxyUserId: null })
          .where(where)
          .returning({ id: membershipReviewAudits.id })
      ).length,
  },
  'membership_billing_receipts.payerOxyUserId|channel-account': {
    phase: 'account',
    table: membershipBillingReceipts,
    where: accountEq(membershipBillingReceipts.payerOxyUserId),
  },
  'creator_tip_accounts.oxyUserId|channel-account': {
    phase: 'account',
    table: creatorTipAccounts,
    where: accountEq(creatorTipAccounts.oxyUserId),
  },
  'tips.tipperOxyUserId|channel-account': {
    phase: 'account',
    table: tips,
    where: accountEq(tips.tipperOxyUserId),
  },
  'tips.creatorOxyUserId|channel-account': {
    phase: 'account',
    table: tips,
    where: accountEq(tips.creatorOxyUserId),
  },
  'post_promotions.authorOxyUserId|channel-account': {
    phase: 'account',
    table: postPromotions,
    where: accountEq(postPromotions.authorOxyUserId),
  },
  'post_promotion_impressions.viewerOxyUserId|channel-account': {
    phase: 'account',
    table: postPromotionImpressions,
    where: accountEq(postPromotionImpressions.viewerOxyUserId),
  },
  'post_boost_contributions.contributorOxyUserId|channel-account': {
    phase: 'account',
    table: postBoostContributions,
    where: accountEq(postBoostContributions.contributorOxyUserId),
  },
  'post_boost_ads.authorOxyUserId|channel-account': {
    phase: 'account',
    table: postBoostAds,
    where: accountEq(postBoostAds.authorOxyUserId),
    update: async (_targets, where) =>
      (
        await getDb()
          .update(postBoostAds)
          .set({ authorOxyUserId: null })
          .where(where)
          .returning({ id: postBoostAds.id })
      ).length,
  },
  'post_boost_ads.payerOxyUserId|channel-account': {
    phase: 'account',
    table: postBoostAds,
    where: accountEq(postBoostAds.payerOxyUserId),
    update: async (_targets, where) =>
      (
        await getDb()
          .update(postBoostAds)
          .set({ payerOxyUserId: null })
          .where(where)
          .returning({ id: postBoostAds.id })
      ).length,
  },
  'post_boost_contributions.authorOxyUserId|channel-account': {
    phase: 'account',
    table: postBoostContributions,
    where: accountEq(postBoostContributions.authorOxyUserId),
    update: async (_targets, where) =>
      (
        await getDb()
          .update(postBoostContributions)
          .set({ authorOxyUserId: null })
          .where(where)
          .returning({ id: postBoostContributions.id })
      ).length,
  },
  'post_boost_decisions.requesterOxyUserId|channel-account': {
    phase: 'account',
    table: postBoostDecisions,
    where: accountEq(postBoostDecisions.requesterOxyUserId),
    update: async (_targets, where) =>
      (
        await getDb()
          .update(postBoostDecisions)
          .set({ requesterOxyUserId: null })
          .where(where)
          .returning({ id: postBoostDecisions.id })
      ).length,
  },
  'post_boost_impressions.viewerOxyUserId|channel-account': {
    phase: 'account',
    table: postBoostImpressions,
    where: accountEq(postBoostImpressions.viewerOxyUserId),
  },
  'membership_communities.ownerOxyUserId|channel-account': {
    phase: 'account',
    table: membershipCommunities,
    where: accountEq(membershipCommunities.ownerOxyUserId),
  },
  'community_memberships.memberOxyUserId|channel-account': {
    phase: 'account',
    table: communityMemberships,
    where: accountEq(communityMemberships.memberOxyUserId),
  },
  'membership_contents.authorOxyUserId|channel-account': {
    phase: 'account',
    table: membershipContents,
    where: accountEq(membershipContents.authorOxyUserId),
  },
  'membership_media.ownerOxyUserId|channel-account': {
    phase: 'account',
    table: membershipMedia,
    where: accountEq(membershipMedia.ownerOxyUserId),
  },
  'membership_poll_votes.voterOxyUserId|channel-account': {
    phase: 'account',
    table: membershipPollVotes,
    where: accountEq(membershipPollVotes.voterOxyUserId),
  },
  'membership_reports.reporterOxyUserId|channel-account': {
    phase: 'account',
    table: membershipReports,
    where: accountEq(membershipReports.reporterOxyUserId),
  },
  'account_lists.ownerOxyUserId|channel-account': {
    phase: 'account',
    table: accountLists,
    where: accountEq(accountLists.ownerOxyUserId),
  },
  'account_list_members.oxyUserId|channel-account': {
    phase: 'account',
    table: accountListMembers,
    where: accountEq(accountListMembers.oxyUserId),
  },
  'custom_feeds.ownerOxyUserId|channel-account': {
    phase: 'account',
    table: customFeeds,
    where: accountEq(customFeeds.ownerOxyUserId),
  },
  'custom_feed_members.oxyUserId|channel-account': {
    phase: 'account',
    table: customFeedMembers,
    where: accountEq(customFeedMembers.oxyUserId),
  },
  'starter_packs.ownerOxyUserId|channel-account': {
    phase: 'account',
    table: starterPacks,
    where: accountEq(starterPacks.ownerOxyUserId),
  },
  'starter_pack_members.oxyUserId|channel-account': {
    phase: 'account',
    table: starterPackMembers,
    where: accountEq(starterPackMembers.oxyUserId),
  },
  'starter_pack_uses.oxyUserId|channel-account': {
    phase: 'account',
    table: starterPackUses,
    where: accountEq(starterPackUses.oxyUserId),
  },
  'endorsement_outbox.pendingRemoveOwnerId|channel-account': {
    phase: 'account',
    table: endorsementOutbox,
    where: accountEq(endorsementOutbox.pendingRemoveOwnerId),
  },
  'endorsement_outbox.pendingRemoveMemberIds|channel-account': {
    phase: 'account',
    table: endorsementOutbox,
    where: arrayContainsAccount(endorsementOutbox.pendingRemoveMemberIds),
    update: async (targets, where) =>
      (
        await getDb()
          .update(endorsementOutbox)
          .set({
            pendingRemoveMemberIds: pullValue(endorsementOutbox.pendingRemoveMemberIds, targets),
          })
          .where(where)
          .returning({ id: endorsementOutbox.id })
      ).length,
  },
  'trending.actorIds|channel-account': {
    phase: 'account',
    table: trending,
    where: arrayContainsAccount(trending.actorIds),
    update: async (targets, where) =>
      (
        await getDb()
          .update(trending)
          .set({ actorIds: pullValue(trending.actorIds, targets) })
          .where(where)
          .returning({ id: trending.id })
      ).length,
  },
  'mcp_connections.oxyUserId|channel-account': {
    phase: 'account',
    table: mcpConnections,
    where: accountEq(mcpConnections.oxyUserId),
  },
  // Somebody else's connector whose ACTIVE account is the channel. Deleting their
  // row would revoke a person's connector over an account they merely switched to,
  // so the pointer is cleared instead (a retired legacy row, kept until the
  // table is dropped).
  'mcp_connections.activeOxyUserId|channel-account': {
    phase: 'account',
    table: mcpConnections,
    where: accountEq(mcpConnections.activeOxyUserId),
    update: async (_targets, where) =>
      (
        await getDb()
          .update(mcpConnections)
          .set({ activeOxyUserId: null })
          .where(where)
          .returning({ id: mcpConnections.id })
      ).length,
  },
  'mcp_auth_codes.oxyUserId|channel-account': {
    phase: 'account',
    table: mcpAuthCodes,
    where: accountEq(mcpAuthCodes.oxyUserId),
  },
  'mcp_effect_receipts.oxyUserId|channel-account': {
    phase: 'account',
    table: mcpEffectReceipts,
    where: accountEq(mcpEffectReceipts.oxyUserId),
  },
};
