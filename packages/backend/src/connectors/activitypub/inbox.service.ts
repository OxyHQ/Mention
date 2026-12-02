import { observeFederationImportReason } from '../../db/federation/importProvenanceRepository';
import type { FederationImportReason } from '../../db/schema/federationImports';
import { and, eq, or, sql } from 'drizzle-orm';
import { postMatchesFederatedObjectSql } from '../shared/upstreamPostKey';
import { recordHandoffOnAccept } from './transportHandoff';
import {
  deliveredByActorSql,
  findRecordedTransportCopies,
  loadTransportCopies,
  releaseTransportCopy,
} from '../../db/posts/postTransportCopyRepository';
import { AP_CONTEXT, createUrlBuilders, isApActorType } from '@oxy.so/federation';
import { createInboundDispatcher, type InboundDispatcherConfig } from '@oxy.so/federation/node';
import { logger } from '../../utils/logger';
import { enrichIngestedPosts } from '../../services/posts/postEnrichment';
import { findActorByUri } from '../../db/federation/actorRepository';
import {
  deleteFollowById,
  existsFollow,
  findInboundFollow,
  markOutboundAcceptedAnyPending,
  markOutboundAcceptedByActivityId,
  markOutboundRejected,
  upsertInboundAccepted,
} from '../../db/federation/followRepository';
import { getDb, type Transaction } from '../../db/postgres';
import { posts } from '../../db/schema/posts';
import {
  CHRONO_DESC,
  UNIQUE_MATCH_NO_ORDER,
  deletePostRecord,
  findPostRecords,
  loadPostRecord,
  replacePostContent,
  updatePostRecord,
} from '../../db/posts/postRepository';
import { POST_CLASSIFICATION_PENDING, type PostRecord } from '../../db/posts/postRecord';
import { refreshFederatedPostPoll, syncFederatedPoll } from '../../db/polls/pollRepository';
import { extractApPoll } from './apPoll';
import { extractLocalPostIdFromApUri, isBlockedDomain, resolveOxyUser } from './constants';
import { PostType, PostVisibility } from '@mention/shared-types';
import { extractApLanguage, extractApLanguages } from './apLanguage';
import { countImportAdmission } from '../shared/admissionPolicy';
import { storeRemoteLinkPreviews } from '../shared/linkPreviews';
import { unrequestedEdit } from '../shared/originMedia';
import { pollVoteService } from '../../services/posts/PollVoteService';
import {
  isFediverseSharingEnabled,
  isFediverseSharingEnabledFromUser,
} from '../../services/federation/fediverseSharing';
import { actorService } from './actor.service';
import { requireActorOxyUserId } from '../shared/ActorResolutionPendingError';
import { outboxSyncService } from './outbox.service';
import { deliveryService } from './delivery.service';
import {
  actorlessPostOfActorSql,
  asRecord,
  extractActorUri,
  extractAnnouncedObjectUri,
  extractInReplyToUri,
  apAddressees,
  isApPublicAddressee,
  resolvePostIdFromObjectUri,
} from './helpers';
import {
  carriesMoreThanBody,
  buildFederatedNoteContentForEdit,
  hasStorableContent,
  isOversizedApNote,
} from './apPostContent';
import {
  absorbNoteCopy,
  buildPostFromNote,
  isLocalPostOwnerSharingEnabled,
  logSkippedNote,
  storeNotePost,
} from './apNotePost';
import { captureOriginTotals } from '../originEngagement/capture';
import { activityPubCounts } from '../originEngagement/counts';
import { INBOX_RELAYED_TYPES, resolveAnnouncedActivity } from './apRelay';
import { admitInbound, judgeBoost, judgeProfileUpdate, judgeRelayedCreate } from './inboundGate';
import { config } from '../../config';
import { identityDomainOfActor } from './identityDomain';
import { declaredOriginalUrls } from './declaredOriginal';
import {
  detectCrosspostEquivalence,
  reevaluateClusterForPost,
} from '../../services/posts/PostEquivalenceService';
import { applyMentionPlaceholders, extractMentionTags, resolveInboundMentions } from './apMentions';
import { OWN_DOMAINS } from './ownDomain';
import { ownProfileUrlHandle } from '@mention/shared-types/profileUrls';
import { isMentionBroadcast } from '@mention/shared-types/mentions';
import { normalizeMentionIds } from '../../utils/textProcessing';
import { getRemoteHost } from '../shared/url';
import { applyDetectedPrimaryTag } from '../../services/posts/postVariants';
import { baselineContentClassifier } from '../../services/moderation/BaselineContentClassifier';
import { isApPostObjectType, parseInboundActivity, parseNote, primaryApType } from './apSchemas';
import type { z } from 'zod';
import {
  materializeEngagementRelationship,
  materializeEngagementTombstone,
} from '../../services/engagement/PostEngagementCommandService';
import { deleteFederatedPostSubtree } from '../../services/federation/FederatedPostDeletionService';
import { isAccountHere } from '../../services/federation/remoteAccountClassifier';
import { applyInboundMove } from './move.service';
import { bridgeFollowEdge } from './followBridge';
import { createHash } from 'node:crypto';
import { hasFederationMoveIntent } from '../../services/federation/federationMoveIntent';
import {
  MENTION_MOVE_DESTINATION,
  MENTION_MOVE_SOURCE,
  MOVE_FOLLOW_ID_PREFIX,
  readMoveFollow,
  withMoveFollowLock,
} from './federationMoveFollow';
import { crawlRemoteGraphForInteraction } from '../remoteGraphMirror';
import {
  addressedLocalCommunity,
  isSelfConsistentActivity,
  referenceOnlyDelete,
  relayToCommunityFollowers,
  resolveLocalCommunityActor,
} from './communityRelay';
import { isBannedFromCommunity } from '../../db/communities/communityBanRepository';
import { communityOfPost } from '../../services/communities/communityPosting';
import { getNotificationRecipients, normalizeAuthorship } from '../../utils/postAuthorship';
import { typeIsRepost } from '../../utils/repostType';
import { purgePostPages } from '../../services/webshell/postPageEdgePurge';
import { isStorableUri } from '../../utils/federation/storableUri';

/**
 * Whether a Note replies to one of our posts, or mentions or is addressed to one
 * of our users. Such a Note concerns a local user whoever sent it, so it is kept
 * without a local follower of its author — the rule Mastodon applies to its own
 * inbox.
 */
export function addressesLocalUsers(object: Record<string, unknown>): boolean {
  const inReplyTo = extractInReplyToUri(object.inReplyTo);
  if (inReplyTo && extractLocalPostIdFromApUri(inReplyTo)) return true;
  const isLocalActor = (href: string) => ownProfileUrlHandle(href, OWN_DOMAINS) !== undefined;
  return (
    extractMentionTags(object).some((tag) => isLocalActor(tag.href)) ||
    apAddressees(object.to, object.cc).some(isLocalActor)
  );
}

/** The local users, of these, whose fediverse-sharing consent is on. Fails open per user. */
async function fediverseSharingConsented(oxyUserIds: readonly string[]): Promise<string[]> {
  const consented = await Promise.all(
    oxyUserIds.map(async (id) => ((await isFediverseSharingEnabled(id)) ? id : null)),
  );
  return consented.filter((id): id is string => id !== null);
}

/**
 * Compact, log-safe summary of a `ZodError` — the first few issues rendered as
 * `path: message`, capped so a hostile payload can't blow up a log line. Used to
 * explain why an inbound activity was dropped without dumping the raw error tree.
 */
function summarizeZodError(error: z.ZodError): string {
  const MAX_ISSUES = 3;
  const parts = error.issues.slice(0, MAX_ISSUES).map((issue) => {
    const at = issue.path.length > 0 ? issue.path.join('.') : '(root)';
    return `${at}: ${issue.message}`;
  });
  if (error.issues.length > MAX_ISSUES) {
    parts.push(`(+${error.issues.length - MAX_ISSUES} more)`);
  }
  return parts.join('; ');
}

/** What a removal its origin asked for did. */
export type DeliveredPostRemoval =
  | { outcome: 'deleted'; communityOxyUserId: string | null }
  | { outcome: 'not-found' | 'released' | 'kept' | 'too-large' };

/** What applying an edited object to a held post did. */
export type NoteEditOutcome =
  /** The post was rewritten: an `Update` a community here relays. */
  | 'rewritten'
  /** One transport's copy was merged into the post. */
  | 'merged'
  /** A poll's tallies, and nothing else. */
  | 'poll'
  | 'skipped'
  /** The edit left nothing to store, so the post went. */
  | 'removed'
  /** A person here owns the post now: its old server no longer writes it. */
  | 'kept';

/** One held post and the origin's edited object for it. */
interface NoteEdit {
  existingPost: PostRecord;
  object: Record<string, unknown>;
  objectActivityId: string;
  activity: Record<string, unknown>;
  actorUri: string;
  editActor: Awaited<ReturnType<typeof actorService.getOrFetchActor>>;
  /**
   * The object was read, not delivered: it never removes the post, and one that
   * would leave it without content is not applied.
   */
  observed?: boolean;
}

/** Why an edited object that was only read is not applied. */
export type ObservedEditRefusal =
  | 'not-found'
  /** Not publicly addressed: it may not speak for a public post. */
  | 'not-public'
  /** Part of the post it would replace is missing from it. */
  | 'incomplete';

