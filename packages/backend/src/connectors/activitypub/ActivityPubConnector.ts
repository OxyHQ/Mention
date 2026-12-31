import type { FederationImportReason } from '../../db/schema/federationImports';
import type { PostContent } from '@mention/shared-types';
import type {
  NetworkConnector,
  NetworkId,
  NormalizedExternalActor,
  LocalDeleteEventPayload,
  LocalNetworkEvent,
  LocalPostEventPayload,
  FetchPostsOptions,
  FetchPostsResult,
} from '@oxy.so/federation';
import { withEngineId, type FederatedActorRecord } from '../../db/federation/actorRecord';
import { findActorByUri, findActorByUriOrAcct } from '../../db/federation/actorRepository';
import { observeOxySource } from '../oxyIdentity';
import { isAbsoluteHttpUrl } from '../shared/url';
import { actorService } from './actor.service';
import { deliverSignedActivity, deliveryService } from './delivery.service';
import {
  communityPostObjectId,
  federateCommunityBan,
  federateCommunityRemoval,
  federateCommunityUnban,
  resolveCommunityAudiences,
} from './communityRelay';
import {
  followService,
  type NoteSourcePost,
  type NoteReplyContext,
  type NoteMentionContext,
  type NotePollContext,
  type NoteQuoteContext,
  type NoteCommunityContext,
} from './follow.service';
import { outboxSyncService } from './outbox.service';
import { inboxProcessingService } from './inbox.service';
import { FEDERATION_ENABLED, isBlockedDomain } from './constants';
import { normalizeFederatedAcct, domainFromAcct } from './helpers';
import { isOutboxMarkedUnavailable } from './outboxSyncCooldown';
import {
  isPermanentlyUnavailableOutboxReason,
  PERMANENTLY_UNAVAILABLE_OUTBOX_REASONS,
  type OutboxSyncResult,
  type OutboxSyncOptions,
  type OutboxSyncFailureReason,
  type ProfileOutboxOptions,
} from './outbox.service';

// Re-export the outbox failure-reason contract from its owning sub-service so a
// single import site (`activityPubConnector` + these helpers) serves every
// caller that used to read them from the deleted FederationService facade.
export {
  isOutboxMarkedUnavailable,
  isPermanentlyUnavailableOutboxReason,
  PERMANENTLY_UNAVAILABLE_OUTBOX_REASONS,
  type OutboxSyncResult,
  type OutboxSyncOptions,
  type OutboxSyncFailureReason,
};

/**
 * A `post.delete` payload as Mention sends it: a deleted PRIVATE MENTION also
 * carries its recipients, captured before the row (and its `post_recipients`)
 * went, so its retraction reaches the people it was sent to and nobody else.
 */
export interface MentionDeleteEventPayload extends LocalDeleteEventPayload {
  directRecipients?: string[];
}

/**
 * The app↔SDK id translation, in the ONE place the seam is crossed inbound.
 *
 * `@oxy.so/federation`'s event payloads spell a post's id `_id` (the package is
 * shared with other apps and keeps that spelling). Mention's post id is `posts.id`, a uuid v7 string, so every
 * Mention-owned shape below this line — `NoteSourcePost` included — says `id`.
 * Translating here rather than at each `followService` call keeps the foreign
 * spelling from leaking into the Note builders, and leaves exactly one line to
 * delete when the federation package renames the field.
 */
function toNoteSource(
  post: LocalPostEventPayload<PostContent>,
): NoteSourcePost & { visibility: string } {
  return { ...post, id: String(post._id) };
}

/**
 * The `<local>@<domain>` identity a BRIDGED actor row is held under, or
 * `undefined` for the ordinary actor whose identity is its own protocol acct.
 *
 * `networkAcct` is the cached Oxy `canonicalAcct`; Mention never derives it.
 * `acct`, `uri` and `domain` keep addressing the bridge.
 */
