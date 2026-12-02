/**
 * Federated profile sync-on-view.
 *
 * Viewing a remote profile is how Mention DISCOVERS that profile's posts: there
 * is no push subscription to an actor we do not follow, so the first time a
 * federated author's profile is opened we resolve the actor and pull their
 * ActivityPub outbox (or, for atproto, their author feed) into local posts.
 *
 * This is a SIDE EFFECT of serving an author feed, not part of building it. The
 * contract with the feed layer is therefore deliberately narrow:
 *
 *   `syncOnProfileView(oxyUserId, viewer)` → `pending`
 *
 * The ONLY request-path work is a single indexed `federated_actors` lookup, plus
 * one Redis admission when the profile view policy is enforced; ALL federation
 * network I/O (Oxy user lookup, actor fetch, outbox sync, media downloads) runs
 * detached. A feed response must never block on remote I/O.
 *
 * `pending: true` tells the client "posts are still being imported" so it shows
 * a loading state and refetches shortly, instead of rendering an empty profile.
 *
 * What a view may start depends on who is looking and on whether anybody here
 * follows the account: `profileViewAdmission.ts`. With the policy enforced,
 * `pending` is only ever reported while a read is starting or running, so a
 * refused or finished view serves what is stored. A known crawler's view starts
 * nothing in any mode and is never `pending`.
 */

import { getErrorStatus, type User } from '@oxy.so/core';
import { and, isNull } from 'drizzle-orm';
import { getDb } from '../db/postgres';
import { activityIdUnderActor } from './activitypub/helpers';
import { posts } from '../db/schema/posts';
import { replacePostAuthorship } from '../db/posts/postRepository';
import type { FederatedActorRecord } from '../db/federation/actorRecord';
import {
  claimAtprotoGraphSync,
  findActorByOxyUserId,
  releaseAtprotoGraphSync,
  setActorOxyUserId,
  stampLastOutboxSyncAt,
} from '../db/federation/actorRepository';
import { config } from '../config';
import { createCache } from '../utils/cache';
import { logger } from '../utils/logger';
import { getServiceOxyClient } from '../utils/oxyHelpers';
import {
  activityPubConnector,
  isPermanentlyUnavailableOutboxReason,
} from './activitypub/ActivityPubConnector';
import { FEDERATION_ENABLED } from './activitypub/constants';
import {
  currentOutboxBackfillStatus,
  isWithinOutboxSyncCooldown,
  shouldForceUntrackedOutboxSync,
} from './activitypub/outboxSyncCooldown';
import { HISTORY_CHEAP_POSTS } from './atproto/accountSync';
import { ATPROTO_ENABLED } from './atproto/constants';
import { syncAtprotoProfileGraph } from './atproto/profileGraph';
import { readAtprotoAccountOnView } from './atproto/viewRead';
import { instagramGraphConnector } from './instagram/InstagramGraphConnector';
import { INSTAGRAM_IDENTITY_DOMAIN } from './instagram/constants';
import { identityDomainOfActor } from './activitypub/identityDomain';
import { connectorRegistry } from './index';
import { trackBackgroundWork } from '../runtime/backgroundWork';
import {
  admitViewRead,
  countProfileView,
  crawlGraphForView,
  finishViewRead,
  isFollowedHere,
  profileViewHost,
  type ProfileViewDecision,
  type ProfileViewer,
} from './profileViewAdmission';

/**
 * Minimum interval between background outbox re-syncs for the same federated
 * actor. Profile views trigger a background outbox sync; without a cooldown
 * every view re-fetches and re-dedupes the entire outbox. Mirrors the
 * ACTOR_REFRESH_MIN_INTERVAL_MS guard used for full-actor refreshes.
 */
const OUTBOX_SYNC_MIN_INTERVAL_MS = 15 * 60 * 1000; // 15 minutes

/**
 * Cached federated actors older than this are refreshed before a profile outbox
 * sync. Profile sync runs off the request path, so it can afford to fetch the
 * actor document first and use the advertised outbox instead of stale guesses.
 */
const FEDERATED_ACTOR_PROFILE_STALE_MS = 24 * 60 * 60 * 1000; // 24 hours

/** Max number of recent outbox posts to pull per background profile sync. */
const OUTBOX_SYNC_LIMIT = 20;

/** Minimum interval between costly atproto starter-pack/feed-reference syncs. */
const ATPROTO_GRAPH_SYNC_MIN_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours

/** Expire abandoned graph-sync claims if a worker dies while the detached task runs. */
const ATPROTO_GRAPH_SYNC_LOCK_TTL_MS = 30 * 60 * 1000; // 30 minutes

/**
 * What became of the read `GET /federation/actor/posts` asked for: started now,
 * already running, finished inside the cooldown, or refused.
 */
export type ActorPostsRead = 'started' | 'running' | 'cooling' | 'refused';

/** What a viewed profile's Oxy account says about its federated identity. */
interface OxyFederationIdentity {
  actorUri?: string;
  acctHint?: string;
}

/**
 * Viewed profiles' Oxy identities, kept for the outbox cooldown. A profile with
 * no actor row — every empty LOCAL profile — has no `lastOutboxSyncAt` to cool
 * down on, so without this each view of it was an Oxy `users.get` that answered
 * "not federated" again. A failed lookup is not cached (it rejects).
 */
const oxyIdentityCache = createCache({
  name: 'FedSyncOxyIdentity',
  ttlSeconds: OUTBOX_SYNC_MIN_INTERVAL_MS / 1000,
});

function resolveOxyFederationIdentity(oxyUserId: string): Promise<OxyFederationIdentity> {
  return oxyIdentityCache.getOrCompute(`fedsync:oxy-identity:v1:${oxyUserId}`, async () => {
    // Federated profile lookup is public — use the service client so it
    // works for unauthenticated viewers and avoids per-request token setup.
    const oxyUser: User = await getServiceOxyClient().users.get(oxyUserId);
    const identity: OxyFederationIdentity = {
      actorUri:
        typeof oxyUser.federation?.actorUri === 'string' ? oxyUser.federation.actorUri : undefined,
      acctHint:
        typeof oxyUser.username === 'string' && oxyUser.username.includes('@')
          ? oxyUser.username
          : undefined,
    };
    logger.info('[FedSync] resolved federated identity', {
      type: oxyUser.type,
      hasActorUri: Boolean(identity.actorUri),
      hasAccountHint: Boolean(identity.acctHint),
    });
    return identity;
  });
}

/**
 * Whether the periodic walk would read the history of this account, were nobody
 * here following it, because somebody once opened it: small and unfinished. An
 * enforced policy leaves that to a follow; the view counts what that skips.
 */
function hasOpenedHistoryLeft(actor: FederatedActorRecord): boolean {
  const { status } = actor.outboxBackfill;
  const postsCount = actor.postsCount ?? 0;
  return (
    postsCount > 0 &&
    postsCount <= HISTORY_CHEAP_POSTS &&
    (status === undefined || status === 'pending' || status === 'failed')
  );
}

function isInstagramIdentity(actor: FederatedActorRecord): boolean {
  return actor.protocol === 'instagram-graph' || instagramGraphConnector.isInstagramIdentity(actor);
}

class FederatedProfileSync {
  /**
   * Entry point for the feed layer: an author feed was just served EMPTY on its
   * first page for `oxyUserId`.
   *
   * Kicks off the background sync (fire-and-forget) and returns whether the
   * feed should be reported as `pending`. Awaits one cheap indexed lookup, and
   * under an enforced policy the admission; never performs remote I/O on the
   * caller's path and never throws.
   */
  async syncOnProfileView(oxyUserId: string, viewer: ProfileViewer): Promise<boolean> {
    if (!FEDERATION_ENABLED && !ATPROTO_ENABLED && !instagramGraphConnector.enabled) return false;

    let cachedActor: FederatedActorRecord | null = null;
    try {
      cachedActor = await findActorByOxyUserId(oxyUserId);
    } catch (error) {
      // A failed actor lookup must not fail the feed — it only costs us the
      // background sync for this view.
      logger.warn('[FedSync] actor lookup failed', error);
      return false;
    }

    // A crawler gets what is stored: no sync, no Oxy lookup, no poll.
    if (viewer.crawler) {
      if (cachedActor) countProfileView('posts', viewer, 'crawler');
      return false;
    }

    if (cachedActor) {
      // Known federated user with no local posts yet → kick off the background
      // outbox sync + actor refresh and tell the client the feed is being
      // populated so it polls, unless a recent sync already proved there are no
      // importable outbox items.
      const read = this.startForKnownActor(oxyUserId, cachedActor, viewer);
      if (config.federation.profileViewPolicy !== 'enforce') {
        return this.shouldReportPending(cachedActor);
      }
      const decision = await read;
      // An Instagram sync only QUEUES inside the view's read, so the read being
      // over does not mean the posts are in.
      const underWay =
        decision === 'run' ||
        decision === 'running' ||
        (decision === 'cooling' &&
          instagramGraphConnector.enabled &&
          isInstagramIdentity(cachedActor));
      return underWay && this.shouldReportPending(cachedActor);
    }

    // No cached actor row. This is either a local user with a genuinely empty
    // feed (the common case — it must stay NOT pending, or every empty local
    // profile would poll) or a federated user we have never resolved. Resolve
    // the identity in the background (a single Oxy lookup, off the request
    // path); if it turns out to be federated, the background task creates the
    // actor row and syncs, and the next fetch sees `pending`/posts.
    trackBackgroundWork(this.runInBackground(oxyUserId, undefined, viewer));
    return false;
  }