/**
 * Whether `object` represents the whole of `post`: for everything the post holds,
 * the property that would carry it is there, so what is gone was taken out and
 * not merely left out of a reduced representation.
 */
function representsPost(object: Record<string, unknown>, post: PostRecord): boolean {
  const states = (...keys: string[]) => keys.some((key) => object[key] !== undefined);
  return (
    states('content', 'contentMap') &&
    (!post.content.media?.length || states('attachment')) &&
    (!post.content.pollId || states('oneOf', 'anyOf')) &&
    (!(post.metadata.isSensitive || post.federation?.sensitive) || states('sensitive', 'summary'))
  );
}

/**
 * The post `actorUri` delivered that holds `objectId`: stamped with the actor, or
 * merged from a copy it delivered, so a remote server cannot overwrite another
 * actor's post by replaying its activity id.
 */
function findDeliveredPost(objectId: string, actorUri: string): Promise<PostRecord[]> {
  // At most one row: `federation_activity_id` is UNIQUE, and a bridged Note and
  // its Graph-imported twin cannot both exist (`post_source_keys` is UNIQUE, and
  // a Graph import skips a legacy bridge row). No ORDER BY has anything to decide.
  return findPostRecords(
    and(postMatchesFederatedObjectSql(objectId), deliveredByActorSql(actorUri)),
    { orderBy: UNIQUE_MATCH_NO_ORDER, limit: 1 },
  );
}

/**
 * The CONTENT handlers for inbound ActivityPub activities (Create / Delete / Like
 * / Announce / Update / Add / Remove, and a non-follow Undo) delivered to a local
 * user's inbox.
 *
 * The protocol DISPATCH + the follow lifecycle (Follow / Accept / Undo(Follow) /
 * Reject) now live in `@oxy.so/federation`'s inbound dispatcher (`inboundDispatcher`,
 * wired at the bottom of this module) — it validates the untrusted activity, bridges
 * the Oxy follow edge (via the identity adapter → {@link bridgeFollowEdge}), and
 * hands every CONTENT verb to {@link InboxProcessingService.onContentActivity}. This
 * class owns only the content: post ingest, engagement, and the fan-out of native
 * notifications. Depends on ActorService (actor resolution + actor→Oxy id),
 * OutboxSyncService (boost import), the shared low-level helpers, and the registered
 * PostCreator. None of those import this module, so the direct imports are cycle-free.
 */
export class InboxProcessingService {
  /**
   * Process one already-actor-verified inbound activity by delegating to the shared
   * engine dispatcher. Kept as an instance method so the BullMQ worker + the
   * connector facade keep calling `inboxProcessingService.processInboxActivity`.
   */
  async processInboxActivity(
    activity: Record<string, unknown>,
    verifiedActorUri: string,
  ): Promise<void> {
    if (config.federation.actorDomain === MENTION_MOVE_SOURCE) {
      const follow = readMoveFollow(activity, verifiedActorUri);
      if (follow?.domain === MENTION_MOVE_DESTINATION) return;
      if (config.redis.configured && follow?.domain === MENTION_MOVE_SOURCE) {
        const account = await resolveOxyUser(follow.username);
        const accountId = String(account?._id || account?.id || '');
        const target = createUrlBuilders(MENTION_MOVE_DESTINATION).actor(follow.username);
        if (accountId && (await hasFederationMoveIntent(accountId, MENTION_MOVE_SOURCE, target))) {
          // The old actor stops taking new follows once it starts moving.
          if (follow.type === 'Follow') return;
          await withMoveFollowLock(accountId, verifiedActorUri, async (tx) => {
            await moveFollowDispatcher(accountId, follow.id, tx).processInboxActivity(
              activity,
              verifiedActorUri,
            );
          });
          return;
        }
      }
    }
    await inboundDispatcher.processInboxActivity(activity, verifiedActorUri);
  }

  /**
   * Handle a CONTENT activity the engine does not own — Create / Delete / Like /
   * Announce / Update, and a non-follow Undo (Undo(Like) / Undo(Announce)). The
   * engine has already verified the actor + validated the activity; this re-reads
   * the primary type and routes to the matching content handler, so the handlers'
   * side effects stay byte-for-byte identical to the prior single-dispatch path.
   */
  async onContentActivity(
    activity: Record<string, unknown>,
    verifiedActorUri: string,
  ): Promise<void> {
    const type = primaryApType(activity.type);
    switch (type) {
      case 'Create':
        await this.handleCreate(activity, verifiedActorUri);
        break;
      case 'Delete':
        await this.handleDelete(activity, verifiedActorUri);
        break;
      case 'Like':
        await this.handleLike(activity, verifiedActorUri);
        break;
      case 'Announce':
        await this.handleAnnounce(activity, verifiedActorUri);
        break;
      case 'Update':
        await this.handleUpdate(activity, verifiedActorUri);
        break;
      case 'Undo':
        await this.handleUndoContent(activity.object, verifiedActorUri);
        break;
      case 'Add':
      case 'Remove':
        await this.handleFeaturedChange(activity, verifiedActorUri);
        break;
      default:
        logger.debug(`Unhandled content activity type: ${type}`);
    }
  }

  /**
   * `Add` / `Remove` on the signer's own `featured` collection: Mastodon's pin
   * and unpin, applied as they happen. The collection is re-read rather than
   * the one status applied, so an unpin falls back to the author's previous pin
   * exactly as their profile shows it. Any other collection (a Lemmy
   * community's moderators or featured posts) is not modelled here.
   */
  private async handleFeaturedChange(
    activity: Record<string, unknown>,
    actorUri: string,
  ): Promise<void> {
    const target =
      typeof activity.target === 'string' ? activity.target : asRecord(activity.target)?.id;
    if (typeof target !== 'string') return;
    const actor = await findActorByUri(actorUri);
    if (!actor?.featuredUrl || actor.featuredUrl !== target) return;
    await outboxSyncService.syncFeaturedPost(actor);
  }

  /**
   * Dispatch the content half of an inbound `Undo` — the engine routes a non-follow
   * Undo here (an Undo(Follow) is handled by the engine itself). A `Like` teardown
   * deletes the native `Like` doc; an `Announce` teardown deletes the native boost
   * `Post`. Both are ungated (an Undo is teardown, not new engagement) — see the
   * handler doc comments.
   */
  private async handleUndoContent(object: unknown, actorUri: string): Promise<void> {
    const undone = asRecord(object);
    if (!undone) return;
    const objectType = undone.type;
    if (objectType === 'Like') {
      await this.handleUndoLike(undone, actorUri);
    } else if (objectType === 'Announce') {
      await this.handleUndoAnnounce(undone, actorUri);
    }
  }

  /**
   * Best-effort: notify the LOCAL owner (+ accepted collaborators) of `postId`
   * about a NEW inbound federated engagement, mirroring the NATIVE
   * like/boost/reply notification (`createPostAuthorNotifications` — the SAME
   * util the local `posts.controller` like path and `PostCreationService`
   * reply/boost path call) so a Mastodon like/boost/reply on a Mention post
   * reaches the owner's notifications exactly like the local equivalent.
   *
   * No-op when the post is gone or REMOTE-owned/mirrored (`federation != null`):
   * a mirrored post's "owner" is a federated actor with no Mention inbox, so the
   * only meaningful recipient is a real local author. Consent and actor
   * resolution are already enforced by every caller (this only ever runs after
   * the engagement was recorded against a sharing-enabled local target by a
   * resolved actor); self-notification is prevented by `createNotification`.
   *
   * NEVER throws — a notification failure must not fail (and thus retry) the
   * inbox activity, mirroring {@link handleIncomingFollow}'s fail-soft notify.
   * Uses the same lazy import as the follow path to avoid the load-time cycle
   * (`notificationUtils` reaches the `server` singleton, and this connectors
   * module is itself pulled in by `server`).
   *
   * `postId` is the post whose owner is notified (a like/boost target, or a
   * reply's PARENT); `entityId` is what the notification points AT (the target
   * post for like/boost, the new reply post for reply) — mirroring the native
   * shapes exactly.
   *
   * Resolves to the users it addressed (empty when it skipped or failed), so a
   * reply's mention pass can leave out the people who just heard about it.
   */
  private async notifyLocalPostOwnerOfEngagement(
    postId: string,
    actorOxyUserId: string,
    type: 'like' | 'boost' | 'reply',
    entityId: string,
    entityType: 'post' | 'reply',
  ): Promise<string[]> {
    try {
      const post = await loadPostRecord(postId);
      if (!post || post.federation != null) return [];

      const { createPostAuthorNotifications } = await import('../../utils/notificationUtils.js');
      await createPostAuthorNotifications(post.authorship, {
        actorId: actorOxyUserId,
        type,
        entityId,
        entityType,
      });
      return getNotificationRecipients(normalizeAuthorship(post.authorship));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.warn('[Federation] engagement notification failed', { type, error: message });
      return [];
    }
  }