function bridgedIdentity(
  actor: FederatedActorRecord,
): { federatedUsername: string; instanceDomain: string } | undefined {
  const networkAcct = actor.networkAcct;
  if (!networkAcct) return undefined;
  const instanceDomain = domainFromAcct(networkAcct);
  return instanceDomain === undefined
    ? undefined
    : { federatedUsername: networkAcct, instanceDomain };
}

/**
 * The ActivityPub (Mastodon/fediverse) network connector.
 *
 * Two responsibilities:
 *
 *  (a) It ABSORBS the public API of the former `FederationService` facade —
 *      every method other modules call (actor resolution, outbox backfill,
 *      outbound delivery, follow lifecycle, inbox processing) — by delegating to
 *      the four sub-service singletons. Call sites that historically used
 *      `federationService.*` now use `activityPubConnector.*`, 1:1.
 *
 *  (b) It implements the network-neutral {@link NetworkConnector} contract so the
 *      connector registry can fan out outbound events to it and (later) resolve
 *      handles across networks uniformly.
 *
 * The private key never leaves Oxy; protocol specifics live in the sub-services.
 */
class ActivityPubConnector implements NetworkConnector<PostContent> {
  readonly id: NetworkId = 'activitypub';
  /** A private mention federates as a Note addressed to its recipients only. */
  readonly deliversDirectPosts = true;

  get enabled(): boolean {
    return FEDERATION_ENABLED;
  }

  // ============================================================
  // NetworkConnector contract
  // ============================================================

  /**
   * True for a fediverse handle (`@user@host` / `user@host`) on a non-local
   * domain, or an absolute actor URI on a non-local host.
   */
  matches(subject: string): boolean {
    const normalized = normalizeFederatedAcct(subject);
    if (normalized) {
      const domain = domainFromAcct(normalized);
      return Boolean(domain && !isBlockedDomain(domain));
    }
    if (isAbsoluteHttpUrl(subject)) {
      try {
        return !isBlockedDomain(new URL(subject).hostname.toLowerCase());
      } catch {
        return false;
      }
    }
    return false;
  }

  /**
   * The actor URI a follow or unfollow is addressed to. `matches` accepts a
   * handle, but the delivery engine only takes a URL: a known actor is read from
   * the store, anything else is WebFingered, and a handle that resolves to no
   * actor is an error rather than a silent no-op.
   */
  private async followTargetUri(target: string): Promise<string> {
    if (isAbsoluteHttpUrl(target)) return target;
    const acct = normalizeFederatedAcct(target);
    const known = acct ? await findActorByUriOrAcct(acct) : null;
    const actorUri = known?.uri ?? (acct ? await actorService.resolveWebFinger(acct) : null);
    if (!actorUri) throw new Error('Fediverse handle did not resolve to an ActivityPub actor');
    return actorUri;
  }

  /**
   * Whether this instance refuses the origin of an actor URI (a published block,
   * or one of our own domains): nothing is delivered to it.
   */
  isBlockedActorUri(actorUri: string): boolean {
    try {
      return isBlockedDomain(new URL(actorUri).hostname.toLowerCase());
    } catch {
      return true;
    }
  }

  /**
   * Whether an actor is gone for good: Mention holds it tombstoned, or Oxy's read
   * of it answers 410. Any other answer is not that, and a read that fails
   * rejects.
   */
  async isActorGone(actorUri: string): Promise<boolean> {
    if ((await findActorByUri(actorUri))?.suspended) return true;
    return (await observeOxySource({ actorUri, protocol: 'activitypub' })).status === 410;
  }

  /** Fetch + normalize a remote actor profile by its actor URI. */
  async fetchProfile(externalId: string): Promise<NormalizedExternalActor | null> {
    const actor = await actorService.fetchRemoteActor(externalId);
    return actor ? this.normalizeActor(actor) : null;
  }

