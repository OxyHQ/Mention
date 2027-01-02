import { membershipBillingReceipts } from './membershipBilling';
import { creatorTipAccounts, tips } from './tips';
import {
  postBoostAds,
  postBoostContributions,
  postBoostDecisions,
  postBoostImpressions,
  syraRoomLicenses,
} from './promotions';
/**
 * Id-Shaped Columns That Carry No Foreign Key
 *
 * Two lists, one purpose: between them and the real `.references()` constraints,
 * EVERY id-shaped column in this schema is classified — which is what lets
 * `__tests__/foreignKeys.test.ts` fail on a NEW one nobody decided about.
 *
 * `DEFERRED_FOREIGN_KEYS` is the TEMPORARY list: a constraint that is decided
 * but not yet expressible because drizzle cannot write a forward reference. The
 * test turns it into a gate — the moment the parent table appears in the barrel,
 * the run goes red naming every column that must now reference it. An empty
 * ledger is the finish line, and it is empty today because Mention's schema
 * landed in one pass.
 *
 * `ID_COLUMNS_WITHOUT_FOREIGN_KEY` is the PERMANENT counterpart, and in Mention
 * it is long for one structural reason: **there is no `users` table.** Oxy owns
 * identity, Mention reaches it over HTTP, and every `oxy_user_id` /`user_id` /
 * `actor_id` / `owner_oxy_user_id` in this schema is therefore a foreign
 * SERVICE's primary key. None of them can carry a constraint, and pretending
 * otherwise would mean either inventing a shadow `users` table (a cache that can
 * disagree with Oxy) or blocking every write on an HTTP round trip.
 *
 * Rather than enumerate several hundred identical entries, the Oxy-account
 * columns are classified by the PREDICATE below and each remaining entry is
 * listed individually with its own reason.
 */

import type { PgColumn, PgTable, UpdateDeleteAction } from 'drizzle-orm/pg-core';
import { getTableColumns, getTableName } from 'drizzle-orm';
import { sqlColumnName } from '@oxy.so/db';
import { accountErasures } from './accountErasures';
import { appliedModerationDirectives } from './moderationDirectives';
import { repairFetchFailures } from './adminScripts';
import { blockedDomainPurgeRuns, blockedDomainPurges, blocklistProposalRuns } from './blocklist';
import { mcpAuthCodes, mcpConnections, mcpEffectReceipts, mcpRegisteredClients } from './mcp';
import { entityFollows } from './engagement';
import {
  actorKeyPairs,
  federatedActors,
  federatedMediaCache,
  federatedMediaDeletions,
  federatedMediaPosters,
} from './federation';
import { laneMutes, lanes } from './channels';
import { channelMoves } from './channelMoves';
import { gifs } from './discovery';
import { postImports } from './imports';
import { mentionJobApplications, mentionJobs } from './jobs';
import {
  contentLabels,
  moderationEnforcements,
  moderationEvents,
  moderationOutbox,
  moderationStatements,
  moderationReportEvidenceFiles,
  reports,
} from './moderation';
import { customFeedTopics, feedInteractions } from './feeds';
import { federatedFollows } from './federation';
import { notifications, pushTokens, topicStats, trending } from './discovery';
import { postgates, threadgateAllowRules, threadgates } from './gates';
import { endorsementOutbox, engagementOutbox } from './outbox';
import {
  gifCacheFileRetirements,
  oxyFileEvents,
  oxyFileReferenceReconciliations,
  oxyFileReferenceSync,
  oxyFileStates,
  oxyFileCaptions,
} from './oxyFiles';
import {
  postAttachments,
  clarityObservationDeletions,
  postClassificationTopicRefs,
  postLinkPreviews,
  postMedia,
  postVariantAltTexts,
  postVariantMedia,
} from './postContent';
import { postEngagementRanks, posts } from './posts';
import { stories, storyHighlights, storyOverlays } from './stories';
import { postFilms } from './films';
import { membershipMedia } from './memberships';
import { userBehaviorTopics, userSettings, userSettingsLabelActions } from './userProfile';

/** A foreign key that is decided but not yet expressible. */
export interface DeferredForeignKey {
  readonly table: PgTable;
  readonly column: PgColumn;
  /** SQL name of the parent table, e.g. `posts`. */
  readonly parentTable: string;
  /** Column on the parent, e.g. `id`. */
  readonly parentColumn: string;
  /** Decided per relation — never left to default. */
  readonly onDelete: UpdateDeleteAction;
  /** Why that `ON DELETE`, in one line. */
  readonly reason: string;
}

/** An id-shaped column that will never carry a foreign key. */
export interface IdColumnWithoutForeignKey {
  readonly table: PgTable;
  readonly column: PgColumn;
  readonly reason: string;
}

/**
 * Empty, and that is the finish line rather than an oversight: Mention's tables
 * all landed in one pass, so every relation that CAN be a constraint already is
 * one. A new table added ahead of its parent goes here with its `ON DELETE` and
 * reason already decided.
 */
export const DEFERRED_FOREIGN_KEYS: readonly DeferredForeignKey[] = [];

/**
 * The SQL names of columns holding an OXY ACCOUNT id.
 *
 * A column named by any of these is a reference into Oxy's user table, reached
 * over HTTP, and can never carry a local constraint. Listed as a predicate
 * rather than several hundred individual entries because the reason is
 * identical for every one of them and repeating it would bury the entries that
 * have their own.
 */