  /**
   * Entry point for the feed layer: an author feed was just served WITH posts on
   * its first page for `oxyUserId`.
   *
   * Viewing is the only refresh an account nobody here follows gets: Jetstream
   * and the periodic sync read followed accounts only. Without this, a profile
   * whose posts were imported once stayed frozen at that import. Fire-and-forget:
   * the page is already built, and nothing here touches the request path.
   *
   * A page with posts but no actor row is a local author, so there is no Oxy
   * lookup here; and a profile synced inside the cooldown does no further work,
   * except what a signed-in person is the first to ask for.
   */
  refreshOnProfileView(oxyUserId: string, viewer: ProfileViewer): void {
    if (!FEDERATION_ENABLED && !ATPROTO_ENABLED && !instagramGraphConnector.enabled) return;
    trackBackgroundWork(
      findActorByOxyUserId(oxyUserId)
        .then((actor) => {
          if (!actor) return;
          if (viewer.crawler) {
            countProfileView('posts', viewer, 'crawler');
            return;
          }
          if (isWithinOutboxSyncCooldown(actor.lastOutboxSyncAt, OUTBOX_SYNC_MIN_INTERVAL_MS)) {
            this.readRequestedExtras(actor, viewer);
            return;
          }
          return this.startForKnownActor(oxyUserId, actor, viewer);
        })
        .catch((error) => {
          logger.warn('[FedSync] actor lookup for profile refresh failed', error);
        }),
    );
  }

  /**
   * The read `GET /federation/actor/posts` starts for an actor with nothing
   * stored. It keeps the profile view cooldown in every mode: the stamp of the
   * last sync, and one claim per account across the fleet. Under an enforced
   * policy it draws the signed-out budget like a profile view. `read` runs
   * detached and answers whether the attempt may stamp the cooldown. A crawler's
   * request is refused in every mode.
   */
  async readForActorPosts(
    actor: FederatedActorRecord,
    viewer: ProfileViewer,
    read: () => Promise<boolean>,
  ): Promise<ActorPostsRead> {
    if (viewer.crawler) {
      countProfileView('posts', viewer, 'crawler');
      return 'refused';
    }
    if (isWithinOutboxSyncCooldown(actor.lastOutboxSyncAt, OUTBOX_SYNC_MIN_INTERVAL_MS)) {
      this.readRequestedExtras(actor, viewer);
      return 'cooling';
    }
    const subject = actor.oxyUserId ?? actor.uri;
    const decision = await admitViewRead({
      subject,
      host: profileViewHost(actor.uri),
      viewer,
      budget: config.federation.profileViewPolicy === 'enforce',
    });
    countProfileView('posts', viewer, decision);
    if (decision === 'running') return 'running';
    if (decision === 'cooling') return 'cooling';
    if (decision !== 'run') return 'refused';
    trackBackgroundWork(
      read()
        .then(async (stamp) => {
          if (stamp) await stampLastOutboxSyncAt(actor.id);
        })
        .catch((error) => {
          logger.warn('[FedSync] actor posts sync failed', { error: String(error) });
        })
        .finally(() => finishViewRead(subject)),
    );
    return 'started';
  }