  /**
   * Backfill a remote actor's outbox. ActivityPub outbox sync is a side-effecting
   * DB backfill (it inserts/dedupes posts into Postgres, read back via the
   * `/federation/actor/posts` route), so this advances the opaque outbox cursor
   * and returns it; the imported posts are not echoed back in-band.
   */
  async fetchPosts(externalId: string, opts: FetchPostsOptions = {}): Promise<FetchPostsResult> {
    const actor = await actorService.getOrFetchActor(externalId);
    if (!actor?.outboxUrl) return { posts: [] };
    // Forward the incoming opaque cursor as `startPageUrl` so pagination advances:
    // `fetchPosts` returns `result.nextCursor?.url`, and `syncOutboxPostsDetailed`
    // resumes at `startPageUrl` (validated same-origin against the outbox). Absent
    // cursor → first page.
    const result = await outboxSyncService.syncOutboxPostsDetailed(actor, {
      limit: opts.limit ?? 20,
      startPageUrl: opts.cursor,
      importReason: 'requested_profile',
    });
    return { posts: [], cursor: result.nextCursor?.url };
  }

  /** Deliver a local domain event outbound to the fediverse. */
  async deliver(event: LocalNetworkEvent<PostContent>): Promise<void> {
    switch (event.kind) {
      case 'post.create':
        await followService.federateNewPost(
          toNoteSource(event.post),
          event.actorOxyUserId,
          event.actorUsername,
        );
        break;
      case 'post.boost':
        // A boost federates as an Announce of the original's canonical AP id,
        // delivered to the booster's followers + (federated original) its author.
        await followService.federateRepost(event.boost, event.actorOxyUserId, event.actorUsername);
        break;
      case 'post.unboost':
        await followService.federateUndoRepost(
          event.boost,
          event.actorOxyUserId,
          event.actorUsername,
        );
        break;
      case 'post.update':
        // An edit re-federates the Note as an Update (with an `updated` stamp),
        // preserving the reply enrichment via the shared Note builder.
        await followService.federateUpdate(
          toNoteSource(event.post),
          event.actorOxyUserId,
          event.actorUsername,
        );
        break;
      case 'post.delete':
        // A deletion broadcasts a Delete(Tombstone) of the post's canonical AP id
        // to the deleter's followers.
        await followService.federateDelete(
          {
            id: String(event.post._id),
            communityOxyUserId: event.post.communityOxyUserId,
            directRecipients: (event.post as MentionDeleteEventPayload).directRecipients,
          },
          event.actorOxyUserId,
          event.actorUsername,
        );
        break;
      case 'post.like':
        // A like of a FEDERATED post sends a Like to the origin author's inbox
        // only (never fanned out to the liker's followers). Local-post likes no-op.
        await followService.federateLike(event.like, event.actorOxyUserId, event.actorUsername);
        break;
      case 'post.unlike':
        await followService.federateUndoLike(event.like, event.actorOxyUserId, event.actorUsername);
        break;
      case 'actor.update':
        // A Mention-owned profile change (e.g. the banner) rebroadcasts the full
        // actor document as an Update(Person) to remote followers.
        await deliveryService.federateActorUpdate(event.actorOxyUserId, event.actorUsername);
        break;
      case 'follow.add': {
        // Sends a Follow activity + records the outbound FederatedFollow. The
        // `pending` it returns is surfaced by the route via the actor's
        // `manuallyApprovesFollowers` flag (route reads it post-deliver).
        const actorUri = await this.followTargetUri(event.targetActorUri);
        const { success } = await deliveryService.sendFollow(
          event.localOxyUserId,
          event.localUsername,
          actorUri,
        );
        // A refused Follow sent nothing; answering the caller "followed" would
        // leave them believing in a follow the remote server never heard of.
        if (!success) throw new Error('ActivityPub Follow was not sent');
        break;
      }
      case 'follow.remove':
        await deliveryService.sendUndoFollow(
          event.localOxyUserId,
          event.localUsername,
          await this.followTargetUri(event.targetActorUri),
        );
        break;
      default: {
        const exhaustive: never = event;
        throw new Error(
          `ActivityPubConnector: unhandled local event ${JSON.stringify(exhaustive)}`,
        );
      }
    }
  }