const OXY_ACCOUNT_COLUMN_NAMES: ReadonlySet<string> = new Set([
  'oxy_account_id',
  'member_oxy_user_id',
  'payer_oxy_user_id',
  'contributor_oxy_user_id',
  'voter_oxy_user_id',
  'reporter_oxy_user_id',
  // Oxy resolves the human behind a foreground application-role session.
  'operator_oxy_user_id',
  'oxy_user_id',
  'user_id',
  'owner_oxy_user_id',
  // The person who wrote a CHANNEL post. An Oxy account id like every other on
  // this list — it is here only because the name is not one the predicate would
  // otherwise recognise, and there is no users table for it to point at.
  'written_by_oxy_user_id',
  // The writer who made a correction to a channel post. The same account id as
  // `written_by_oxy_user_id` above and here for the same reason: the name is not
  // one the predicate would otherwise recognise, and Oxy owns the row it names.
  'corrected_by_oxy_user_id',
  // The community a federated post was published in (`posts`): the Oxy account
  // of an ActivityPub `Group`. The name is not one the predicate would otherwise
  // recognise.
  'community_oxy_user_id',
  // The person a community's moderators banned from posting in it, and the
  // moderator who did (`community_bans`). Oxy account ids, under names the
  // predicate would not otherwise recognise.
  'banned_oxy_user_id',
  'banned_by_oxy_user_id',
  'local_user_id',
  'sender_oxy_user_id',
  'actor_id',
  'author_id',
  'recipient_id',
  'subscriber_id',
  'reviewer_id',
  'reporter',
  'creator_id',
  'created_by',
  'poker_id',
  'poked_id',
  'muted_id',
  'blocked_id',
  'payload_actor_oxy_user_id',
  'payload_post_owner_oxy_user_id',
  'pending_remove_owner_id',
  // The bundle's ACTIVE account, stored on the primary connection row. An
  // Oxy account id like every other name here, so it belongs to the
  // predicate rather than the individually-reasoned list below.
  'active_oxy_user_id',
  // The Oxy organization/project account a job is published under
  // (`mention_jobs`). An Oxy account id like every other name here.
  'employer_oxy_user_id',
  // Who created a job row, for audit only (`mention_jobs`) — never the
  // authority check, which is always re-read live against Oxy membership.
  'author_oxy_user_id',
  // Who submitted a job application (`mention_job_applications`).
  'applicant_oxy_user_id',
  // The employer-account operator an application is assigned to for review
  // (`mention_job_applications`).
  'assigned_to_oxy_user_id',
  // Who was shown a promoted post (`post_promotion_impressions`): the viewer
  // half of the impression ledger. An Oxy account id like every other name here.
  'viewer_oxy_user_id',
  // Whom a quality signal is about, and the person who gave it
  // (`quality_signals`).
  'subject_oxy_user_id',
  'actor_oxy_user_id',
  // The account a story's mention overlay names (`story_overlays`).
  'mentioned_oxy_user_id',
  // The two people of a tip (`tips`): who paid and whose own Peable wallet received.
  'tipper_oxy_user_id',
  'creator_oxy_user_id',
]);

/**
 * True when `column` holds an Oxy account id.
 *
 * Uses `sqlColumnName`, never `column.name`: the latter is the TypeScript
 * PROPERTY name (`oxyUserId`), so a set of snake_case names compared against it
 * would match NOTHING and this predicate would answer `false` for every column
 * while looking perfectly correct.
 */
export function isOxyAccountColumn(column: PgColumn): boolean {
  return OXY_ACCOUNT_COLUMN_NAMES.has(sqlColumnName(column));
}

/**
 * Every id-shaped column that is NOT an Oxy account id and still carries no
 * foreign key. Each has its own reason; none of them is "we forgot".
 *
 * ## The pattern in these reasons: right for the schema, wrong for the domain
 *
 * Referential hygiene has a DEFAULT ANSWER — an id-shaped column should
 * reference the table it names — and three entries below are places that answer
 * is wrong. They arrived within two commits of each other, which is what makes
 * it a pattern rather than three exceptions:
 *
 * - **An identifier from another namespace.** An OAuth `client_id` may name a
 *   STATICALLY CONFIGURED client that has no row in any table
 *   (`mcp/config/mcpClients.ts`), so a key pointing at the dynamically
 *   registered half would refuse every connection made by a configured one. The
 *   constraint would have looked like correct hygiene while denying service.
 * - **A grouping token with no parent row.** A `bundle_id`, a purge `run_id` —
 *   the group IS the set of rows sharing the value, so there is nothing to
 *   reference. `blocked_domain_purges.run_id` additionally must not tie the
 *   state row's lifetime to its history.
 * - **An EVIDENCE row, which must outlive its subject.**
 *   `repair_fetch_failures.post_id` records that a re-fetch failed at a moment.
 *   CASCADE would erase the record of the failure along with the thing it
 *   failed on — precisely backwards for an audit row — and SET NULL cannot
 *   apply to the column that IS the identifier.
 *
 * The third is the one worth carrying forward: **audit and evidence tables are
 * where the default answer is reliably wrong**, because a constraint expresses
 * "this row is about a thing that exists" and an evidence row is about a thing
 * that may not. Ask what the row MEANS before asking what its column looks
 * like.
 */