  /**
   * The outbox sync a view asks for: one page of posts, saying whether somebody
   * signed in asked (`shared/admissionPolicy.ts`). A bridged X timeline is read
   * past that page, to fill a followed account's gaps, so under an enforced
   * policy a view of an account nobody follows stops at one page of it too.
   */
  async viewOutboxOptions(actorUri: string, viewer: ProfileViewer) {
    const onePage =
      config.federation.profileViewPolicy === 'enforce' && !(await isFollowedHere(actorUri));
    return {
      limit: OUTBOX_SYNC_LIMIT,
      importReason: 'requested_profile' as const,
      anonymousViewer: !viewer.signedIn,
      ...(onePage ? { maxTimelinePages: 1 } : {}),
    };
  }

  /**
   * One view of a known actor, through the policy: `off` runs the sync, `shadow`
   * runs it too and counts what `enforce` would have answered, `enforce` runs it
   * only when admitted. Resolves to that answer (`run` outside `enforce`).
   */
  private async startForKnownActor(
    oxyUserId: string,
    actor: FederatedActorRecord,
    viewer: ProfileViewer,
  ): Promise<ProfileViewDecision> {
    const mode = config.federation.profileViewPolicy;
    if (mode === 'off') {
      trackBackgroundWork(this.runInBackground(oxyUserId, actor, viewer));
      return 'run';
    }
    // Inside the cooldown there are no posts to admit: the run below stops at it.
    const cooling =
      !isInstagramIdentity(actor) &&
      isWithinOutboxSyncCooldown(actor.lastOutboxSyncAt, OUTBOX_SYNC_MIN_INTERVAL_MS);
    if (cooling) {
      countProfileView('posts', viewer, 'cooling');
      trackBackgroundWork(this.runInBackground(oxyUserId, actor, viewer));
      this.readRequestedExtras(actor, viewer);
      return mode === 'enforce' ? 'cooling' : 'run';
    }

    const admission = admitViewRead({
      subject: oxyUserId,
      host: profileViewHost(actor.uri),
      viewer,
    });
    if (mode === 'shadow') {
      const run = this.runInBackground(oxyUserId, actor, viewer);
      trackBackgroundWork(
        admission.then(async (decision) => {
          countProfileView('posts', viewer, decision);
          if (decision !== 'run') return;
          await run;
          await finishViewRead(oxyUserId);
        }),
      );
      return 'run';
    }

    const decision = await admission;
    countProfileView('posts', viewer, decision);
    if (decision === 'run') {
      trackBackgroundWork(
        this.runInBackground(oxyUserId, actor, viewer).finally(() => finishViewRead(oxyUserId)),
      );
    } else {
      this.readRequestedExtras(actor, viewer);
    }
    return decision;
  }

  /**
   * A signed-in person asks for a Bluesky profile's starter packs and feeds too:
   * when an enforced view starts no post read (one is recent, or running), they
   * are not made to wait for the next one. Their own 24-hour lease bounds them.
   */
  private readRequestedExtras(actor: FederatedActorRecord, viewer: ProfileViewer): void {
    if (config.federation.profileViewPolicy !== 'enforce' || !viewer.signedIn) return;
    if (actor.protocol !== 'atproto') return;
    trackBackgroundWork(
      this.readAtprotoExtras(actor, viewer).catch((error) => {
        logger.warn('[FedSync] requested profile extras failed', { error: String(error) });
      }),
    );
  }

  /**
   * A Bluesky account's starter packs and feeds, which have always been read on
   * view; with the policy enforced they need a local follow or a signed-in viewer.
   * Post history is never a view's to read then: it comes with a follow
   * (`atproto/accountSync.ts`).
   */
  private async readAtprotoExtras(
    actor: FederatedActorRecord,
    viewer: ProfileViewer,
  ): Promise<void> {
    if (!ATPROTO_ENABLED || !actor.oxyUserId) return;
    const mode = config.federation.profileViewPolicy;
    if (mode === 'off') {
      await this.syncAtprotoGraphIfDue(actor);
      return;
    }
    const followed = await isFollowedHere(actor.uri);
    const decision = followed || viewer.signedIn ? 'run' : 'not_requested';
    countProfileView('starter_feeds', viewer, decision);
    if (!followed && hasOpenedHistoryLeft(actor)) {
      countProfileView('history', viewer, 'not_requested');
    }
    if (mode === 'enforce' && decision !== 'run') return;
    await this.syncAtprotoGraphIfDue(actor);
  }