  /**
   * Deliver a `post.create` to the acting account's followers AND to the remote
   * followers of `audienceOxyUserIds` — the OTHER local accounts taking part in
   * the same batch-composed thread.
   *
   * **This makes those instances KNOW about the entry; it does not make it reach
   * their users.** Mastodon inserts a status into home timelines by looking up
   * the STATUS AUTHOR's own followers on that instance
   * (`FanOutOnWriteService#deliver_to_all_followers!` →
   * `@status.account.followers_for_local_distribution`), so delivering B's entry
   * to an instance because someone there follows A does not put it in that
   * person's timeline. What it does buy is completeness: the instance holds the
   * whole conversation, so opening the thread shows every part of it instead of
   * a chain with holes. Do not read this as reach — it is not.
   *
   * Only `post.create` has an audience to widen; every other event kind falls
   * through to the ordinary {@link deliver}.
   */
  async deliverToExtraAudiences(
    event: LocalNetworkEvent<PostContent>,
    audienceOxyUserIds: string[],
    options: { durable?: boolean } = {},
  ): Promise<void> {
    if (event.kind !== 'post.create') {
      await this.deliver(event);
      return;
    }
    await followService.federateNewPost(
      // The SDK→app half of the id translation, through the SAME `toNoteSource`
      // {@link deliver} uses — a `LocalPostEventPayload` says `_id`, and every
      // Note builder below this line reads `id`.
      toNoteSource(event.post),
      event.actorOxyUserId,
      event.actorUsername,
      {
        extraAudienceOxyUserIds: audienceOxyUserIds,
        ...(options.durable ? { throwOnError: true } : {}),
      },
    );
  }

  /**
   * Delivery boundary for durable callers. Existing outbound callers retain
   * the best-effort {@link deliver} semantics; engagement events use strict
   * FollowService variants so a queue failure reaches the engagement outbox.
   */
  async deliverDurably(event: LocalNetworkEvent<PostContent>): Promise<void> {
    switch (event.kind) {
      case 'post.create':
        await followService.federateNewPost(
          toNoteSource(event.post),
          event.actorOxyUserId,
          event.actorUsername,
          { throwOnError: true },
        );
        return;
      case 'post.boost':
        await followService.federateRepost(event.boost, event.actorOxyUserId, event.actorUsername, {
          throwOnError: true,
        });
        return;
      case 'post.like':
        await followService.federateLikeStrict(
          event.like,
          event.actorOxyUserId,
          event.actorUsername,
        );
        return;
      case 'post.unlike':
        await followService.federateUndoLikeStrict(
          event.like,
          event.actorOxyUserId,
          event.actorUsername,
        );
        return;
      case 'follow.add': {
        // In the delivery queue before this resolves: a caller that exits right
        // after (a one-shot) cannot lose the Follow to background work. The
        // engine rejects, with the row as it was, when no queue took it.
        const { success } = await deliveryService.sendFollow(
          event.localOxyUserId,
          event.localUsername,
          await this.followTargetUri(event.targetActorUri),
          { durable: true },
        );
        // Refused before queueing (a blocked origin, federation off).
        if (!success) throw new Error('ActivityPub Follow was not queued');
        return;
      }
      case 'follow.remove':
        // The Undo is in the delivery queue before the row goes; the engine
        // rejects, with the row untouched, when it cannot be queued.
        await deliveryService.sendUndoFollow(
          event.localOxyUserId,
          event.localUsername,
          await this.followTargetUri(event.targetActorUri),
          { durable: true },
        );
        return;
      default:
        await this.deliver(event);
    }
  }