  /**
   * Best-effort: notify LOCAL users @mentioned by an inbound federated post,
   * mirroring the NATIVE compose/reply path (`createMentionNotifications` — the
   * SAME util `posts.controller` and `PostCreationService` call) so a Mastodon
   * mention of a Mention user reaches their notifications exactly like a native one.
   *
   * `localMentionIds` are already narrowed to LOCAL users (federated mentions are
   * stored on the post for rendering but have no Mention inbox to notify). Each is
   * gated on THAT user's own fediverse-sharing consent: a mention is inbound
   * engagement directed at the mentioned user, so a user with sharing off does not
   * receive fediverse-originated mention notifications — the same rule the inbound
   * Follow/reply/Like/Announce paths apply to their target. Fails OPEN per user on
   * an Oxy outage, like every other consent read on this inbound path.
   *
   * `actorOxyUserId` is the post AUTHOR (who did the mentioning); `entityId` is the
   * mentioning post. NEVER throws — a notification failure must not fail (and thus
   * retry) the inbox activity. Lazy import for the same load-time-cycle reason as
   * the sibling notify helpers.
   *
   * `postMentionCount` is the note's TOTAL distinct resolved mentions, which is the
   * denominator the broadcast rule is about — `localMentionIds` is only the local
   * subset (and, on the Update path, only the newly-added part of it), so a note
   * that addresses 30 people would otherwise slip past the cap in
   * `createMentionNotifications` on the strength of its single local recipient. That
   * one local user is precisely who the cap exists for: a reply-all pile-up rings
   * them once per post, thousands of times, while every other participant is remote
   * and silent. See `isMentionBroadcast` for the notify-nobody rationale.
   */
  private async notifyLocalMentionedUsers(
    localMentionIds: string[],
    postMentionCount: number,
    actorOxyUserId: string,
    entityId: string,
    entityType: 'post' | 'reply',
    repliedToIds: readonly string[] = [],
  ): Promise<void> {
    try {
      if (isMentionBroadcast(postMentionCount)) {
        logger.warn('[Federation] suppressed mention notifications for a broadcast note', {
          mentioned: postMentionCount,
          local: localMentionIds.length,
        });
        return;
      }

      const consented = await fediverseSharingConsented(localMentionIds);
      if (consented.length === 0) return;

      const { createMentionNotifications } = await import('../../utils/notificationUtils.js');
      await createMentionNotifications(
        consented,
        entityId,
        actorOxyUserId,
        entityType,
        repliedToIds,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.warn('[Federation] mention notification failed', { error: message });
    }
  }

  /**
   * Notify the LOCAL recipients of a federated private mention — the same
   * per-user fediverse-sharing consent rule {@link notifyLocalMentionedUsers}
   * applies, failing open per user on an Oxy outage. Never throws: a
   * notification failure must not fail (and retry) the inbox activity.
   */
  private async notifyLocalPrivateMentionRecipients(
    localRecipientIds: string[],
    actorOxyUserId: string,
    entityId: string,
    entityType: 'post' | 'reply',
  ): Promise<void> {
    try {
      const consented = await fediverseSharingConsented(localRecipientIds);
      if (consented.length === 0) return;
      const { createPrivateMentionNotifications } = await import(
        '../../utils/notificationUtils.js'
      );
      await createPrivateMentionNotifications(consented, entityId, actorOxyUserId, entityType);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.warn('[Federation] private mention notification failed', { error: message });
    }
  }

  /**
   * Undo(Like): delete the native `Like` doc for the (federated user, post) pair
   * and move `stats.likesCount` -1 ONLY when a doc was actually removed (floored
   * at 0). Mirrors the native unlike path so the counter stays in lockstep with
   * real records.
   *
   * Deliberately NOT gated on the target owner's sharing flag, unlike
   * `handleLike` — an Undo is teardown, not new engagement. The remote server
   * sends an Undo exactly once (it never re-sends after a dropped delivery),
   * and sharing OFF-cleanup only tears down follow edges, not stray Like
   * rows — so dropping this would leave the row and its counter contribution
   * permanently orphaned. Mirrors the pre-existing `handleUndo(Follow)`
   * branch above, which is likewise ungated.
   */
  private async handleUndoLike(
    likeObject: Record<string, unknown>,
    actorUri: string,
  ): Promise<void> {
    const likedObjectId =
      typeof likeObject.object === 'string' ? likeObject.object : asRecord(likeObject.object)?.id;
    if (!likedObjectId || typeof likedObjectId !== 'string') return;

    const postId = await resolvePostIdFromObjectUri(likedObjectId);
    if (!postId) return;

    const likerOxyUserId = await actorService.resolveActorOxyUserId(actorUri);
    if (!likerOxyUserId) return;

    const { changed } = await materializeEngagementTombstone({
      kind: 'like',
      userId: likerOxyUserId,
      postId,
    });
    if (!changed) return;
    logger.debug('[Federation] processed Like undo');
  }

  /**
   * Undo(Announce): delete the native boost `Post` (matched by the Announce
   * `federation.activityId`, with the boosted-post fallback). The delete itself
   * takes the boost off the original's counters, only when a row was removed
   * (`db/posts/postCounters`).
   *
   * Deliberately NOT gated on the target owner's sharing flag, unlike
   * `handleAnnounce` — see the matching comment on `handleUndoLike` above:
   * an Undo is teardown, sent exactly once by the remote server, and the
   * sharing OFF-cleanup job doesn't touch boost rows, so dropping this would
   * permanently orphan the boost Post and its counter contribution. Mirrors
   * the pre-existing, likewise-ungated `handleUndo(Follow)` branch.
   */
  private async handleUndoAnnounce(
    announceObject: Record<string, unknown>,
    actorUri: string,
  ): Promise<void> {
    const announceId = typeof announceObject.id === 'string' ? announceObject.id : undefined;
    const announcedUri = extractAnnouncedObjectUri(announceObject.object);

    // Prefer the precise Announce-id match, but always scope it to the actor
    // whose HTTP signature was verified. Announce ids are public, so matching
    // only by id would let one remote actor retract another actor's boost.
    // Fall back to (boostOf, author, actorUri) when the Undo omits the original
    // Announce id but carries the announced object.
    let repost: PostRecord | null = null;
    if (announceId) {
      // At most one row: `federation_activity_id` carries a partial UNIQUE index
      // (`posts_federation_activity_id_key`), so there is nothing for an ORDER BY
      // to decide here — and a sort that decides nothing reads as though it does.
      [repost = null] = await findPostRecords(
        and(
          eq(posts.federationActivityId, announceId),
          eq(posts.federationActorUri, actorUri),
          typeIsRepost(posts.type),
        ),
        { orderBy: UNIQUE_MATCH_NO_ORDER, limit: 1 },
      );
    }
    if (!repost && announcedUri) {
      const originalPostId = await resolvePostIdFromObjectUri(announcedUri);
      const reposterOxyUserId = await actorService.resolveActorOxyUserId(actorUri);
      if (originalPostId && reposterOxyUserId) {
        [repost = null] = await findPostRecords(
          and(
            eq(posts.repostOf, originalPostId),
            eq(posts.oxyUserId, reposterOxyUserId),
            eq(posts.federationActorUri, actorUri),
            typeIsRepost(posts.type),
          ),
          { orderBy: CHRONO_DESC, limit: 1 },
        );
      }
    }

    if (!repost?.boostOf) return;

    // Keep the ownership predicate on the destructive write as a final
    // fail-closed guard against a concurrent mutation between lookup/delete.
    const deleted = await deletePostRecord(repost.id, eq(posts.federationActorUri, actorUri));
    if (!deleted) return;
    // The boost's own page leaves the edge. Never throws.
    await purgePostPages([repost.id], 'delete');
    logger.debug('[Federation] processed Announce undo');
  }

  /**
   * Handle an inbound Create whose Note is actually a POLL VOTE.
   *
   * Mastodon delivers a vote as a `Create` wrapping a `Note` that carries the
   * chosen option's TEXT in `name`, an `inReplyTo` pointing at the poll's
   * `Question` (our poll post's canonical AP id), and NO content — addressed to
   * the poll owner. This detects that shape and records the vote against the
   * local `Poll` through the SAME shared, atomic, idempotent path a local vote
   * uses ({@link pollVoteService}), so a redelivered/duplicate vote never
   * double-counts, a vote after close is rejected, and single-vs-multiple-choice
   * is honored.
   *
   * Returns `true` when the Create was a vote on one of OUR polls (whether or not
   * it was ultimately recorded — an unresolved voter, a sharing-off owner, a
   * closed poll, or an unknown option all still "consume" it so it never falls
   * through to the reply/post path). Returns `false` when it is not a poll vote
   * (missing `name`/`inReplyTo`, has real content, or the referenced post is not
   * a local poll), leaving {@link handleCreate} to process it as a normal
   * reply/post. Fail-soft is inherited from the shared helpers; nothing throws.
   */
  private async handlePollVote(
    object: Record<string, unknown>,
    actorUri: string,
  ): Promise<boolean> {
    // Shape gate — cheap checks first, no DB until the shape is a plausible vote.
    const name = typeof object.name === 'string' ? object.name.trim() : '';
    if (!name) return false;
    const inReplyToUri = extractInReplyToUri(object.inReplyTo);
    if (!inReplyToUri) return false;
    // A vote carries no body; a Note WITH content on a poll is a normal reply.
    const content = typeof object.content === 'string' ? object.content.trim() : '';
    if (content.length > 0) return false;

    // The `inReplyTo` must resolve to a LOCAL post that actually carries a poll.
    const postId = await resolvePostIdFromObjectUri(inReplyToUri);
    if (!postId) return false;
    const post = await loadPostRecord(postId);
    const pollId = post?.content.pollId;
    if (!pollId) return false; // reply to a non-poll post → let the normal path handle it

    // Unambiguously a vote from here — consume it regardless of outcome.

    // A vote on a REMOTE poll we mirror is its origin's to count; the origin's
    // next `Update(Question)` carries it in the tally.
    if (post?.federation != null) return true;

    // The poll owner may have turned fediverse sharing off — drop it silently.
    if (!(await isLocalPostOwnerSharingEnabled(postId))) {
      logger.debug('[Federation] dropped poll vote because sharing is disabled');
      return true;
    }

    // Resolve the remote voter to a native Oxy user (syncs the actor, like handleLike).
    const voterOxyUserId = await actorService.resolveActorOxyUserId(actorUri);
    if (!voterOxyUserId) {
      logger.info('[Federation] skipped poll vote from unresolved actor');
      return true;
    }

    const result = await pollVoteService.recordVoteByOptionText(
      String(pollId),
      name,
      voterOxyUserId,
    );
    if (result.ok) {
      logger.debug('[Federation] recorded poll vote');
    } else {
      logger.debug('[Federation] poll vote was not recorded', {
        result: result.reason,
      });
    }
    return true;
  }

  /**
   * `relayedBy` is the community that relayed this `Create` to us (see
   * {@link onRelayedActivity}); absent for a direct delivery.
   */
  private async handleCreate(
    activity: Record<string, unknown>,
    actorUri: string,
    relayedBy?: string,
  ): Promise<void> {
    const object = asRecord(activity.object);
    if (!object) return;
    if (!isApPostObjectType(object.type)) return;

    // Validate the embedded content object before reading its fields by raw
    // access. A Note/Article that fails validation (e.g. missing id) is skipped
    // with a warn rather than processed from a malformed shape.
    const parsedNote = parseNote(object);
    if (!parsedNote.ok) {
      logger.warn('[Federation] skipped Create with invalid embedded object', {
        type: object.type,
        error: summarizeZodError(parsedNote.error),
      });
      return;
    }
    // The validated view of the same object. Only the fields the schema passes
    // through untouched are read from here (`id`, `content`, `url`); everything
    // else stays on the raw record, whose `published` the schema would have
    // coerced from its ISO string to a `Date`.
    const note = parsedNote.data;

    // A remote poll VOTE arrives as a Create(Note) — chosen option in `name`,
    // `inReplyTo` = our poll's Question id, no content — and must be recorded
    // against the Poll BEFORE the follower gate below: a voter need not follow us.
    // Returns true only when this WAS a vote on one of our polls (handled + stop);
    // a genuine reply/post returns false and flows through unchanged.
    if (await this.handlePollVote(object, actorUri)) return;

    // A Create addressed to a community HOSTED HERE (its `audience`, or a
    // `to`/`cc` naming it) is the community's to take and relay (FEP-1b12), with
    // no follower needed. Not for a copy another community relayed to us: that
    // one is filed under the relaying community.
    const addressedCommunity = relayedBy ? null : await addressedLocalCommunity(object);

    // Only process a Note some local user asked for: it replies to or mentions
    // one of our users, or its author — or the community that relayed it — is
    // followed here. The in-memory check first.
    const isFollowed = (remoteActorUri: string) =>
      existsFollow({ remoteActorUri, direction: 'outbound', statuses: ['accepted'] });
    let importReason: FederationImportReason;
    if (addressedCommunity) importReason = 'inbox_community';
    else if (addressesLocalUsers(object)) importReason = 'inbox_mention';
    else if (await isFollowed(actorUri)) importReason = 'inbox_follow';
    else if (relayedBy && (await isFollowed(relayedBy))) importReason = 'inbox_community';
    else return;

    // Dedup by activityId — and by the upstream post it names, so the same post
    // another transport already delivered is not stored twice. A copy from
    // another transport is MERGED into that post (below), once.
    const [existingPost] = await getDb()
      .select({ id: posts.id, activityId: posts.federationActivityId })
      .from(posts)
      .where(postMatchesFederatedObjectSql(note.id))
      .limit(1);
    if (existingPost) {
      await observeFederationImportReason([existingPost.id], importReason);
      const newCopy =
        existingPost.activityId !== note.id &&
        !(await findRecordedTransportCopies([note.id])).has(note.id);
      if (!newCopy) return;
    }

    // Everything the inbox keeps was asked for (the gate above): counted, never judged.
    if (!existingPost) countImportAdmission('activitypub_inbox', importReason, 'requested');

    // The Oxy link is MANDATORY: a federated post must carry a real Oxy author.
    // An actor that is missing or not yet linked (Oxy unreachable when it was
    // resolved) throws `ActorResolutionPendingError`, so the BullMQ job fails
    // and retries with backoff; the post is never stored with a null author.
    const actor = await actorService.getOrFetchActor(actorUri);
    const authorOxyUserId = requireActorOxyUserId(actor, actorUri, `Create ${note.id}`);

    const post = await buildPostFromNote({
      note: object,
      activity,
      activityId: note.id,
      author: { ...actor, uri: actorUri, oxyUserId: authorOxyUserId },
      importReason,
      ingestPath: 'inbox',
      relayedBy,
      importQuoted: (uri) => outboxSyncService.ensureQuotedNote(uri),
    });
    if (post.skip) {
      logSkippedNote('Create', post);
      return;
    }
    const { audience, mentions: mentionResult } = post;

    // A reply joins its local thread: `parentPostId` is the parent's id and
    // `threadId` the thread ROOT's (the native reply rule). A parent not yet
    // imported is backfilled (bounded) so the reply is not orphaned.
    const threadLink = post.inReplyToUri
      ? await outboxSyncService.ensureFederatedReplyLink(post.inReplyToUri)
      : null;

    // The same upstream post from another transport: one post, merged. Nothing
    // below runs for it — the post, its notifications and its thread exist.
    if (existingPost) {
      await absorbNoteCopy(existingPost.id, post, threadLink);
      return;
    }

    // The community HOSTED HERE the post is written in: the one it is addressed
    // to, or — for a reply — its thread's. A member its moderators banned is
    // refused outright, silently (a throw would retry the job forever). The
    // community relays the post only when it speaks for its own actor alone: the
    // signature proved who delivered it, `isSelfConsistentActivity` that they
    // claim nobody else's post. Otherwise it is filed as any federated post is.
    const localCommunity =
      addressedCommunity ??
      (threadLink
        ? await resolveLocalCommunityActor(await communityOfPost(threadLink.parentPostId))
        : null);
    if (
      localCommunity &&
      (await isBannedFromCommunity(localCommunity.oxyUserId, authorOxyUserId))
    ) {
      logger.debug('[Federation] dropped a post by a member banned from the community');
      return;
    }
    const relayingCommunity =
      localCommunity && isSelfConsistentActivity(activity, actorUri) ? localCommunity : null;

    const createdPost = await storeNotePost(post, {
      parentPostId: threadLink?.parentPostId,
      threadId: threadLink?.threadId,
      communityOxyUserId: relayingCommunity?.oxyUserId,
    });

    // The community relays the member's Create to its own followers.
    if (relayingCommunity) await relayToCommunityFollowers(relayingCommunity, activity);

    // A direct message tells the local users it is addressed to, once each, and
    // nobody else — no reply or mention notice besides.
    if (audience.visibility === PostVisibility.DIRECT) {
      await this.notifyLocalPrivateMentionRecipients(
        audience.localRecipients,
        authorOxyUserId,
        createdPost.id,
        threadLink?.parentPostId ? 'reply' : 'post',
      );
      logger.debug('[Federation] stored federated private mention');
      return;
    }

    // A federated reply to a LOCAL post notifies the parent owner exactly like a
    // native reply (`type:'reply'`, entityId = the new reply post). Only reached
    // when this Create is genuinely new — the `federation.activityId` dedup above
    // returns early on a redelivery, so a redelivery never re-notifies.
    // `threadLink` is set only for replies, and the parent owner's sharing
    // consent was already enforced above; the helper skips a mirrored remote
    // parent (a federated author has no Mention inbox).
    const repliedToIds = threadLink?.parentPostId
      ? await this.notifyLocalPostOwnerOfEngagement(
          threadLink.parentPostId,
          authorOxyUserId,
          'reply',
          createdPost.id,
          'reply',
        )
      : [];

    // Notify LOCAL @mentioned users exactly like a native mention. Only reached on
    // a genuinely-new Create (the dedup gate returns early on a redelivery), so a
    // redelivered Create never re-notifies. Federated mentions are stored on the
    // post but not notified (no Mention inbox). The parent's authors were just
    // told about this reply, and a Mastodon reply always mentions them — they are
    // left out rather than notified twice for one post.
    // An account that replied to or mentioned someone here is worth mirroring.
    if (repliedToIds.length > 0 || mentionResult.localIds.length > 0) {
      crawlRemoteGraphForInteraction(actorUri);
    }
    if (mentionResult.localIds.length > 0) {
      await this.notifyLocalMentionedUsers(
        mentionResult.localIds,
        mentionResult.ids.length,
        authorOxyUserId,
        createdPost.id,
        threadLink?.parentPostId ? 'reply' : 'post',
        repliedToIds,
      );
    }

    // CROSS-POST EQUIVALENCE, last and best-effort.
    //
    // A creator publishing the same photo and caption to Instagram and to
    // Threads reaches us as two Notes on two actors, and both are stored — they
    // have independent permalinks, replies, likes, edits and moderation state.
    // What a reader should see is one card, so this asks whether the post that
    // just landed is a variant of something already held, and marks the
    // non-preferred one. It never throws and never gates the ingest: the post is
    // stored and visible either way, and a miss costs one duplicate card, which
    // the reconciliation one-shot picks up.
    await detectCrosspostEquivalence({
      postId: createdPost.id,
      declaredOriginalUrls: declaredOriginalUrls(object),
    });

    logger.debug('[Federation] stored federated post');
  }

  private async handleDelete(activity: Record<string, unknown>, actorUri: string): Promise<void> {
    const objectId =
      typeof activity.object === 'string' ? activity.object : asRecord(activity.object)?.id;
    // An id that cannot be stored names nothing here, and querying it could only
    // fail — every time it is retried.
    if (!isStorableUri(objectId) || !isStorableUri(actorUri)) return;

    // An account deleting ITSELF (`Delete { actor: X, object: X }`): tombstoned
    // now, as a 410 on the actor's next fetch would. Only the verified signer
    // can name itself, so no other actor can delete an account.
    if (objectId === actorUri) {
      await actorService.tombstoneGoneActor(actorUri);
      logger.debug('[Federation] tombstoned self-deleted actor');
      return;
    }

    const removal = await this.removeDeliveredPost(objectId, actorUri);
    if (removal.outcome !== 'deleted') return;

    // A community hosted here that relayed the post relays its retraction.
    const community = await resolveLocalCommunityActor(removal.communityOxyUserId);
    if (community) {
      await relayToCommunityFollowers(community, referenceOnlyDelete(activity, actorUri, objectId));
    }
  }

  /**
   * Take back a post its origin removed: an inbound `Delete`, or a removal an
   * on-demand read saw there (`../originEngagement/postCheck`). Only a post the
   * actor delivered, never one a person here owns now, and the replies written
   * here stay. Throws when Oxy cannot say who owns it, so the caller retries.
   */
  async removeDeliveredPost(objectId: string, actorUri: string): Promise<DeliveredPostRemoval> {
    // The object id is public and remote-controlled. Authorize directly against
    // the actor URI stamped when the post was ingested, using the actor whose
    // HTTP signature was verified rather than trusting activity.actor or a
    // best-effort actor-cache lookup.
    // `postMatchesFederatedObjectSql`: the object, or the post holding the
    // upstream post it names. The ownership half: only a post the signing actor
    // delivered matches — stamped with it, merged from a copy it delivered, or
    // stored with no actor at all under an object id inside the actor's own path.
    // The object half picks the row through its index; ownership only filters it.
    const actorlessUnderActor = actorlessPostOfActorSql(actorUri);
    const ownedByActor = and(
      postMatchesFederatedObjectSql(objectId),
      or(deliveredByActorSql(actorUri), actorlessUnderActor),
    );
    const [post] = await getDb()
      .select({
        id: posts.id,
        actorUri: posts.federationActorUri,
        oxyUserId: posts.oxyUserId,
        // Whether the row itself is the signer's actorless one. A copy the signer
        // delivered also matches above, and does not make the row theirs.
        actorlessOwn: sql<boolean>`coalesce(${actorlessUnderActor ?? sql`false`}, false)`,
        communityOxyUserId: posts.communityOxyUserId,
      })
      .from(posts)
      .where(ownedByActor)
      .limit(1);
    if (!post) return { outcome: 'not-found' };

    // Another transport still asserts this upstream post: only this copy goes.
    if (await releaseTransportCopy(post.id, objectId)) {
      logger.debug('[Federation] released one transport copy of a merged post');
      return { outcome: 'released' };
    }

    // A Move or an identity projection re-owns a source's posts to a person here:
    // their old server can no longer remove them. Where that cannot be settled
    // (`isAccountHere`), this throws and the activity is retried.
    if (
      post.oxyUserId &&
      (await isAccountHere(post.oxyUserId, { stampedBySigner: post.actorUri === actorUri }))
    ) {
      logger.info('[Federation] kept a post a person here owns despite a remote Delete');
      return { outcome: 'kept' };
    }

    // `null` claims a row stored with no actor, and only the signer's own one.
    const deleted = await deleteFederatedPostSubtree(
      post.id,
      post.actorUri ?? (post.actorlessOwn ? null : actorUri),
    );
    if (deleted !== 'deleted') return { outcome: deleted };
    logger.debug('[Federation] deleted federated post');
    return { outcome: 'deleted', communityOxyUserId: post.communityOxyUserId };
  }

  /**
   * Inbound Like. Records the like with the SAME native structure as a local
   * like (a `Like` doc) and keeps `stats.likesCount` in lockstep: the counter
   * moves +1 only when a NEW Like doc is actually inserted. Redelivered Like
   * activities are no-ops (the unique `{userId, postId}` index makes the insert
   * idempotent). Skips entirely when the post or the federated user can't be
   * resolved, so the count only ever reflects real, listable likers.
   */
  private async handleLike(activity: Record<string, unknown>, actorUri: string): Promise<void> {
    const objectId =
      typeof activity.object === 'string' ? activity.object : asRecord(activity.object)?.id;
    if (!objectId || typeof objectId !== 'string') return;

    const postId = await resolvePostIdFromObjectUri(objectId);
    if (!postId) return;

    if (!(await isLocalPostOwnerSharingEnabled(postId))) {
      logger.debug('[Federation] dropped Like because sharing is disabled');
      return;
    }

    const likerOxyUserId = await actorService.resolveActorOxyUserId(actorUri);
    if (!likerOxyUserId) {
      logger.info('[Federation] skipped Like from unresolved actor');
      return;
    }

    const { changed } = await materializeEngagementRelationship({
      kind: 'like',
      userId: likerOxyUserId,
      postId,
    });
    if (!changed) return;
    logger.debug('[Federation] recorded Like');
    crawlRemoteGraphForInteraction(actorUri);

    // Notify the local owner exactly like a native like. Only reached after a
    // NEW Like doc was inserted — a redelivered Like returns on the duplicate-key
    // path above, so a redelivery never re-notifies.
    await this.notifyLocalPostOwnerOfEngagement(postId, likerOxyUserId, 'like', postId, 'post');
  }

  /**
   * Inbound Announce (boost). Records EVERY booster relationally as a native
   * boost Post (`type:'boost'`, `boostOf:<local post _id>`, author = booster
   * Oxy user), deduped by the Announce `federation.activityId`. `stats.boostsCount`
   * moves +1 only when a NEW boost Post is created (no unconditional increment),
   * so the counter always equals the number of real boost records. Skips when the
   * booster or the boosted post can't be resolved.
   *
   * Feed visibility stays follow-gated naturally: feeds query `followingIds`, so
   * creating a boost Post for a non-followed booster populates the boost list and
   * count without flooding anyone's feed.
   */
  private async handleAnnounce(activity: Record<string, unknown>, actorUri: string): Promise<void> {
    // A community relaying a member's activity, or a boost (`apRelay.ts`). A
    // relayed `Create` nobody here asked for is not even verified (`inboundGate`);
    // the other relayed types only act on what is already held.
    const announced = await resolveAnnouncedActivity(
      activity,
      actorUri,
      INBOX_RELAYED_TYPES,
      (embedded, type) =>
        type === 'Create'
          ? admitInbound('relay', () => {
              const object = asRecord(embedded.object);
              return judgeRelayedCreate({
                relayerUri: actorUri,
                authorUri: extractActorUri(embedded.actor),
                statesAudience:
                  object !== null && (object.to !== undefined || object.cc !== undefined),
                addressesLocal: object !== null && addressesLocalUsers(object),
              });
            })
          : Promise.resolve(true),
    );
    if (announced.kind === 'dropped') {
      logger.debug('[Federation] dropped Announce', { result: announced.reason });
      return;
    }
    if (announced.kind === 'activity') {
      await this.onRelayedActivity(announced.activity, announced.actorUri, actorUri);
      return;
    }
    const announcedUri = announced.objectUri;

    // A boost targets the announced post's owner — resolved separately from
    // `importAnnounce`'s own resolution below since the gate must run BEFORE
    // any booster-actor resolution or boost-record creation. `null` (not yet
    // mirrored locally, or a genuinely remote post) skips the gate: there is
    // no local owner to protect.
    const announcedPostId = await resolvePostIdFromObjectUri(announcedUri);
    if (announcedPostId && !(await isLocalPostOwnerSharingEnabled(announcedPostId))) {
      logger.debug('[Federation] dropped Announce because sharing is disabled');
      return;
    }

    // Nothing is resolved or imported for a boost nobody here asked for: a
    // followed booster or a local target (`inboundGate`).
    const admitted = await admitInbound('announce', () =>
      judgeBoost({ boosterUri: actorUri, targetUri: announcedUri, targetPostId: announcedPostId }),
    );
    if (!admitted) return;

    // Record every booster as a real, listable user — resolve first and skip
    // when unresolvable so we never move the counter without a backing record.
    const reposterOxyUserId = await actorService.resolveActorOxyUserId(actorUri);
    if (!reposterOxyUserId) {
      logger.info('[Federation] skipped Announce from unresolved actor');
      return;
    }

    // importAnnounce creates the native boost Post (deduped by Announce id) and
    // increments stats.boostsCount in lockstep only when a new boost is created.
    // Persist the verified signer as the boost owner. The JSON-level
    // `activity.actor` is untrusted and may deliberately name another actor.
    const created = await outboxSyncService.importAnnounce(
      { ...activity, actor: actorUri },
      announcedUri,
      reposterOxyUserId,
    );
    if (created) {
      logger.debug('[Federation] imported boost');
      if (announcedPostId) crawlRemoteGraphForInteraction(actorUri);

      // Notify the local owner exactly like a native boost. Only reached when a
      // NEW boost Post was created (`importAnnounce` returns false on a
      // redelivered Announce), so a redelivery never re-notifies. `announcedPostId`
      // is the pre-resolved LOCAL post id; when null the boosted object is remote
      // (no local owner to notify), and the helper additionally skips mirrored
      // remote posts.
      if (announcedPostId) {
        await this.notifyLocalPostOwnerOfEngagement(
          announcedPostId,
          reposterOxyUserId,
          'boost',
          announcedPostId,
          'post',
        );
      }
    }
  }

  /**
   * A relayed activity, verified by {@link resolveAnnouncedActivity}: processed
   * exactly as if `actorUri` — the member who wrote it — had delivered it, so
   * every authorization below scopes to the member and never to the community.
   * `relayerUri` (the community) only widens the follow gate of a `Create` and
   * vouches for the post's community.
   */
  private async onRelayedActivity(
    activity: Record<string, unknown>,
    actorUri: string,
    relayerUri: string,
  ): Promise<void> {
    switch (primaryApType(activity.type)) {
      case 'Create':
        await this.handleCreate(activity, actorUri, relayerUri);
        break;
      case 'Update':
        await this.handleUpdate(activity, actorUri, relayerUri);
        break;
      case 'Delete':
        await this.handleDelete(activity, actorUri);
        break;
      case 'Like':
        await this.handleLike(activity, actorUri);
        break;
      case 'Undo':
        await this.handleUndoContent(activity.object, actorUri);
        break;
    }
  }

  /**
   * An edit an on-demand read saw at the origin (`../originEngagement/postCheck`),
   * applied exactly as the actor's `Update` would be, to a post that actor
   * delivered. Nothing is relayed: no activity arrived to relay.
   *
   */
  async applyObservedEdit(
    object: Record<string, unknown>,
    actorUri: string,
  ): Promise<NoteEditOutcome | ObservedEditRefusal> {
    const objectActivityId = object.id;
    if (typeof objectActivityId !== 'string' || !isStorableUri(objectActivityId)) return 'skipped';
    if (!parseNote(object).ok || isOversizedApNote(object)) return 'skipped';
    if (!apAddressees(object.to, object.cc).some(isApPublicAddressee)) return 'not-public';
    const [existingPost] = await findDeliveredPost(objectActivityId, actorUri);
    if (!existingPost) return 'not-found';
    if (!representsPost(object, existingPost)) return 'incomplete';
    return this.applyNoteEdit({
      existingPost,
      object,
      objectActivityId,
      activity: { type: 'Update', actor: actorUri, object, to: object.to, cc: object.cc },
      actorUri,
      editActor: await actorService.getOrFetchActor(actorUri),
      observed: true,
    });
  }

  /**
   * Rewrite the held post `existingPost` from its edited `object`, unless a person
   * here owns it now. Throws when Oxy cannot say who owns it, so an inbound
   * activity is retried.
   */
  private async applyNoteEdit({
    existingPost,
    object,
    objectActivityId,
    activity,
    actorUri,
    editActor,
    observed,
  }: NoteEdit): Promise<NoteEditOutcome> {
    // Resolved unconditionally, and reused: the owner id here, and the
    // re-classification's `actorType` below.
    const ownerOxyUserId = existingPost.oxyUserId ?? editActor?.oxyUserId ?? null;
    // The rule of a `Delete` (`removeDeliveredPost`): a Move or an identity
    // projection re-owns a source's posts to a person here, whose old server may
    // no longer change them, in any way.
    const stampedBySigner = existingPost.federation?.actorUri === actorUri;
    if (ownerOxyUserId && (await isAccountHere(ownerOxyUserId, { stampedBySigner }))) {
      logger.info('[Federation] kept a post a person here owns despite a remote edit');
      return 'kept';
    }
    // A poll's tallies and close arrive as an `Update(Question)` that edits
    // nothing else: it carries no `updated` (Mastodon stamps that only on an
    // edit). It refreshes the poll and leaves the post as it was.
    const pollChoices = object.updated === undefined ? extractApPoll(object) : null;
    if (pollChoices && (await refreshFederatedPostPoll(existingPost.id, pollChoices))) {
      logger.debug('[Federation] refreshed federated poll');
      return 'poll';
    }
    // A post merged from several transports is the merge of all their copies:
    // an edit is this copy's new content, merged by the same rules.
    if ((await loadTransportCopies(existingPost.id)).length > 0) {
      const editor = requireActorOxyUserId(editActor, actorUri, `Update ${objectActivityId}`);
      const edited = await buildPostFromNote({
        note: object,
        activity,
        activityId: objectActivityId,
        author: { ...editActor, uri: actorUri, oxyUserId: editor },
        importReason: 'inbox_follow',
        ingestPath: 'inbox',
        unrequestedMedia: unrequestedEdit(existingPost.content.media),
        importQuoted: (uri) => outboxSyncService.ensureQuotedNote(uri),
      });
      if (edited.skip) {
        logSkippedNote('Update', edited);
        return 'skipped';
      }
      await absorbNoteCopy(existingPost.id, edited, null, { edited: true });
      return 'merged';
    }
    // Re-resolve the edited Note's @mentions the SAME way as fresh ingest so an
    // edit's mentions stay correct: each `Mention` tag → federated/local Oxy user
    // id, the in-content anchors rewritten to `[mention:<id>]` placeholders.
    const mentionResult = await resolveInboundMentions(object);
    const noteObject = applyMentionPlaceholders(object, mentionResult.anchorMap);

    // Extract the edited body through the SAME shared logic as fresh ingest —
    // contentMap fallback, hashtag normalization, media materialization, and
    // CW/sensitive passthrough — so an edited contentMap-only / CW / all-hashtag
    // note keeps its body instead of being blanked. Edit semantics differ from
    // Create: NO empty-note guard here — an Update applies its consistently
    // extracted fields (set when present, unset when the edit removed them),
    // never skips/deletes.
    const built = await buildFederatedNoteContentForEdit(noteObject, ownerOxyUserId, {
      activityId: objectActivityId,
      actorUri,
      identityDomain: identityDomainOfActor(editActor),
      ingestPath: 'update',
      unrequested: unrequestedEdit(existingPost.content.media),
    });

    const derivedType =
      built.media.length > 0
        ? built.media.some((m) => m.type === 'video')
          ? PostType.VIDEO
          : PostType.IMAGE
        : PostType.TEXT;

    // A read is not an instruction: without content of its own it changes nothing.
    if (
      observed &&
      !built.variants.some((variant) => variant.text.trim().length > 0) &&
      built.media.length === 0 &&
      built.attachments.length === 0
    ) {
      return 'skipped';
    }

    if (built.customEmojiRemoved && !hasStorableContent(built)) {
      const deleted = await deleteFederatedPostSubtree(existingPost.id, actorUri);
      if (deleted !== 'deleted') return 'skipped';
      logger.debug('[Federation] deleted custom-emoji-only edited post');
      return 'removed';
    }

    // The body and every array the edit carries are REPLACED wholesale, never
    // merged — which is what the `$set`/`$unset` pair expressed and what
    // `replacePostContent` does natively (it deletes the child rows and
    // re-inserts them in one transaction). Three consequences, all intended:
    // the new body lands, a language the author dropped from the edit
    // disappears with it, and any machine translation cached against the OLD
    // body is discarded — a translation of text that no longer exists is worse
    // than no translation.
    //
    // `isEdited` is the top-level column, never a loose `metadata.isEdited`
    // key; the schema has one edited flag and this is it.
    // RE-CLASSIFY the edited body, exactly as the native edit path does
    // (`controllers/posts/updatePost.ts`).
    //
    // Without this an Update replaced the content and left the classification
    // describing the body it replaced — permanently, since nothing else ever
    // revisits a federated post. A remote author who rewrote an `es` post into
    // `en` kept `language: 'es'` and `classification_languages: ['es']` forever,
    // and every language-conditional path downstream believed it: the discovery
    // predicate would admit that post for a Spanish reader who cannot read a
    // word of it. The topics, trend terms and spam/quality scores went stale the
    // same way.
    //
    // The declaration handling mirrors the native path for the same reason
    // stated there: only a REAL declaration is fed back in, so a rewritten body
    // is re-detected rather than pinned to the language it used to be in. Here
    // that declaration is the edit's own AP fields — `language` plus every
    // `contentMap` key — which is what fresh ingest reads too.
    const editSignals = await baselineContentClassifier.classify({
      text: built.variants[0]?.text ?? '',
      hashtags: built.hashtags,
      language: extractApLanguage(object),
      languages: extractApLanguages(object),
      renditions: built.variants,
      sensitive: built.sensitive,
      isFederated: true,
      instanceDomain: getRemoteHost(actorUri),
      bodyOnly: !existingPost.quoteOf && !carriesMoreThanBody(object, actorUri),
      // The RSS/bridge/bot-mirror spam signal: leaving it undefined would score
      // an edited bot mirror as ordinary prose.
      actorType: editActor?.type,
    });
    // The origin's declared tag yields to a language the classifier resolved
    // against it, exactly as on create (`toStoredContent`).
    const editVariants = applyDetectedPrimaryTag(built.variants, editSignals.languages[0]);

    await updatePostRecord(existingPost.id, {
      hashtags: built.hashtags,
      isEdited: true,
      metadata: { isSensitive: built.sensitive },
      // Every reset field is NAMED because `updatePostRecord` merges a partial:
      // an unnamed Stage-B field would keep describing the previous body.
      postClassification: {
        status: POST_CLASSIFICATION_PENDING,
        attempts: 0,
        topics: editSignals.topics,
        topicRefs: [],
        languages: editSignals.languages,
        region: editSignals.region,
        hashtagsNorm: editSignals.hashtagsNorm,
        trendTerms: editSignals.trendTerms,
        sensitive: editSignals.sensitive,
        scores: editSignals.scores,
        version: editSignals.version,
        sentiment: 'neutral',
        intent: 'other',
        confidence: 0,
        classifiedAt: new Date(editSignals.classifiedAt),
      },
    });
    await getDb()
      .update(posts)
      .set({
        type: derivedType,
        federationSensitive: built.sensitive,
        federationSpoilerText: built.summary ?? null,
        // The AP protocol language field follows the re-derived primary. Left
        // unset when the edit resolves to no language at all, so an
        // undetectable body does not erase a language that was correct.
        ...(editSignals.languages[0] != null ? { language: editSignals.languages[0] } : {}),
        updatedAt: new Date(),
      })
      .where(eq(posts.id, existingPost.id));

    // The edit's mention allowlist REPLACES the old one wholesale, mirroring the
    // body: dropping a mention from the text drops it from `mentions` too, so the
    // stored ids always match the `[mention:<id>]` placeholders now in the body.
    await replacePostContent(
      existingPost.id,
      {
        ...existingPost.content,
        variants: editVariants.length > 0 ? editVariants : undefined,
        title: built.title,
        linkUrl: built.linkUrl,
        media: built.media.length > 0 ? built.media : undefined,
        attachments: built.attachments.length > 0 ? built.attachments : undefined,
      },
      mentionResult.ids,
    );
    // The edit's cards replace the old ones — an edit that dropped a link, or
    // its card, takes the card with it.
    await storeRemoteLinkPreviews(existingPost.id, built.linkPreviews);
    // An edit can add, change or remove the poll.
    if (ownerOxyUserId) await syncFederatedPoll(existingPost.id, ownerOxyUserId, built.poll);
    // An edit can add links the original never had; warm their cards like any
    // newly-stored body, so the next reader is not the one who asks first.
    enrichIngestedPosts([
      {
        id: existingPost.id,
        content: {
          ...existingPost.content,
          variants: editVariants.length > 0 ? editVariants : undefined,
        },
      },
    ]);
    // AN EDIT CAN END AN EQUIVALENCE. A Threads post that grows three
    // paragraphs the Instagram caption never had is no longer the same piece
    // of writing, and continuing to collapse it because the ORIGINAL versions
    // matched would hide text the author just wrote. Re-decided against the
    // stored body, so a split makes the variant visible again rather than
    // leaving a card nobody can reach.
    await reevaluateClusterForPost(existingPost.id);

    logger.debug('[Federation] updated federated post');
    // Its cached public page shows the edit now, not after `s-maxage`. Never throws.
    if (existingPost.visibility === 'public' && existingPost.status === 'published') {
      await purgePostPages([existingPost.id], 'edit');
    }

    // Notify only NEWLY-added local mentions (diff against the post's prior
    // mentions), so a redelivered/unchanged Update never re-notifies while an
    // edit that adds a mention still reaches that user. Only meaningful when the
    // post already exists locally and has a resolved author.
    if (ownerOxyUserId && mentionResult.localIds.length > 0) {
      const priorMentionIds = new Set(normalizeMentionIds(existingPost.mentions));
      const newLocalIds = mentionResult.localIds.filter((id) => !priorMentionIds.has(id));
      if (newLocalIds.length > 0) {
        await this.notifyLocalMentionedUsers(
          newLocalIds,
          // The EDIT'S full mention set, not the newly-added slice: an edit that
          // adds one name to a 30-name broadcast leaves it a broadcast.
          mentionResult.ids.length,
          ownerOxyUserId,
          existingPost.id,
          existingPost.parentPostId ? 'reply' : 'post',
        );
      }
    }
    return 'rewritten';
  }

  private async handleUpdate(
    activity: Record<string, unknown>,
    actorUri: string,
    relayedBy?: string,
  ): Promise<void> {
    const object = asRecord(activity.object);
    if (!object) return;

    if (isApPostObjectType(object.type)) {
      // Validate the edited content object before reading its fields by raw
      // access; skip a malformed edit with a warn.
      const parsedNote = parseNote(object);
      if (!parsedNote.ok) {
        logger.warn('[Federation] skipped Update with invalid embedded object', {
          type: object.type,
          error: summarizeZodError(parsedNote.error),
        });
        return;
      }

      // `object.id` is raw, remote-controlled AP JSON. Require a real string
      // BEFORE it becomes a query value. It is a bound parameter here rather
      // than an interpolated document, so the NoSQL-operator-injection shape
      // (`{ $gt: '' }` widening an equality match) is no longer expressible at
      // all — but the barrier stays because a non-string id is meaningless
      // regardless of store, and it is the recognized CodeQL sanitizer.
      const objectActivityId = object.id;
      if (typeof objectActivityId !== 'string' || objectActivityId.length === 0) return;
      // The same size rule as a Create: the post stays as it was.
      if (isOversizedApNote(object)) {
        logSkippedNote('Update', { skip: true, reason: 'oversized' });
        return;
      }

      // An Update may only edit a post the SENDING actor delivered
      // (`findDeliveredPost`).
      // The sender is resolved only for a post held here (`inboundGate`): an
      // unheld one takes the Create path, which resolves it after its own gate.
      // Until that is enforced the two reads run together, as they always have.
      const resolveAfterLookup = config.federation.inboundGate === 'enforce';
      const [[existingPost = null], eagerActor] = await Promise.all([
        findDeliveredPost(objectActivityId, actorUri),
        resolveAfterLookup ? null : actorService.getOrFetchActor(actorUri),
      ]);
      await admitInbound('update', async () =>
        existingPost
          ? { admit: true, reason: 'held-post' }
          : { admit: false, reason: 'update-unknown-post' },
      );
      // A previously rejected Create has no dedup row. If a later Update makes
      // that same object representable, run the normal Create path against its
      // current state; all follower, actor, content and notification guards are
      // thereby identical to a first delivery.
      if (!existingPost) {
        await this.handleCreate(activity, actorUri, relayedBy);
        return;
      }
      captureOriginTotals('activitypub', [
        { objectUri: objectActivityId, counts: activityPubCounts(object), post: 'stored' },
      ]);
      const editActor = resolveAfterLookup
        ? await actorService.getOrFetchActor(actorUri)
        : eagerActor;
      const outcome = await this.applyNoteEdit({
        existingPost,
        object,
        objectActivityId,
        activity,
        actorUri,
        editActor,
      });
      if (outcome !== 'rewritten') return;

      // A community hosted here relays its member's edit (`Announce { Update }`),
      // under the same rule as their Create: only an activity that speaks for its
      // own actor alone, and never one another community relayed to us.
      const community = relayedBy
        ? null
        : await resolveLocalCommunityActor(existingPost.communityOxyUserId);
      if (community && isSelfConsistentActivity(activity, actorUri)) {
        await relayToCommunityFollowers(community, activity);
      }
    } else if (isApActorType(object.type)) {
      // Profile update — re-fetch the actor to get updated data.
      //
      // Every AS2 actor type, not the `Person | Service | Application` subset
      // this used to name: `Group` and `Organization` are ordinary actors that
      // edit their profiles like any other, and dropping their Update applied
      // NOTHING with no error — a Lemmy community's renames and avatar changes
      // never landed here. It also became load-bearing the moment a channel
      // started federating as `Organization`: without this, a Mention channel's
      // profile edit would not propagate to another Mention instance.
      if (!(await admitInbound('update', () => judgeProfileUpdate(actorUri)))) return;
      await actorService.fetchRemoteActor(actorUri);
      logger.debug('[Federation] updated federated actor');
    }
  }
}

export const inboxProcessingService = new InboxProcessingService();
export default inboxProcessingService;

/**
 * The shared inbound dispatcher. The engine validates the untrusted activity, owns
 * the follow protocol (Follow / Accept / Undo(Follow) / Reject — bridging the Oxy
 * edge via the identity adapter, recording the AP-side follow row via the store
 * adapter, sending the Accept via the delivery service), and hands every content
 * verb to Mention's {@link InboxProcessingService.onContentActivity}. Everything
 * app-specific is wired here.
 */
/**
 * After an outbound follow was accepted: when the actor is a keyed transport of
 * an account (bird.makeup), fix that account's handoff now (`./transportHandoff`).
 * Never fails the Accept — the handoff is also written on the account's next post.
 */
async function handoffOnAccept(remoteActorUri: string, accepted: boolean): Promise<boolean> {
  if (!accepted) return accepted;
  try {
    const actor = await findActorByUri(remoteActorUri);
    if (actor) await recordHandoffOnAccept(actor);
  } catch (err) {
    logger.warn('[Federation] could not record the transport handoff on Accept', { err });
  }
  return accepted;
}

const inboundDispatcherConfig: InboundDispatcherConfig = {
  // Mention's instance domain policy (own AP domains + Oxy identity apex +
  // `FEDERATION_BLOCKED_DOMAINS`). The engine applies it to the verified origin of
  // every inbound activity, so suspending an instance here actually stops it
  // syncing INTO Mention rather than only stopping us from fetching from it.
  isBlockedDomain,
  // Validate the untrusted activity against Mention's zod inbound schema, then
  // normalize the primary type (some servers send `type` as an array). The engine
  // owns the drop-with-warn behaviour; this only reports the verdict + summary.
  validateActivity: (activity) => {
    const parsed = parseInboundActivity(activity);
    if (!parsed.ok) return { ok: false, summary: summarizeZodError(parsed.error) };
    // The schema permits `type` as a single string OR an array; normalize to the
    // primary string. A validated activity always yields one, but guard for the
    // type — an empty/absent primary type is an activity we cannot dispatch.
    const type = primaryApType(parsed.data.type);
    if (!type) return { ok: false, summary: 'missing activity type' };
    return { ok: true, type };
  },
  identity: {
    // `resolveOxyUser` reaches the `server` singleton lazily (load-time cycle),
    // hence the wrapper rather than a bare reference.
    resolveUserByUsername: (username) => resolveOxyUser(username),
    bridgeFollow: (followerOxyUserId, localUserId) =>
      bridgeFollowEdge(followerOxyUserId, localUserId, 'follow'),
    bridgeUnfollow: (followerOxyUserId, localUserId) =>
      bridgeFollowEdge(followerOxyUserId, localUserId, 'unfollow'),
  },
  consent: { isSharingEnabledFromUser: (user) => isFediverseSharingEnabledFromUser(user) },
  actorResolver: { getOrFetchActor: (actorUri) => actorService.getOrFetchActor(actorUri) },
  follows: {
    upsertInboundAccepted: async (localUserId, remoteActorUri, activityId) => {
      const result = await upsertInboundAccepted(localUserId, remoteActorUri, activityId);
      // A new follower here is an account worth mirroring (24h cooldown inside).
      crawlRemoteGraphForInteraction(remoteActorUri);
      return result;
    },
    findInboundFollow: async (remoteActorUri, localUserId) => {
      const follow = await findInboundFollow(remoteActorUri, localUserId || undefined);
      if (
        config.federation.actorDomain === MENTION_MOVE_SOURCE &&
        follow?.activityId?.startsWith(MOVE_FOLLOW_ID_PREFIX)
      )
        return null;
      return follow === null ? null : { _id: follow.id, localUserId: follow.localUserId };
    },
    deleteFollowById: (id) => deleteFollowById(String(id)),
    findActorOxyUserId: async (uri) => {
      const actor = await findActorByUri(uri);
      return actor?.oxyUserId ?? null;
    },
    // Accept (string ref / Follow object): match the outbound-pending row by its
    // activity id, or ANY pending row for this actor. Two methods so the engine
    // reproduces the exact original fallback (string ref tries id THEN any-pending;
    // a Follow object with an id tries id ONLY). Both write exactly ONE row —
    // `updateOne` semantics — which matters for the id-less fallback: two local
    // users may have a pending follow to the same actor, and one Accept answers
    // one of them.
    // An accepted follow of a keyed transport fixes the account's handoff at
    // this instant (`./transportHandoff`).
    markOutboundAcceptedByActivityId: async (remoteActorUri, activityId) =>
      handoffOnAccept(
        remoteActorUri,
        await markOutboundAcceptedByActivityId(remoteActorUri, activityId),
      ),
    markOutboundAcceptedAnyPending: async (remoteActorUri) =>
      handoffOnAccept(remoteActorUri, await markOutboundAcceptedAnyPending(remoteActorUri)),
    markOutboundRejected: (remoteActorUri, activityId) =>
      markOutboundRejected(remoteActorUri, activityId || undefined),
  },
  delivery: {
    sendAccept: (localOxyUserId, localUsername, followActivityId, remoteActorUri) =>
      deliveryService.sendAccept(localOxyUserId, localUsername, followActivityId, remoteActorUri),
    sendReject: (localOxyUserId, localUsername, followActivityId, remoteActorUri) =>
      deliveryService.sendReject(localOxyUserId, localUsername, followActivityId, remoteActorUri),
  },
  // A community hosted here refuses a follower its moderators banned: the
  // Follow is answered with Reject and no edge is written (`community_bans`).
  refusesFollower: (localUserId, followerOxyUserId) =>
    isBannedFromCommunity(localUserId, followerOxyUserId),
  // Fail-soft: the Oxy edge is already committed, so a notification failure must
  // never fail (and thus retry) the follow. Imported lazily — `notificationUtils`
  // reaches the `server` singleton, and this module is itself pulled in by `server`.
  onInboundFollowAccepted: async (localUserId, followerOxyUserId, _actorUri) => {
    try {
      const { createNotification } = await import('../../utils/notificationUtils.js');
      await createNotification({
        recipientId: localUserId,
        actorId: followerOxyUserId,
        type: 'follow',
        entityId: followerOxyUserId,
        entityType: 'profile',
      });
    } catch (err) {
      logger.warn('[Federation] follow notification failed', {
        error: err,
      });
    }
  },
  // Fire-and-forget: backfill the newly-followed actor's recent posts after Accept.
  onOutboundFollowAccepted: async (actorUri) => {
    const actor = await findActorByUri(actorUri);
    if (actor) {
      outboxSyncService.syncOutboxPosts(actor, 20, 'followed_outbox').catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        logger.warn('[Federation] failed to sync outbox after accept', {
          error: message,
        });
      });
    }
  },
  onContentActivity: (activity, verifiedActorUri) =>
    inboxProcessingService.onContentActivity(activity, verifiedActorUri),
  // Account migration: Oxy decides, Mention adopts the old account (`move.service.ts`).
  onMove: applyInboundMove,
  logger: {
    debug: (message) => logger.debug(message),
    info: (message) => logger.info(message),
    warn: (message, detail) =>
      detail === undefined ? logger.warn(message) : logger.warn(message, detail),
  },
};