  /**
   * Fire-and-forget background sync for a (potentially) federated profile.
   *
   * Performs ALL federation network I/O off the client request path:
   *  1. Resolves the Oxy user to find its `federation.actorUri` (only when we
   *     don't already have a cached actor row).
   *  2. Fetches the remote actor document — the only source of the canonical
   *     `outbox`/`inbox` endpoints, AND the one place the instance domain policy
   *     is enforced. A failed fetch ends the sync; there is no guessed-outbox
   *     fallback (see below).
   *  3. Syncs the actor's outbox into local posts.
   *  4. Enqueues a full background actor refresh so avatar/banner/displayName
   *     populate (and refresh over time) for viewed profiles — followed or not.
   *
   * A profile with no actor row is admitted here, once Oxy says it is federated:
   * a local profile spends nothing.
   *
   * Never throws; all errors are logged. The work runs detached; the promise
   * resolves when it is over.
   */
  private runInBackground(
    syncUserId: string,
    cachedActor: FederatedActorRecord | undefined,
    viewer: ProfileViewer,
  ): Promise<void> {
    return (async () => {
      let claimed = false;
      try {
        // An Instagram identity (a kilogram bridge actor, or an `instagram-graph`
        // one) reads its posts from Meta's Graph API: the bridge never serves
        // history, so its outbox sync below can only ever find an empty
        // collection. The Graph sync is leased, cooled down and budgeted inside
        // the connector; the ActivityPub flow still runs for a kilogram actor
        // (actor refresh, and an outbox the bridge might one day fill).
        if (cachedActor && instagramGraphConnector.isInstagramIdentity(cachedActor)) {
          instagramGraphConnector.syncOnProfileView(cachedActor);
        }
        // A Graph-only actor has no ActivityPub side at all.
        if (cachedActor?.protocol === 'instagram-graph') return;

        // The follow-graph mirror keeps its own 24-hour cooldown and lease.
        if (cachedActor) crawlGraphForView(cachedActor, 'graph_profile', viewer);

        // Dispatch by the cached actor's network. atproto profiles backfill
        // through the atproto connector's pull-based author feed (no AP outbox
        // dance); the rest of this method is the ActivityPub outbox flow.
        // A cached actor whose posts were imported inside the cooldown has
        // nothing new to fetch: no Oxy lookup, no actor document, no outbox or
        // author feed, no banner sync. Every view of an empty profile used to
        // do all of it — this is the cooldown applied BEFORE any network work.
        if (
          cachedActor &&
          isWithinOutboxSyncCooldown(cachedActor.lastOutboxSyncAt, OUTBOX_SYNC_MIN_INTERVAL_MS)
        ) {
          logger.debug('[FedSync] profile sync skipped during cooldown');
          return;
        }

        if (cachedActor?.protocol === 'atproto') {
          // The post read stamps its attempt, success or not, which is what lets
          // `shouldReportPending` clear. The atproto path never touches the
          // ActivityPub outbox code that normally stamps `lastOutboxSyncAt`, so
          // without it an atproto profile with an empty local feed would report
          // `pending:true` on EVERY view forever.
          await readAtprotoAccountOnView(
            cachedActor,
            cachedActor.uri ? connectorRegistry.connectorFor(cachedActor.uri) : undefined,
            { limit: OUTBOX_SYNC_LIMIT, anonymousViewer: !viewer.signedIn },
          );

          // The actor's starter packs + external feed references are discovered
          // the SAME way posts are — on profile view, best-effort and DETACHED so
          // they never delay or fail the (already-detached) post backfill. Gated
          // on a resolved Oxy owner (no orphan): a re-resolved atproto actor
          // carries `oxyUserId`; when it does not yet, the next view picks it up.
          await this.readAtprotoExtras(cachedActor, viewer);
          return;
        }

        if (!FEDERATION_ENABLED) return;

        let actor: FederatedActorRecord | null = cachedActor ?? null;
        let refreshedActorForSync = false;
        let oxyIdentity: OxyFederationIdentity | undefined;

        const getOxyIdentity = async (): Promise<OxyFederationIdentity> => {
          oxyIdentity ??= await resolveOxyFederationIdentity(syncUserId);
          return oxyIdentity;
        };

        const stampActorOxyUserId = async (): Promise<void> => {
          if (!actor || actor.oxyUserId) return;
          await setActorOxyUserId(actor.id, syncUserId);
          actor.oxyUserId = syncUserId;
        };

        logger.info('[FedSync] starting background profile sync', {
          hasExistingActor: Boolean(actor),
          hasOutboxUrl: Boolean(actor?.outboxUrl),
        });

        if (!actor) {
          const { actorUri, acctHint } = await getOxyIdentity();
          if (!actorUri) {
            // Local user with an empty feed — nothing to sync.
            return;
          }

          const mode = config.federation.profileViewPolicy;
          if (mode !== 'off') {
            const decision = await admitViewRead({
              subject: syncUserId,
              host: profileViewHost(actorUri),
              viewer,
            });
            countProfileView('posts', viewer, decision);
            claimed = decision === 'run';
            if (mode === 'enforce' && !claimed) return;
          }

          // An Instagram account Oxy resolved through the Graph API: cache it
          // through its own connector, then sync it there. Never an AP fetch.
          if (instagramGraphConnector.matches(actorUri)) {
            if (!instagramGraphConnector.enabled) return;
            await instagramGraphConnector.fetchProfile(actorUri);
            const graphActor = await findActorByOxyUserId(syncUserId);
            if (graphActor?.uri === actorUri) instagramGraphConnector.syncOnProfileView(graphActor);
            return;
          }

          // Fetch the real actor document so we use its advertised `outbox`
          // (and `inbox`) endpoints. Guessing `actorUri + '/outbox'` only happens
          // to work on Mastodon-style layouts and breaks non-Mastodon servers
          // (PeerTube, Lemmy, some Pleroma) whose outbox lives elsewhere.
          // `fetchRemoteActor` upserts the FederatedActor with the canonical
          // `outboxUrl`/`inboxUrl` taken from `actor.outbox`/`actor.inbox`.
          actor = await activityPubConnector.fetchRemoteActor(actorUri, false, acctHint);

          if (!actor) {
            // The actor fetch enforces the instance domain policy (`isBlockedDomain`
            // inside `fetchRemoteActor` — it rejects a configured blocked instance,
            // our own AP domains, and the Oxy identity apex). Fabricating a minimal
            // actor row with a guessed `<actorUri>/outbox` here therefore used to
            // import posts from an instance the policy had just refused —
            // `syncOutboxPostsDetailed` now re-checks the policy itself, but the
            // fabrication would still be wrong for the reason below. Guessing
            // that URL is also wrong on its own terms — the outbox has to come from
            // the actor's advertised `outbox` field, since non-Mastodon layouts
            // (PeerTube, Lemmy, some Pleroma) put it elsewhere. So a failed fetch is
            // simply the end of this sync; the next profile view retries it. This
            // return precedes the `lastOutboxSyncAt` stamp, so nothing is recorded
            // that could lock in an empty result.
            logger.info('[FedSync] remote actor fetch failed; skipping outbox sync');
            return;
          }
          await stampActorOxyUserId();
        } else {
          const { actorUri, acctHint } = await getOxyIdentity();
          const actorUriChanged = Boolean(actorUri && actorUri !== actor.uri);
          const actorAcctChanged = Boolean(
            acctHint && actor.acct?.toLowerCase() !== acctHint.toLowerCase(),
          );
          if (
            actorUriChanged ||
            actorAcctChanged ||
            this.shouldRefreshActorBeforeOutboxSync(actor)
          ) {
            const refreshUri = actorUri || actor.uri;
            const refreshAcct = acctHint || actor.acct;
            logger.info('[FedSync] refreshing cached actor before outbox sync', {
              actorUriChanged,
              actorAccountChanged: actorAcctChanged,
            });
            const refreshed = await activityPubConnector.fetchRemoteActor(
              refreshUri,
              false,
              refreshAcct,
            );
            if (refreshed) {
              actor = refreshed;
              refreshedActorForSync = true;
              await stampActorOxyUserId();
            } else {
              logger.info('[FedSync] cached actor refresh failed before outbox sync', {
                hasCachedOutbox: Boolean(actor.outboxUrl),
              });
            }
          }
        }

        if (!actor) return;

        // Enqueue a full actor refresh (avatar/banner/displayName) for the viewed
        // profile. Guarded against refresh storms inside the ActivityPub connector.
        activityPubConnector.refreshActorInBackground(actor.uri, actor);

        if (!actor.outboxUrl) return;

        // An outbox already marked unavailable is not fetched again; the
        // profile sync below still tries the account's public statuses.
        const outboxStatus = currentOutboxBackfillStatus(actor);

        // Cooldown: skip the (expensive) outbox re-fetch+dedupe if we synced this
        // actor's outbox within the cooldown window. Profile views are frequent;
        // the outbox rarely changes between back-to-back views.
        const shouldClassifyUntrackedOutbox = shouldForceUntrackedOutboxSync({
          outboxStatus,
          postsCount: actor.postsCount,
          lastOutboxSyncAt: actor.lastOutboxSyncAt,
          cooldownMs: OUTBOX_SYNC_MIN_INTERVAL_MS,
        });
        const syncedRecently =
          !refreshedActorForSync &&
          !shouldClassifyUntrackedOutbox &&
          isWithinOutboxSyncCooldown(actor.lastOutboxSyncAt, OUTBOX_SYNC_MIN_INTERVAL_MS);
        if (syncedRecently) {
          logger.info('[FedSync] outbox sync skipped during cooldown');
          return;
        }

        // Ensure the actor has oxyUserId before syncing so posts get the right author
        if (!actor.oxyUserId) {
          await setActorOxyUserId(actor.id, syncUserId);
          actor.oxyUserId = syncUserId;
        }

        const syncResult = await activityPubConnector.syncProfileOutbox(
          actor,
          await this.viewOutboxOptions(actor.uri, viewer),
        );
        const syncedCount = syncResult.syncedCount;
        if (syncResult.reason === 'outbox-unavailable') {
          // Nothing to stamp, and the featured collection is not re-read on
          // every view of a profile whose outbox no longer answers.
          logger.info('[FedSync] outbox unavailable; tried public statuses', {
            count: syncedCount,
          });
          return;
        }
        logger.info('[FedSync] completed outbox sync', {
          count: syncedCount,
        });
        // The pinned post may be older than the recent outbox page: mirror it on its own.
        await activityPubConnector.syncFeaturedPost(actor);
        // A permanently unavailable outbox was recorded by `syncProfileOutbox`,
        // which clears the cooldown stamp; it is not stamped back here.
        const outboxUnavailable = isPermanentlyUnavailableOutboxReason(syncResult.reason);
        if (syncResult.shouldStampCooldown && !outboxUnavailable) {
          // Stamp the sync time so subsequent views honour the cooldown only
          // after a fetch that actually exposed an inspectable outbox.
          await stampLastOutboxSyncAt(actor.id);
        } else if (!outboxUnavailable) {
          logger.info('[FedSync] did not stamp outbox cooldown', {
            result: syncResult.reason ?? 'unknown',
          });
        }

        // Backfill oxyUserId on any posts that were stored without it. The match
        // is a `/`-terminated PREFIX over `federation.activity_id` — see
        // `activityIdUnderActor`, which is also why it is not a range and not a
        // pattern. `@bob` cannot claim `@bobsmith`'s orphaned posts because the
        // prefix carries the separator.
        //
        // Through `replacePostAuthorship`, not a bare UPDATE of `posts`: the
        // column is the projection of the post's owner authorship row, and
        // hydration resolves the author THROUGH that row. Setting the column
        // alone left 259 public posts with an author and no owner row, each
        // rendered with a nameless placeholder author and served by the web
        // shell as a 503 (production, 2026-10-15; repaired by migration 0070).
        if (syncedCount > 0) {
          await getDb().transaction(async (tx) => {
            const orphans = await tx
              .select({ id: posts.id })
              .from(posts)
              .where(and(activityIdUnderActor(actor.uri), isNull(posts.oxyUserId)))
              .for('update');
            for (const { id } of orphans) {
              await replacePostAuthorship(
                id,
                [{ oxyUserId: syncUserId, role: 'owner', status: 'accepted' }],
                tx,
              );
            }
          });
        }
      } catch (err) {
        // The viewed account no longer exists in Oxy (erased or never synced):
        // there is nothing to sync, which is not a failure worth a warning.
        if (getErrorStatus(err) === 404) {
          logger.debug('[FedSync] background profile sync skipped: account not found in Oxy');
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        logger.warn('[FedSync] background profile sync failed', {
          error: message,
        });
      } finally {
        if (claimed) await finishViewRead(syncUserId);
      }
    })();
  }

  /**
   * Claim and run the expensive atproto profile-graph sync at most once per actor
   * per cooldown window. The claim is a conditional UPDATE on the actor row, so
   * concurrent public profile-feed requests — and several API tasks — cannot fan
   * out duplicate starter-pack/member-resolution jobs before the previous one
   * finishes.
   */
  private async syncAtprotoGraphIfDue(actor: FederatedActorRecord): Promise<void> {
    if (!actor.oxyUserId || !actor.uri) return;

    const now = new Date();
    const cooldownCutoff = new Date(now.getTime() - ATPROTO_GRAPH_SYNC_MIN_INTERVAL_MS);
    const staleLeaseCutoff = new Date(now.getTime() - ATPROTO_GRAPH_SYNC_LOCK_TTL_MS);

    let claimed = false;
    try {
      claimed = await claimAtprotoGraphSync(
        actor.id,
        actor.uri,
        now,
        cooldownCutoff,
        staleLeaseCutoff,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // At `error`, not `warn`: a claim that cannot be written is the failure
      // that makes this whole path silently never run, and it is invisible from
      // the outside — the profile still renders, it just never gains its starter
      // packs or its custom feeds.
      logger.error('[FedSync] failed to claim atproto graph sync', {
        acct: actor.acct,
        error: message,
      });
      return;
    }

    if (!claimed) {
      logger.info('[FedSync] atproto graph sync skipped (cooldown/lease)', { acct: actor.acct });
      return;
    }

    const graphDid = actor.uri;
    const graphOwner = actor.oxyUserId;
    trackBackgroundWork(
      (async () => {
        // The lease is released on BOTH paths. Leaving it held after a throw would
        // wedge this actor for the full `ATPROTO_GRAPH_SYNC_LOCK_TTL_MS` on an
        // error the next view could simply have retried.
        try {
          await syncAtprotoProfileGraph(graphDid, graphOwner);
          await releaseAtprotoGraphSync(actor.id, now, true);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          logger.warn('[FedSync] atproto graph sync failed', { acct: actor.acct, error: message });
          await releaseAtprotoGraphSync(actor.id, now, false);
        }
      })(),
    );
  }

  private shouldRefreshActorBeforeOutboxSync(actor: FederatedActorRecord): boolean {
    if (!actor.outboxUrl) return true;
    const fetchedAt = actor.lastFetchedAt?.getTime();
    if (typeof fetchedAt !== 'number') return true;
    if (fetchedAt <= 0) return true;
    return Date.now() - fetchedAt > FEDERATED_ACTOR_PROFILE_STALE_MS;
  }

  /**
   * Whether an empty profile feed for this KNOWN federated actor is worth telling
   * the client to poll for. A finished (`complete`) or permanently unreachable
   * (`unavailable`) outbox will never produce posts, so the client must render
   * the empty profile instead of spinning.
   */
  private shouldReportPending(actor: FederatedActorRecord): boolean {
    // An atproto actor with zero upstream posts has nothing to import, so it
    // must never poll. Short-circuit the common empty case on the VERY first
    // view — before the background backfill has stamped `lastOutboxSyncAt` — so
    // a zero-post Bluesky profile renders empty immediately instead of spinning.
    // (`postsCount` is populated from the Bluesky profile on actor upsert; an
    // UNKNOWN count is not a zero one, so it falls through to the status checks.)
    if (actor.protocol === 'atproto' && actor.postsCount === 0) return false;

    // An Instagram identity. The kilogram bridge's outbox is ALWAYS an empty
    // collection, so the outbox-cooldown rule below would re-report `pending`
    // every 15 minutes forever — the profile flickering between a spinner and
    // empty. The Graph sync decides instead: pending only until a first sync
    // has finished. With the Graph connector off, an Instagram identity whose
    // outbox has been read once has nothing further to wait for.
    if (
      actor.protocol === 'instagram-graph' ||
      identityDomainOfActor(actor) === INSTAGRAM_IDENTITY_DOMAIN
    ) {
      if (instagramGraphConnector.enabled)
        return instagramGraphConnector.isProfileSyncPending(actor);
      if (actor.protocol === 'instagram-graph') return false;
      return actor.lastOutboxSyncAt === undefined;
    }

    const outboxStatus = currentOutboxBackfillStatus(actor);
    if (outboxStatus === 'unavailable' || outboxStatus === 'complete') return false;
    if (outboxStatus === 'pending') return true;

    const lastSyncMs = actor.lastOutboxSyncAt?.getTime();
    if (typeof lastSyncMs !== 'number') return true;
    return Date.now() - lastSyncMs >= OUTBOX_SYNC_MIN_INTERVAL_MS;
  }
}

export const federatedProfileSync = new FederatedProfileSync();