  /** Map a stored {@link FederatedActorRecord} to the network-neutral shape. */
  private normalizeActor(actor: FederatedActorRecord): NormalizedExternalActor {
    const bridged = bridgedIdentity(actor);
    return {
      network: 'activitypub',
      externalId: actor.uri,
      handle: actor.acct,
      // For an ordinary AP actor the acct IS the canonical `user@domain` Oxy
      // username and the stored `domain` is its instance host. For a BRIDGED one
      // they are the PROTOCOL address and nothing more — the identity is on the
      // network it was re-labelled onto, and `handle` above keeps the address.
      federatedUsername: bridged?.federatedUsername ?? actor.acct,
      instanceDomain: bridged?.instanceDomain ?? actor.domain,
      // Display names are owned by the Oxy API (`name.displayName`); a federated
      // actor row carries no local name copy.
      avatarUrl: actor.avatarUrl,
      bannerUrl: actor.headerUrl,
      bio: actor.summary,
      // Unknown is sent as nothing, never as a zero the bridge would store.
      followersCount: actor.followersCount ?? undefined,
      followingCount: actor.followingCount ?? undefined,
      postsCount: actor.postsCount ?? undefined,
      oxyUserId: actor.oxyUserId ?? undefined,
    };
  }

  // ============================================================
  // Absorbed FederationService facade — actor resolution
  // (delegated to ActorService)
  // ============================================================

  resolveWebFinger(acct: string): Promise<string | null> {
    return actorService.resolveWebFinger(acct);
  }

  fetchRemoteActor(
    actorUri: string,
    forceAvatarRefresh = false,
    acctHint?: string,
  ): Promise<FederatedActorRecord | null> {
    return actorService.fetchRemoteActor(actorUri, forceAvatarRefresh, acctHint);
  }

  getOrFetchActor(actorUri: string): Promise<FederatedActorRecord | null> {
    return actorService.getOrFetchActor(actorUri);
  }

  refreshActorInBackground(actorUri: string, existing?: FederatedActorRecord): void {
    // `withEngineId` because the resolver is generic over the record shape it
    // stores, and that shape carries the engine's `_id` alias. Nothing on THIS
    // path reads it — the recency/incompleteness skip only looks at
    // `lastFetchedAt` and the profile fields — so the alias is here purely to
    // satisfy the generic, and callers keep passing plain records.
    actorService.refreshActorInBackground(actorUri, existing && withEngineId(existing));
  }

  // ============================================================
  // Absorbed FederationService facade — outbox backfill
  // (delegated to OutboxSyncService)
  // ============================================================

  syncOutboxPosts(
    actor: Pick<FederatedActorRecord, 'outboxUrl' | 'acct' | 'uri' | 'followersUrl'> & {
      oxyUserId?: string;
      type?: string;
    },
    limit = 20,
    importReason: FederationImportReason = 'unknown_outbox',
  ): Promise<number> {
    return outboxSyncService.syncOutboxPosts(actor, limit, importReason);
  }

  syncOutboxPostsDetailed(
    actor: Pick<FederatedActorRecord, 'outboxUrl' | 'acct' | 'uri' | 'followersUrl'> & {
      oxyUserId?: string;
      type?: string;
    },
    limitOrOptions: number | OutboxSyncOptions = 20,
  ): Promise<OutboxSyncResult> {
    return outboxSyncService.syncOutboxPostsDetailed(actor, limitOrOptions);
  }

  /** A profile view's outbox sync; see {@link OutboxSyncService.syncProfileOutbox}. */
  syncProfileOutbox(
    actor: FederatedActorRecord,
    options: ProfileOutboxOptions,
  ): Promise<OutboxSyncResult> {
    return outboxSyncService.syncProfileOutbox(actor, options);
  }

  syncFeaturedPost(
    actor: Pick<FederatedActorRecord, 'uri' | 'featuredUrl' | 'oxyUserId'>,
  ): Promise<void> {
    return outboxSyncService.syncFeaturedPost(actor);
  }