export const ID_COLUMNS_WITHOUT_FOREIGN_KEY: readonly IdColumnWithoutForeignKey[] = [
  {
    table: appliedModerationDirectives,
    column: appliedModerationDirectives.entityId,
    reason:
      'Polymorphic by `entity_type` (a `posts.id` or an Oxy account id), and an AUDIT row: the record that an ' +
      'order was carried out must outlive the post it was about, so no constraint (the `moderation_enforcements.subject_id` case).',
  },
  {
    table: appliedModerationDirectives,
    column: appliedModerationDirectives.supersedesId,
    reason:
      "The Oxy directive a `restore` reverses. It may never have reached this table (the order predates Mention's cursor), " +
      'so a constraint would refuse the restore that must answer `already`.',
  },
  {
    table: appliedModerationDirectives,
    column: appliedModerationDirectives.statementId,
    reason:
      "Oxy's statement-of-reasons id: a third party's key, held for a later notification mirror.",
  },
  {
    table: channelMoves,
    column: channelMoves.mentionPostId,
    reason:
      'An evidence row that must outlive its post: the moved post is deleted here and the row ' +
      'is the move’s record, what a rollback reads (Allo ADR 0004 §8).',
  },
  {
    table: channelMoves,
    column: channelMoves.alloPostId,
    reason: "An Allo channel message id: Allo's key, in another service's database.",
  },
  {
    table: postBoostAds,
    column: postBoostAds.postId,
    reason: 'Retain the promoted post identifier after deletion for the transparency repository.',
  },
  {
    table: postBoostAds,
    column: postBoostAds.withdrawalId,
    reason: 'A caller-generated billing idempotency key with no local parent.',
  },
  {
    table: postBoostContributions,
    column: postBoostContributions.postId,
    reason: 'The payer can exercise their withdrawal right after post deletion.',
  },
  {
    table: postBoostDecisions,
    column: postBoostDecisions.postId,
    reason: 'Retain paid distribution decisions after post deletion.',
  },
  {
    table: postBoostDecisions,
    column: postBoostDecisions.requesterOxyUserId,
    reason: 'Oxy owns requester identity; account erasure clears this reference.',
  },
  {
    table: postBoostImpressions,
    column: postBoostImpressions.adId,
    reason: 'A delivery reference; reclaim the viewer ledger independently of the ad audit.',
  },
  ...(
    [
      'invoiceId',
      'subscriptionId',
      'merchantId',
      'appId',
      'offerId',
      'providerPriceId',
      'paymentIntentId',
      'providerCustomerId',
    ] as const
  ).map((column) => ({
    table: membershipBillingReceipts,
    column: membershipBillingReceipts[column],
    reason:
      'Peable/Oxy catalogue evidence identity. Its authoritative record lives in the owning service, not a local Mention table.',
  })),
  {
    table: creatorTipAccounts,
    column: creatorTipAccounts.peableAccountId,
    reason: "Peable's connected account for the creator; Peable owns it and it has no table here.",
  },
  {
    table: tips,
    column: tips.peableAccountId,
    reason:
      "Peable's connected account the tip's session names (the creator's, opened by the first tip); Peable owns it and it has no table here.",
  },
  {
    table: tips,
    column: tips.peableSessionId,
    reason: "Peable's Checkout Session for the tip; Peable owns it and it has no table here.",
  },
  {
    table: tips,
    column: tips.peablePaymentIntentId,
    reason: "Peable's payment for the tip; Peable owns it and it has no table here.",
  },
  {
    table: membershipMedia,
    column: membershipMedia.fileId,
    reason: 'Oxy Files owns this verified private file; no local file parent exists.',
  },
  {
    table: oxyFileReferenceSync,
    column: oxyFileReferenceSync.fileId,
    reason:
      'An Oxy file id. Oxy owns files (as for `mention_job_applications.resume_file_id`); there is no files table here.',
  },
  {
    table: oxyFileReferenceSync,
    column: oxyFileReferenceSync.entityId,
    reason:
      'Polymorphic by `entity_type` (a post, a GIF, an Oxy account, a video file, a job ' +
      'application, a report), and a pair must outlive its entity: the removal it owes Oxy ' +
      'is written when the entity is deleted.',
  },
  {
    table: oxyFileReferenceReconciliations,
    column: oxyFileReferenceReconciliations.runId,
    reason: 'Groups the rows of one nightly run; generated by the run, with no runs table.',
  },
  {
    table: oxyFileEvents,
    column: oxyFileEvents.eventId,
    reason: "The id of an Oxy file event — Oxy's key, the dedupe record's primary key.",
  },
  {
    table: oxyFileEvents,
    column: oxyFileEvents.fileId,
    reason:
      'An Oxy file id. Oxy owns files (as for `mention_job_applications.resume_file_id`); there is no files table here.',
  },
  {
    table: oxyFileCaptions,
    column: oxyFileCaptions.fileId,
    reason:
      'An Oxy file id. Oxy owns files (as for `mention_job_applications.resume_file_id`); there is no files table here.',
  },
  {
    table: oxyFileStates,
    column: oxyFileStates.fileId,
    reason:
      'An Oxy file id. Oxy owns files (as for `mention_job_applications.resume_file_id`); there is no files table here.',
  },
  {
    table: oxyFileStates,
    column: oxyFileStates.lastEventId,
    reason:
      'The Oxy event that set the state; `oxy_file_events` expires before a withholding does, ' +
      'so a constraint would delete or block the state with its audit row.',
  },
  {
    table: gifCacheFileRetirements,
    column: gifCacheFileRetirements.oldFileId,
    reason:
      'An Oxy file id. Oxy owns files (as for `mention_job_applications.resume_file_id`); there is no files table here. The old file is being deleted in Oxy.',
  },
  {
    table: gifCacheFileRetirements,
    column: gifCacheFileRetirements.newFileId,
    reason:
      'An Oxy file id. Oxy owns files (as for `mention_job_applications.resume_file_id`); there is no files table here.',
  },
  {
    table: moderationReportEvidenceFiles,
    column: moderationReportEvidenceFiles.sourceFileId,
    reason:
      'An Oxy file id. Oxy owns files (as for `mention_job_applications.resume_file_id`); there is no files table here. Or the remote URL of a federated item never re-hosted.',
  },
  {
    table: moderationReportEvidenceFiles,
    column: moderationReportEvidenceFiles.evidenceFileId,
    reason:
      'An Oxy file id. Oxy owns files (as for `mention_job_applications.resume_file_id`); there is no files table here. The Mention-owned copy sent to CrowdSource.',
  },
  {
    table: accountErasures,
    column: accountErasures.eventId,
    reason:
      'The id of an Oxy account event (the SET `jti`), or `operator:<uuid>` for a hand-run ' +
      "erasure. It names an event on Oxy's side; Mention has no events table to reference.",
  },
  {
    table: lanes,
    column: lanes.ownerId,
    reason:
      'The publisher: an Oxy account id, whether that account is a person or a ' +
      'channel. It USED to be polymorphic — an Oxy account id or a ' +
      '`channels.id`, discriminated by `owner_type` — and it is still ' +
      'unconstrained for the reason every other Oxy account id here is: the ' +
      'accounts live in a service Postgres cannot see, so there is no table to ' +
      'point at.',
  },
  {
    table: laneMutes,
    column: laneMutes.viewerOxyUserId,
    reason:
      'The reader who muted the lane. An Oxy account id; see the module ' +
      'docblock for why no id-shaped Oxy column can carry a constraint.',
  },
  {
    table: laneMutes,
    column: laneMutes.laneOwnerOxyUserId,
    reason:
      "DENORMALIZED from the lane's publisher so the settings screen can group " +
      "a viewer's mutes by publisher with no join. An Oxy account id when the " +
      'lane belongs to a user; it follows `lanes.owner_id`, which is itself ' +
      'polymorphic and unconstrainable for the reason stated above.',
  },
  {
    table: trending,
    column: trending.actorIds,
    reason:
      'A SAMPLE of the Oxy accounts behind a trend — evidence that real people ' +
      'are posting, not a relation. It is an array rather than a join table for ' +
      'the same reason: nothing ever queries a trend BY actor, and there is no ' +
      'users table for the ids to point at.',
  },
  {
    table: trending,
    column: trending.conceptId,
    reason:
      'A language-independent concept key owned by the shared Oxy topic ' +
      'vocabulary. Mention has no local concept parent table to constrain it to.',
  },
  {
    table: gifs,
    column: gifs.klipyId,
    reason:
      "The GIF provider's own id (Klipy's numeric id, stringified). A third " +
      "party's key, used here purely as the dedup key.",
  },
  {
    table: gifs,
    column: gifs.mp4FileId,
    reason: 'An Oxy S3 file id. Oxy owns files; there is no local table.',
  },
  {
    table: gifs,
    column: gifs.previewFileId,
    reason: 'An Oxy S3 file id for the small mp4 preview. Oxy owns files.',
  },
  {
    table: federatedMediaCache,
    column: federatedMediaCache.oxyFileId,
    reason: 'An Oxy S3 file id for the cached media bytes. Oxy owns files.',
  },
  {
    table: federatedMediaCache,
    column: federatedMediaCache.posterFileId,
    reason: 'An Oxy S3 file id for the extracted video poster frame.',
  },
  {
    table: actorKeyPairs,
    column: actorKeyPairs.keyId,
    reason:
      'The ActivityPub `keyId` URI advertised to remote instances ' +
      '(`https://<domain>/ap/users/<name>#main-key`). A URI, not a row id.',
  },
  {
    table: federatedActors,
    column: federatedActors.publicKeyId,
    reason:
      "The REMOTE actor's advertised `keyId` URI, resolved during HTTP-signature " +
      "verification. It names a key on someone else's server.",
  },
  {
    table: federatedMediaDeletions,
    column: federatedMediaDeletions.oxyFileId,
    reason:
      'An Oxy file id (oxy-api owns files). It must OUTLIVE every post that used it — the ' +
      'row is the deletion owed for the file, and after that its tombstone.',
  },
  {
    table: federatedMediaPosters,
    column: federatedMediaPosters.videoFileId,
    reason: 'An Oxy file id for a re-hosted federated video; oxy-api owns files.',
  },
  {
    table: federatedMediaPosters,
    column: federatedMediaPosters.posterFileId,
    reason: 'An Oxy file id for the poster frame uploaded with that video; oxy-api owns files.',
  },
  {
    table: federatedActors,
    column: federatedActors.instagramGraphUserId,
    reason:
      "Meta's Instagram user id (Business Discovery `id`), pinned on the first " +
      "successful Graph sync so a recycled username cannot import a stranger's " +
      "posts. An identifier in Meta's namespace; nothing here to reference.",
  },
  {
    table: posts,
    column: posts.federationActivityId,
    reason:
      "The inbound ActivityPub activity URI. A remote instance's identifier for " +
      'the activity, unique here only as a dedup key.',
  },
  {
    table: reports,
    column: reports.crowdSourceReportId,
    reason: "CrowdSource's id for the report it accepted. A third party's key.",
  },
  {
    table: reports,
    column: reports.crowdSourceCaseId,
    reason: 'CrowdSource owns cases; Mention stores the id it was told.',
  },
  {
    table: reports,
    column: reports.decisionId,
    reason: "CrowdSource's id for a published decision. A third party's key.",
  },
  {
    table: moderationOutbox,
    column: moderationOutbox.payloadEventId,
    reason:
      'The inbound webhook event id. It matches `moderation_events.id`, but the ' +
      'outbox row is written from the webhook payload BEFORE the event row is ' +
      'guaranteed durable, so a constraint would invert the ordering §10.8 needs.',
  },
  {
    table: moderationOutbox,
    column: moderationOutbox.payloadCaseId,
    reason: "CrowdSource's case id.",
  },
  {
    table: moderationEvents,
    column: moderationEvents.caseId,
    reason: "CrowdSource's case id.",
  },
  {
    table: moderationEnforcements,
    column: moderationEnforcements.decisionId,
    reason: "CrowdSource's decision id — half of Appendix D's idempotency key.",
  },
  {
    table: moderationEnforcements,
    column: moderationEnforcements.caseId,
    reason: "CrowdSource's case id.",
  },
  {
    table: moderationStatements,
    column: moderationStatements.decisionId,
    reason: "CrowdSource's decision id — half of the statement's idempotency key.",
  },
  {
    table: moderationStatements,
    column: moderationStatements.caseId,
    reason: "CrowdSource's case id, which an appeal is filed against.",
  },
  {
    table: moderationStatements,
    column: moderationStatements.appealId,
    reason: "CrowdSource's id for the appeal it accepted. A third party's key.",
  },
  {
    table: moderationStatements,
    column: moderationStatements.oxyStatementId,
    reason: "Oxy's id for the statement of reasons it accepted. A third party's key.",
  },
  {
    table: moderationStatements,
    column: moderationStatements.subjectId,
    reason:
      'A `posts.id`, by `subject_type` (`post` or `comment`, as `moderation_enforcements.subject_id`). ' +
      'No foreign key: the statement is evidence of what was done to a post and is removed WITH it by ' +
      'the deletion cascades, not refused by it.',
  },
  {
    table: engagementOutbox,
    column: engagementOutbox.payloadRelationshipId,
    reason:
      'A `likes.id` OR a `bookmarks.id`, by `kind`. Polymorphic — and an UNLIKE ' +
      'event names a row the same transaction just deleted, so a constraint ' +
      'would make the event unrecordable.',
  },
  {
    table: engagementOutbox,
    column: engagementOutbox.payloadFederationActivityId,
    reason: 'An ActivityPub activity URI to Undo, held by a remote instance.',
  },
  {
    table: endorsementOutbox,
    column: endorsementOutbox.pendingRemoveMemberIds,
    reason:
      'A transient batch of OXY ACCOUNT ids captured before members were pruned, ' +
      'read whole and cleared whole on the next successful push.',
  },
  {
    table: postMedia,
    column: postMedia.mediaId,
    reason:
      'A media handle that is EITHER an Oxy S3 file id OR a raw remote URL for ' +
      'federated media the cache has not rewritten yet. Two id spaces in one ' +
      'column, neither of them a row in this database — Oxy owns files.',
  },
  {
    table: postVariantMedia,
    column: postVariantMedia.mediaId,
    reason: 'Same two id spaces as `post_media.media_id`.',
  },
  {
    table: postVariantAltTexts,
    column: postVariantAltTexts.mediaId,
    reason:
      'The `post_media.media_id` this alt text describes — a media HANDLE, not a ' +
      'row id, so it cannot reference `post_media.id` either.',
  },
  {
    table: postFilms,
    column: postFilms.licenseId,
    reason: "A license's SPDX-style id (`CC-BY-4.0`, `services/watch/filmLicense.ts`), not a row.",
  },
  {
    table: postFilms,
    column: postFilms.videoFileId,
    reason:
      "The Oxy file id of a catalog film's feature in the official account's files (also one of the film post's " +
      '`post_media`, which is how Oxy knows Mention uses it) — Oxy owns files.',
  },
  {
    table: postFilms,
    column: postFilms.posterFileId,
    reason:
      "The Oxy file id of a catalog film's poster in the official account's files (also one of the film post's " +
      '`post_media`, which is how Oxy knows Mention uses it) — Oxy owns files.',
  },
  {
    table: postFilms,
    column: postFilms.backdropFileId,
    reason:
      "The Oxy file id of a catalog film's backdrop in the official account's files (also one of the film post's " +
      '`post_media`, which is how Oxy knows Mention uses it) — Oxy owns files.',
  },
  {
    table: postFilms,
    column: postFilms.trailerFileId,
    reason:
      "The Oxy file id of a catalog film's preview in the official account's files (also one of the film post's " +
      '`post_media`, which is how Oxy knows Mention uses it) — Oxy owns files.',
  },
  {
    table: postFilms,
    column: postFilms.titleLogoFileId,
    reason:
      "The Oxy file id of a catalog film's title logo in the official account's files (also one of the film post's " +
      '`post_media`, which is how Oxy knows Mention uses it) — Oxy owns files.',
  },
  {
    table: postFilms,
    column: postFilms.cardLandscapeFileId,
    reason:
      "The Oxy file id of a catalog film's landscape card cover in the official account's files (also one of the film post's " +
      '`post_media`, which is how Oxy knows Mention uses it) — Oxy owns files.',
  },
  {
    table: postFilms,
    column: postFilms.cardPortraitFileId,
    reason:
      "The Oxy file id of a catalog film's portrait card cover in the official account's files (also one of the film post's " +
      '`post_media`, which is how Oxy knows Mention uses it) — Oxy owns files.',
  },
  {
    table: stories,
    column: stories.mediaId,
    reason:
      'The Oxy file id of the picture or the video a story shows — Oxy owns files, ' +
      'and the author uploaded it to their own.',
  },
  {
    table: stories,
    column: stories.sharedPostId,
    reason:
      'The post a story shares must not take the story with it: a post deleted later leaves ' +
      'the story up, drawn as "This clip isn\'t available", until it comes down (and CASCADE ' +
      'would erase it, SET NULL break its content check).',
  },
  {
    table: storyOverlays,
    column: storyOverlays.mediaId,
    reason:
      "The Oxy file id of a story layer's photo (the author's own upload) or GIF (the GIF " +
      "library's application file) — Oxy owns files.",
  },
  {
    table: storyHighlights,
    column: storyHighlights.coverMediaId,
    reason:
      "The Oxy file id of the image a highlight's author uploaded as its cover — Oxy owns " +
      'files, and the author uploaded it to their own.',
  },
  {
    table: postAttachments,
    column: postAttachments.attachmentId,
    reason:
      'Polymorphic by `type`: a media handle for `media`, absent for every other ' +
      'attachment kind (which are markers, not references).',
  },
  {
    table: userSettings,
    column: userSettings.profileMediaSyraTrackId,
    reason: 'A Syra catalog track id. Syra owns the catalog.',
  },
  {
    table: userSettings,
    column: userSettings.profileMediaSyraPodcastId,
    reason: 'A Syra catalog podcast-show id.',
  },
  {
    table: posts,
    column: posts.contentPollId,
    reason:
      '`polls.post_id` is the owning side and carries the constraint. This is ' +
      'the denormalized read shortcut; a second constraint in the opposite ' +
      'direction would make creating either row impossible without the other.',
  },
  {
    table: posts,
    column: posts.contentArticleId,
    reason: 'Same as `content_poll_id`: `articles.post_id` is the owning side.',
  },
  {
    table: posts,
    column: posts.contentEventId,
    reason: 'An event id from an external calendar integration. No local table.',
  },
  {
    table: posts,
    column: posts.contentRoomId,
    reason:
      'A Syra live-room id. Syra owns rooms and Mention persists no Room ' +
      'document — the reason a live room has no CrowdSource subject provider ' +
      'either.',
  },
  {
    table: syraRoomLicenses,
    column: syraRoomLicenses.roomId,
    reason:
      'Same as `content_room_id`: a room Syra owns, and the key of what it says of its licence.',
  },
  {
    table: posts,
    column: posts.contentHomiioCaseId,
    reason: 'Opaque Homiio-owned case reference; no cross-service foreign key.',
  },
  {
    table: posts,
    column: posts.contentVibbrEventId,
    reason: 'Opaque Vibbr-owned event id; no cross-service foreign key.',
  },
  {
    table: posts,
    column: posts.contentPodcastSyraId,
    reason: 'A Syra podcast-show id. Syra owns the catalog.',
  },
  {
    table: entityFollows,
    column: entityFollows.entityId,
    reason:
      'Polymorphic by `entity_type`: a hashtag STRING for `hashtag`, an ' +
      '`account_lists.id` for `list`. A single column cannot reference two ' +
      'things, and a hashtag references nothing at all.',
  },
  {
    table: notifications,
    column: notifications.entityId,
    reason:
      'Polymorphic by `entity_type`: a `posts.id` for `post`/`reply`, an Oxy ' +
      'account id for `profile`. `deletePost` already deletes these by hand.',
  },
  {
    table: reports,
    column: reports.reportedId,
    reason:
      'Polymorphic by `reported_type` across five nouns, two of which ' +
      '(`message`, `room`) Mention does not even persist.',
  },
  {
    table: moderationEnforcements,
    column: moderationEnforcements.subjectId,
    reason: "Polymorphic by `subject_type` — Mention's own noun, not a fixed table.",
  },
  {
    table: contentLabels,
    column: contentLabels.targetId,
    reason: 'Polymorphic by `target_type`: a `posts.id` or an Oxy account id.',
  },
  {
    table: threadgates,
    column: threadgates.postId,
    reason:
      'The gate is upserted from a client-supplied post id without first ' +
      'proving the post exists, so a constraint would turn a race into a 500 ' +
      'on a path that today degrades to "no gate".',
  },
  {
    table: postgates,
    column: postgates.postId,
    reason: 'Same as `threadgates.post_id`.',
  },
  {
    table: postEngagementRanks,
    column: postEngagementRanks.postId,
    reason:
      'A projection of `posts` written by its triggers in the same transaction, ' +
      'delete and truncate included. A constraint would take a FOR KEY SHARE lock ' +
      'on the `posts` row for every row written here and run a cascade lookup for ' +
      'every deleted post; the reader joins `posts` and ignores a row without one.',
  },
  {
    table: threadgateAllowRules,
    column: threadgateAllowRules.listId,
    reason:
      'An `account_lists.id` authored from a client payload. A deleted list ' +
      'must degrade to "matches nobody", not to a failed rule evaluation.',
  },
  {
    table: feedInteractions,
    column: feedInteractions.postUri,
    reason:
      "A CLIENT-SUPPLIED post id (the name says URI; the tracker's own comment " +
      'says it is the id). A forged value must produce no row rather than a ' +
      'constraint error on a telemetry write.',
  },
  {
    table: federatedFollows,
    column: federatedFollows.remoteActorUri,
    reason:
      'A remote actor URI/DID. An inbound Follow arrives for an actor Mention ' +
      'may not have fetched yet, so it cannot reference `federated_actors`.',
  },
  {
    table: federatedFollows,
    column: federatedFollows.activityId,
    reason:
      'A published ActivityPub Follow URI held by remote servers. It EMBEDS a ' +
      '`federated_actors.id` but is not one.',
  },
  {
    table: postClassificationTopicRefs,
    column: postClassificationTopicRefs.topicId,
    reason: 'An Oxy Topic-registry id. The registry lives in Oxy; there is no local table.',
  },
  {
    table: customFeedTopics,
    column: customFeedTopics.topicId,
    reason: 'An Oxy Topic-registry id; no topics table exists here.',
  },
  {
    table: userBehaviorTopics,
    column: userBehaviorTopics.topicId,
    reason: 'An Oxy Topic-registry id.',
  },
  {
    table: topicStats,
    column: topicStats.topicId,
    reason: 'An Oxy Topic-registry id.',
  },
  {
    table: trending,
    column: trending.topicId,
    reason: 'An Oxy Topic-registry id.',
  },
  {
    table: userSettingsLabelActions,
    column: userSettingsLabelActions.labelerId,
    reason:
      'A `labelers.id` stored as a raw string. `LabelService` already tolerates ' +
      'a labeler that no longer resolves; a constraint would turn a deleted ' +
      'labeler into a failed settings WRITE instead of an ignored preference.',
  },
  {
    table: endorsementOutbox,
    column: endorsementOutbox.sourceId,
    reason: 'Polymorphic by `source`: a `starter_packs.id` or an `account_lists.id`.',
  },
  {
    table: pushTokens,
    column: pushTokens.deviceId,
    reason: 'A client-supplied device id. Not the primary key of any row.',
  },
  {
    table: mcpConnections,
    column: mcpConnections.clientId,
    reason:
      'An OAuth `client_id`, not a row id. It names a client that may be either ' +
      'statically configured (`mcp/config/mcpClients.ts`, which has no table at ' +
      'all) or dynamically registered (`mcp_registered_clients`), so no single ' +
      'table could be the referent — and a constraint pointing at the registered ' +
      'half would refuse every connection made by a configured client.',
  },
  {
    table: mcpConnections,
    column: mcpConnections.bundleId,
    reason:
      'The id of a BUNDLE, which is not a table: a bundle exists only as the set ' +
      'of connections sharing this value, with `is_bundle_primary` marking the ' +
      'one whose OAuth grant the client refreshes. There is nothing to reference ' +
      'because the grouping IS the rows.',
  },
  {
    table: mcpAuthCodes,
    column: mcpAuthCodes.clientId,
    reason:
      'The same OAuth `client_id` as on `mcp_connections`, and unconstrained for ' +
      'the same reason: a code may be issued to a configured client that has no ' +
      'row anywhere.',
  },
  {
    table: mcpEffectReceipts,
    column: mcpEffectReceipts.clientId,
    reason:
      'The OAuth client that invoked the tool. Like `mcp_connections.client_id`, ' +
      'it may name a statically configured client and therefore cannot reference ' +
      'only the dynamically registered client table.',
  },
  {
    table: mcpRegisteredClients,
    column: mcpRegisteredClients.clientId,
    reason:
      'The client identifier this table MINTS — its own natural key, carried ' +
      'under a unique index. It is id-shaped by name only; there is no other ' +
      'table for it to point at, because this is the one that defines it.',
  },
  {
    table: blocklistProposalRuns,
    column: blocklistProposalRuns.runId,
    reason:
      'This table MINTS the run id — its own natural key, carried under a unique ' +
      'index. Id-shaped by name only; there is no other table for it to point ' +
      'at, because this is the one that defines it.',
  },
  {
    table: blockedDomainPurges,
    column: blockedDomainPurges.runId,
    reason:
      'The run that last claimed or completed this domain, kept as the audit ' +
      'JOIN KEY into `blocked_domain_purge_runs`. Deliberately unconstrained: a ' +
      'run is not a table — it is the set of rows sharing the id, one per domain ' +
      'swept — so there is no single parent row to reference. A constraint would ' +
      'also make the state row undeletable independently of its history, which ' +
      'is the opposite of the split these two tables exist to express.',
  },
  {
    table: blockedDomainPurgeRuns,
    column: blockedDomainPurgeRuns.runId,
    reason:
      'The grouping token for every domain swept by one run, half of this ' +
      "table's `(domain, run_id)` unique key. Same reason as above: the run has " +
      'no row of its own anywhere, so nothing exists to reference.',
  },
  {
    table: repairFetchFailures,
    column: repairFetchFailures.postId,
    reason:
      'Deliberately unconstrained, and the deletion semantics are the reason. A ' +
      'row is EVIDENCE that a re-fetch failed at a moment, not a pointer to live ' +
      'content — so it must outlive the post if the post is later deleted. A ' +
      'foreign key with CASCADE would erase the record of the failure along with ' +
      'its subject, and SET NULL cannot apply to a NOT NULL column that IS the ' +
      'identifier. The consumer already tolerates a stale id: it intersects these ' +
      "with the sweep's live candidate filter rather than trusting them alone, " +
      'which is what keeps a dangling row costing nothing beyond being skipped.',
  },
  {
    table: clarityObservationDeletions,
    column: clarityObservationDeletions.observationId,
    reason:
      "Clarity's id for an observation Mention no longer holds: its card (`post_link_previews`) is already gone, " +
      "which is why it is queued here. A foreign service's key, with nothing in this database to reference.",
  },
  {
    table: postLinkPreviews,
    column: postLinkPreviews.clarityObservationId,
    reason:
      "Clarity's own id for this card as stored there (`POST /v1/documents/observations`). A foreign SERVICE's " +
      'key, like `mention_jobs.clarity_document_id`: there is no observations table in this database to ' +
      'reference, and the row cascades with its post.',
  },
  {
    table: mentionJobs,
    column: mentionJobs.clarityDocumentId,
    reason:
      "Clarity's own document id for this job's indexed representation, set once " +
      "`clarity.jobs.ingest` returns one. It is a foreign SERVICE's id, exactly " +
      'like an Oxy account id but for Clarity instead of Oxy — there is no ' +
      'Clarity table in this database to reference, and a re-ingest after Clarity ' +
      'deduplicates or re-clusters the listing must be free to change it without a ' +
      'constraint standing in the way.',
  },
  {
    table: mentionJobs,
    column: mentionJobs.locationPlaceId,
    reason:
      "A GeoNames id from Clarity's place gazetteer (`clarity.places`), the " +
      "job's location. Another foreign service's key, like `clarityDocumentId`: " +
      'there is no places table in this database to reference, and the country, ' +
      'region and city derived from it at write time are stored beside it, so ' +
      'a place GeoNames later drops leaves a readable location, not a dangling one.',
  },
  {
    table: mentionJobApplications,
    column: mentionJobApplications.resumeFileId,
    reason: 'An Oxy S3 file id for the uploaded resume. Oxy owns files.',
  },
  {
    table: postImports,
    column: postImports.sourceId,
    reason:
      "The imported item's id on ANOTHER PLATFORM (a Mastodon status id, an " +
      'at-uri). An identifier from a foreign namespace with no table here; it is ' +
      'the dedupe key, not a relation.',
  },
  {
    table: postImports,
    column: postImports.sourceAccountId,
    reason:
      'The account the imported item belonged to on ANOTHER PLATFORM (a Telegram ' +
      'channel id, a Mastodon actor URI, a Bluesky DID). A foreign-namespace ' +
      'identifier, recorded as provenance; it names nothing in this database.',
  },
  {
    table: postImports,
    column: postImports.sourceItemId,
    reason:
      "The imported item's own id within that foreign account (a Telegram " +
      'message id, a Mastodon status id, a Bluesky record key). Provenance only; ' +
      'it names nothing in this database.',
  },
  {
    table: postImports,
    column: postImports.importBatchId,
    reason:
      "Oxy Move's job id — a grouping token with no parent row in this " +
      'database. The batch IS the set of rows sharing the value, which is what ' +
      'undo deletes.',
  },
];

/**
 * Every `*_id`-shaped column in a table, by SQL name.
 *
 * Deliberately matches on the SQL name (via `sqlColumnName`) rather than the
 * property name, for the reason spelled out on `isOxyAccountColumn`.
 */
export function idShapedColumns(table: PgTable): PgColumn[] {
  return Object.values(getTableColumns(table)).filter((column) => {
    const name = sqlColumnName(column);
    return name === 'id' ? false : name.endsWith('_id') || name.endsWith('_ids');
  });
}

/** A stable `table.column` label, for a test failure message. */
export function columnLabel(column: PgColumn): string {
  return `${getTableName(column.table)}.${sqlColumnName(column)}`;
}
