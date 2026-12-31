/**
 * Explicit, fully-typed job payloads for the federation BullMQ queues.
 *
 * Payloads carry only plain JSON-serializable data — BullMQ persists them in
 * Redis, so no ORM rows with live references, class instances, or functions may be placed
 * here.
 */

/** Inbound activity awaiting `processInboxActivity`. */
export interface InboxJobData {
  /** The raw ActivityPub activity object as received and verified. */
  activity: Record<string, unknown>;
  /** The actor URI that was cryptographically verified against the signature. */
  verifiedActorUri: string;
  /** Extra waits a removal has been given (`queue/inboxRemoval`). */
  removalRetries?: number;
  /** Set on a finished job whose data was let go (`queue/capacity`). */
  stripped?: true;
}

/** Outbound signed delivery to a single remote inbox. */
export interface DeliveryJobData {
  /** The ActivityPub activity to deliver. */
  activityJson: Record<string, unknown>;
  /** Absolute URL of the destination inbox (or shared inbox). */
  targetInbox: string;
  /** Oxy user id of the local sender (used to resolve signing key + username). */
  senderOxyUserId: string;
  /** Set on a finished job whose data was let go (`queue/capacity`). */
  stripped?: true;
}

/** Discriminator for which periodic federation task a repeatable job runs. */
export type PeriodicTaskName =
  | 'refreshStaleActors'
  | 'syncFollowedActorsPosts'
  | 'syncRecentOutboxBackfills'
  | 'runMediaCacheWorker'
  | 'runMediaCacheEviction'
  | 'computeInterestScores'
  | 'flushEndorsementOutbox'
  | 'flushAffinityEvents'
  | 'syncInstagramFollowedAccounts'
  | 'drainFederatedMediaDeletions'
  | 'runFederatedBannerMirrors'
  | 'syncOxyFileReferences'
  | 'syncOxyMediaChanges'
  | 'syncRemoteGraphMirror';

/** Payload for a periodic (repeatable) federation maintenance job. */
export interface PeriodicJobData {
  task: PeriodicTaskName;
}

/**
 * One-off Delete(actor) + follower teardown dispatched when a user turns
 * fediverse sharing OFF. `nonce` is used only to key the dedupe jobId
 * (`enqueueSharingCleanup`) — `runSharingCleanup` mints its own nonce for the
 * Delete activity's `id`.
 */
export interface SharingCleanupJobData {
  oxyUserId: string;
  username: string;
  nonce: string;
}

/** One Instagram Graph sync of one actor (see `connectors/instagram/sync.ts`). */
export interface InstagramGraphSyncJobData {
  actorId: string;
  trigger: 'profile_view' | 'follow';
}

/**
 * Converge one follow pair that did not (`services/federation/followSync/`). Only
 * the pair travels: what it is owed is read from Oxy when the job runs.
 */
export interface FollowSyncJobData {
  followerId: string;
  targetId: string;
}

/** Retry Oxy ffprobe/sharp metadata copy onto a post's content.media[]. */
export interface MediaMetadataEnrichJobData {
  postId: string;
}

/**
 * Erase the account named by one recorded Oxy account event. Only the event id
 * travels: everything else is read from `account_erasures`, the durable record.
 */
export interface AccountErasureJobData {
  eventId: string;
}

/** Notify the subscribers of `authorId` that `postId` was published. */
export interface SubscriberNotificationJobData {
  postId: string;
  authorId: string;
}

/** Why a post page is purged from the edge; a metric and log label only. */
export type PostPagePurgeReason =
  'delete' | 'edit' | 'moderation' | 'author_hidden' | 'author_erased';

/**
 * Why federated media is purged from the edge (`services/media/mediaEdgePurge.ts`);
 * a metric and log label only. Each is a policy removal: a moderation restrict,
 * a blocked domain (the content purge, or the proxy refusing a blocked host), an
 * account erased.
 */
export type MediaEdgePurgeReason = 'media_moderation' | 'media_domain_block' | 'media_erasure';

/**
 * Why a profile page is purged from the edge; a metric and log label only. An account erased, or one
 * whose profile changed (a rename, a new bio: the old handle's page must stop saying what it said).
 */
export type ProfilePagePurgeReason = 'account_erased' | 'profile_changed';

/**
 * One edge-purge job: the pages of up to 30 posts (one prefix each), one author
 * whose public pages are swept if Mention no longer shows the author
 * (`services/webshell/authorPostPagePurge.ts`), or up to 100 federated-media
 * cache tags in ONE zone, so that every job is at most one Cloudflare call.
 */
export type PostPageEdgePurgeJobData =
  | { kind: 'posts'; postIds: string[]; reason: PostPagePurgeReason }
  | { kind: 'author'; oxyUserId: string }
  | { kind: 'profiles'; handles: string[]; reason: ProfilePagePurgeReason }
  | { kind: 'media'; zoneId: string; tags: string[]; reason: MediaEdgePurgeReason };

/**
 * Drain one Bluesky repository's queued writes (`connectors/atproto/outbound/repoQueue.ts`).
 * The writes are in the account's list; the job only names the repository.
 */
export interface AtprotoRepoWriteJobData {
  did: string;
  oxyUserId: string;
  /** Times this drain has waited for the repository (`queue/workers`). */
  waits?: number;
}