  /**
   * Deliver a local user's vote on a REMOTE poll to the poll's author (Mastodon's
   * vote shape). A local poll has nothing to deliver. Best-effort; never throws.
   */
  federatePollVote(
    pollPostId: string,
    option: { id: string; text: string },
    voterOxyUserId: string,
  ): Promise<void> {
    return followService.federatePollVote(pollPostId, option, voterOxyUserId);
  }

  markOutboxBackfillUnavailable(
    actor: Pick<FederatedActorRecord, 'id' | 'outboxUrl'>,
    reason?: string,
  ): Promise<void> {
    return outboxSyncService.markOutboxBackfillUnavailable(actor, reason);
  }

  // ============================================================
  // Absorbed FederationService facade — delivery + follow lifecycle
  // (delegated to FollowService)
  // ============================================================

  deliverActivity(
    activity: Record<string, unknown>,
    targetInbox: string,
    senderOxyUserId: string,
    senderUsername: string,
  ): Promise<boolean> {
    return deliverSignedActivity(activity, targetInbox, senderOxyUserId, senderUsername);
  }

  queueDelivery(
    activity: Record<string, unknown>,
    targetInbox: string,
    senderOxyUserId: string,
  ): Promise<void> {
    return deliveryService.queueDelivery(activity, targetInbox, senderOxyUserId);
  }

  deliverToFollowers(
    activity: Record<string, unknown>,
    senderOxyUserId: string,
    senderUsername: string,
  ): Promise<void> {
    return deliveryService.deliverToFollowers(activity, senderOxyUserId, senderUsername);
  }

  buildCreateNoteActivity(
    post: NoteSourcePost,
    username: string,
    reply?: NoteReplyContext,
    mentions?: NoteMentionContext,
    poll?: NotePollContext,
    quote?: NoteQuoteContext,
    community?: NoteCommunityContext,
    commerceLinks: readonly string[] = [],
  ): Record<string, unknown> {
    return followService.buildCreateNoteActivity(
      post,
      username,
      reply,
      mentions,
      poll,
      quote,
      community,
      commerceLinks,
    );
  }

  /** The AP object id a post is known by on the fediverse (see `communityRelay.ts`). */
  communityPostObjectId(postId: string): Promise<string | null> {
    return communityPostObjectId(postId);
  }

  /** A moderator's removal of a post from a community hosted here, relayed by it. */
  federateCommunityRemoval(params: Parameters<typeof federateCommunityRemoval>[0]): Promise<void> {
    return federateCommunityRemoval(params);
  }

  /** A community's `Block` of the person it banned. */
  federateCommunityBan(
    communityOxyUserId: string,
    bannedOxyUserId: string,
    reason: string | null,
  ): Promise<void> {
    return federateCommunityBan(communityOxyUserId, bannedOxyUserId, reason);
  }

  /** The `Undo(Block)` of a lifted community ban. */
  federateCommunityUnban(communityOxyUserId: string, bannedOxyUserId: string): Promise<void> {
    return federateCommunityUnban(communityOxyUserId, bannedOxyUserId);
  }

  /**
   * The community each post is written in, for a PULL surface (the
   * outbox, `featured`, the per-post dereference), so a fetched Note names the
   * same `audience` a pushed one does. One batched identity read.
   */
  async resolveCommunityContextByPost(
    posts: ReadonlyArray<Pick<NoteSourcePost, 'id' | 'communityOxyUserId'>>,
  ): Promise<Map<string, NoteCommunityContext>> {
    const actors = await resolveCommunityAudiences(posts.map((post) => post.communityOxyUserId));
    const contexts = new Map<string, NoteCommunityContext>();
    for (const post of posts) {
      const actor = post.communityOxyUserId ? actors.get(post.communityOxyUserId) : undefined;
      if (actor) contexts.set(post.id, { actorUri: actor.actorUri });
    }
    return contexts;
  }