const inboundDispatcher = createInboundDispatcher(inboundDispatcherConfig);

function moveFollowDispatcher(
  accountId: string,
  storedFollowId: string,
  tx: Transaction,
  delivery = inboundDispatcherConfig.delivery,
  actorResolver = inboundDispatcherConfig.actorResolver,
) {
  return createInboundDispatcher({
    ...inboundDispatcherConfig,
    delivery,
    actorResolver,
    onInboundFollowAccepted: undefined,
    identity: {
      ...inboundDispatcherConfig.identity,
      async resolveUserByUsername(username) {
        const account = await resolveOxyUser(username);
        return account && String(account._id || account.id) === accountId ? account : null;
      },
    },
    refusesFollower: (target, follower) => isBannedFromCommunity(target, follower, tx),
    follows: {
      ...inboundDispatcherConfig.follows,
      upsertInboundAccepted: (localId, remoteActor) =>
        upsertInboundAccepted(localId, remoteActor, storedFollowId, tx),
      findInboundFollow: async (remoteActor) => {
        const edge = await findInboundFollow(remoteActor, accountId, tx);
        return edge?.activityId === storedFollowId
          ? { _id: edge.id, localUserId: edge.localUserId }
          : null;
      },
      deleteFollowById: (id) => deleteFollowById(String(id), tx),
      findActorOxyUserId: async (uri) => (await findActorByUri(uri, tx))?.oxyUserId ?? null,
    },
  });
}