  /**
   * Resolve a post's reply addressing (`inReplyTo` + parent-author `Mention`) for
   * a PULL surface (the per-post dereference route). Null when the post is not a
   * reply or the parent is unresolvable (fail-soft). The push path resolves this
   * internally in {@link FollowService.federateNewPost}, unioning the parent
   * author's inbox into delivery.
   */
  resolveReplyContext(post: NoteSourcePost): Promise<NoteReplyContext | null> {
    return followService.resolveReplyContext(post);
  }

  /**
   * Resolve a single post's @mention addressing (mention anchors + `Mention` tags
   * + remote `cc`) for a PULL surface (the per-post dereference route). Null when
   * the post mentions nobody or nothing resolves. The push path resolves this
   * internally in {@link FollowService.federateNewPost}, unioning mentioned remote
   * users' inboxes into delivery.
   */
  resolveMentionContext(post: NoteSourcePost): Promise<NoteMentionContext | null> {
    return followService.resolveMentionContext(post);
  }

  /**
   * Batch-resolve @mention addressing for MANY posts by one author (the outbox
   * page / featured collection) in the same two batched reads a single post costs.
   * Keyed by post id; a post that mentions nobody is absent from the map.
   */
  resolveMentionContextByPost(posts: NoteSourcePost[]): Promise<Map<string, NoteMentionContext>> {
    return followService.resolveMentionContextByPost(posts);
  }

  /**
   * Resolve a single post's poll addressing (the AP `Question` fields) for a PULL
   * surface (the per-post dereference route). Null when the post is not a poll.
   * The push path resolves this internally in {@link FollowService.federateNewPost}.
   */
  resolvePollContext(post: NoteSourcePost): Promise<NotePollContext | null> {
    return followService.resolvePollContext(post);
  }

  /**
   * Batch-resolve poll addressing for MANY posts (the outbox page / featured
   * collection) in ONE Poll read. Keyed by post id; a non-poll post is absent
   * from the map.
   */
  resolvePollContextByPost(posts: NoteSourcePost[]): Promise<Map<string, NotePollContext>> {
    return followService.resolvePollContextByPost(posts);
  }

  /**
   * Resolve a single post's quote reference (the quoted object's canonical AP id →
   * the FEP-044f/FEP-e232 quote fields + Link tag) for a PULL surface (the per-post
   * dereference route). Null when the post is not a quote or the quoted post is
   * unresolvable. The push path resolves this internally in
   * {@link FollowService.federateNewPost}.
   */
  resolveQuoteContext(post: NoteSourcePost): Promise<NoteQuoteContext | null> {
    return followService.resolveQuoteContext(post);
  }

  /**
   * Batch-resolve quote references for MANY posts (the outbox page / featured
   * collection), deduping the unique quoted post ids. Keyed by post id; a
   * non-quote post is absent from the map.
   */
  resolveQuoteContextByPost(posts: NoteSourcePost[]): Promise<Map<string, NoteQuoteContext>> {
    return followService.resolveQuoteContextByPost(posts);
  }

  federateNewPost(
    post: NoteSourcePost & { visibility: string },
    senderOxyUserId: string,
    senderUsername: string,
  ): Promise<void> {
    return followService.federateNewPost(post, senderOxyUserId, senderUsername);
  }

  sendAccept(
    localOxyUserId: string,
    localUsername: string,
    followActivityId: string,
    remoteActorUri: string,
  ): Promise<void> {
    return deliveryService.sendAccept(
      localOxyUserId,
      localUsername,
      followActivityId,
      remoteActorUri,
    );
  }

  // ============================================================
  // Absorbed FederationService facade — inbox processing
  // (delegated to InboxProcessingService)
  // ============================================================

  processInboxActivity(activity: Record<string, unknown>, verifiedActorUri: string): Promise<void> {
    return inboxProcessingService.processInboxActivity(activity, verifiedActorUri);
  }
}

export const activityPubConnector = new ActivityPubConnector();
export default activityPubConnector;