/**
 * The migration inbox calls this only after checking the signature and the
 * exact destination actor. The newer Follow replaces the old row atomically.
 * The response goes directly through this identity's signer after commit.
 */
export async function processMoveDestinationFollow(
  accountId: string,
  activity: Record<string, unknown>,
  verifiedActor: string,
  follow: NonNullable<ReturnType<typeof readMoveFollow>>,
): Promise<void> {
  if (isBlockedDomain(new URL(verifiedActor).hostname)) return;
  const remote =
    follow.type === 'Follow' ? await actorService.getOrFetchActor(verifiedActor) : null;
  const inbox = remote?.inboxUrl ?? remote?.sharedInboxUrl;
  if (follow.type === 'Follow' && !inbox) throw new Error('Move follower inbox is unavailable');
  let accept: Record<string, unknown> | undefined;
  await withMoveFollowLock(accountId, verifiedActor, async (tx) => {
    const dispatcher = moveFollowDispatcher(
      accountId,
      `${MOVE_FOLLOW_ID_PREFIX}${follow.id}`,
      tx,
      {
        sendAccept: async () => {
          const responseId = createHash('sha256')
            .update(verifiedActor)
            .update('\0')
            .update(follow.id)
            .digest('hex');
          accept = {
            '@context': AP_CONTEXT,
            id: `${follow.target}/accepts/${responseId}`,
            type: 'Accept',
            actor: follow.target,
            object: { id: follow.id, type: 'Follow', actor: verifiedActor, object: follow.target },
          };
        },
        sendReject: async () => undefined,
      },
      { getOrFetchActor: async () => remote },
    );
    await dispatcher.processInboxActivity(activity, verifiedActor);
  });
  if (
    accept &&
    inbox &&
    !(await deliveryService.deliverActivity(accept, inbox, accountId, follow.username))
  ) {
    throw new Error('Unable to deliver the Move follow Accept');
  }
}
