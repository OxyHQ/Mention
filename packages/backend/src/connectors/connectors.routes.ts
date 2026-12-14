import { resolveAvatarUrl } from '../utils/mediaResolver';
import { Router, type Response } from 'express';
import { z } from 'zod';
import { getRequiredOxyUserId, type OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import type { User as OxyUser } from '@oxy.so/core';
import { notCollapsedCrosspostSql } from '../utils/feedQueryBuilder';
import { getErrorStatus } from '@oxy.so/core';
import { PostVisibility, type FederationBlocksResponse } from '@mention/shared-types';
import { logger } from '../utils/logger';
import {
  activityPubConnector,
  isOutboxMarkedUnavailable,
  isPermanentlyUnavailableOutboxReason,
} from './activitypub/ActivityPubConnector';
import {
  findActorByUri,
  findActorByUriOrAcct,
  findActorsByUris,
} from '../db/federation/actorRepository';
import { existsFollow, findFollows } from '../db/federation/followRepository';
import { and, eq, isNotNull, lt, type SQL } from 'drizzle-orm';
import { posts as postsTable } from '../db/schema/posts';
import { CHRONO_DESC, findPostRecords } from '../db/posts/postRepository';
import { FEDERATION_BLOCKS, FEDERATION_ENABLED, isBlockedDomain } from './activitypub/constants';
import { ATPROTO_ENABLED, isDid, isAtUri, isAtprotoHandle } from './atproto/constants';
import {
  instagramGraphConnector,
  isInstagramGraphEnabled,
} from './instagram/InstagramGraphConnector';
import { isInstagramGraphActorUri } from './instagram/constants';
import {
  activityIdUnderActor,
  domainFromAcct,
  normalizeFederatedAcct,
} from './activitypub/helpers';
import { resolveOxyIdentity } from './oxyIdentity';
import { isAbsoluteHttpUrl } from './shared/url';
import { connectorRegistry } from './index';
import { federatedProfileSync } from './federatedProfileSync';
import { profileViewerOf } from './profileViewAdmission';
import { readAtprotoAccountOnView } from './atproto/viewRead';
import {
  ensureTransportFollow,
  resolveTargetConnector,
  syncOtherTransports,
} from './transportFollows';
import { stripAtprotoHandlePrefix } from '@mention/shared-types/handle';
import { classifyQuery } from './resolve';
import { DeliveryAuthorizationDeniedError } from '@oxy.so/federation/node';
import { postHydrationService } from '../services/posts/PostHydrationService';
import { withholdSensitivePosts } from '../services/moderation/safety/sensitiveGate';
import { hydrationOptionsFor } from '../utils/hydrationOptions';
import { getServiceOxyClient } from '../utils/oxyHelpers';
import { lookupOxyUsers } from '../utils/oxyUserLookup';
import { extractBearerToken } from '@oxy.so/mcp';
import type { OxyAuthRequestWithMcp } from '../mcp/middleware/mcpAuth';
import { invalidateViewerRelations } from '../utils/privacyHelpers';
import {
  followThroughConnection,
  LOCAL_USERNAME_RE,
  parseLocalFollowRef,
  resolveLocalFollowTarget,
} from './localFollow';
import { apiRateLimiter } from '../middleware/rateLimiter';
import { whenEthosNegative } from '../middleware/ethosLimits';
import { negativeEthosFollowRateLimiter } from '../middleware/security';
import { config } from '../config';
import {
  isFediverseSharingEnabled,
  invalidateFediverseSharing,
} from '../services/federation/fediverseSharing';
import { invalidateWebfingerCache } from './activitypub/webfingerCache';
import { enqueueSharingCleanup } from '../queue/producers';
import { runSharingCleanup } from './activitypub/sharingCleanup.service';
import { judgeSessionUnfollow } from '../services/federation/followSync/legacyGuard';

/**
 * Cross-network connector API (mounted at `/federation`, URL kept stable for the
 * frontend). Generalized from the ActivityPub-only `federation.api.routes`:
 * follow / unfollow now dispatch to the connector that owns the target's
 * protocol, `/resolve` performs unified cross-network handle resolution, and the
 * `actor/posts` empty-state sync dispatches by `federated_actors.protocol`. The
 * `following`/`followers` list queries are already protocol-agnostic.
 */
const router = Router();

// Rate-limit all connector API routes (200 req/min per user or IP)
router.use(apiRateLimiter);

// A negative-Ethos account follows more slowly; nobody else is affected, and nobody while scoring is off.
const followRateLimiters = config.runtime.isProduction
  ? [whenEthosNegative(negativeEthosFollowRateLimiter)]
  : [];

// --- Zod schemas ---

/**
 * A follow/unfollow target. A plain `.url()` rejects the legitimate non-URL
 * identifier forms the connectors accept, so validate against the EXACT set each
 * connector's `matches()` claims — an ActivityPub actor URI (absolute http(s)
 * URL) or fediverse acct (`@user@host`), or an atproto DID / AT-URI / bare
 * handle — instead of a blanket string that would let arbitrary input reach DB
 * queries and connector dispatch.
 */
function isFollowableActorRef(value: string): boolean {
  return (
    isAbsoluteHttpUrl(value) ||
    Boolean(normalizeFederatedAcct(value)) ||
    isDid(value) ||
    isAtUri(value) ||
    isAtprotoHandle(value) ||
    isInstagramGraphActorUri(value)
  );
}

/**
 * A STORED `federated_actors.uri` is always canonical: an ActivityPub actor URI
 * (absolute http(s) URL), an atproto DID, or an `instagram-graph:<id>` — never a
 * handle/acct/AT-URI.
 */
function isStoredActorUri(value: string): boolean {
  return isAbsoluteHttpUrl(value) || isDid(value) || isInstagramGraphActorUri(value);
}

/**
 * A bare local Oxy username (no `@host`, no scheme, no path), optionally
 * `@`-prefixed. `classifyQuery` routes these to a 404 ("not an external
 * handle"); accepting the shape here preserves that documented behavior instead
 * of 400-ing a valid username. A dotted bare name is an atproto handle, admitted
 * above as one.
 */
function isLocalUsernameQuery(value: string): boolean {
  return LOCAL_USERNAME_RE.test(value.replace(/^@/, ''));
}

/**
 * A `/resolve` query: an external identifier the connectors resolve (AP acct /
 * atproto handle / DID / AT-URI), a bare local username, or a pasted profile URL.
 * Rejecting everything else (whitespace, path/query chars on a bare handle) keeps
 * junk out of the downstream network dispatch (XRPC / WebFinger /
 * `https://<handle>/...` / DNS).
 *
 * A URL is admitted here as a SHAPE and nowhere near that dispatch: the handler
 * routes one down its own lane, which derives bridge accts from our committed
 * policy and 404s a URL it does not recognise. So a pasted URL is never fetched,
 * never classified as a handle, and never reaches a connector — the property this
 * refine used to hold by rejecting the whole shape now lives one layer down,
 * where it can state which hosts are allowed rather than only that none are.
 */
function isResolvableQuery(value: string): boolean {
  return (
    Boolean(normalizeFederatedAcct(value)) ||
    isAtprotoHandle(value) ||
    isDid(value) ||
    isAtUri(value) ||
    isAbsoluteHttpUrl(value) ||
    isLocalUsernameQuery(value)
  );
}

const actorRefSchema = z.object({
  actorUri: z.string().min(1).max(2048).refine(isFollowableActorRef, {
    message: 'actorUri must be an ActivityPub actor URI/handle or an atproto DID/handle',
  }),
});

const actorPostsQuerySchema = z.object({
  uri: z.string().min(1).max(2048).refine(isStoredActorUri, {
    message: 'uri must be an ActivityPub actor URI or an atproto DID',
  }),
  cursor: z.string().datetime({ offset: true }).optional(),
});

const resolveQuerySchema = z.object({
  handle: z.string().min(1).max(512).transform(stripAtprotoHandlePrefix).refine(isResolvableQuery, {
    message: 'handle must be a fediverse acct, atproto handle/DID, or username',
  }),
});

// --- Helpers ---

/** Guard: return 404 if NO external network is enabled. */
function requireAnyConnector(res: Response): boolean {
  if (!FEDERATION_ENABLED && !ATPROTO_ENABLED && !isInstagramGraphEnabled()) {
    res.status(404).json({ error: 'Federation disabled' });
    return false;
  }
  return true;
}

/**
 * Resolve the authenticated Oxy user id, or write a 401 and return null.
 *
 * Identity resolution is owned entirely by `@oxy.so/core/server`
 * (`getRequiredOxyUserId`, which throws when unauthenticated). This wrapper only
 * translates that into an HTTP 401 — these routes are mounted under `optionalAuth`.
 */
function resolveUserOr401(req: AuthRequest, res: Response): string | null {
  try {
    return getRequiredOxyUserId(req);
  } catch {
    res.status(401).json({ error: 'Unauthorized' });
    return null;
  }
}

/** Batch Oxy profiles by source URI, including historical IDs redirected to the same person. */
async function resolveActorProfilesByUri(
  actors: Array<{ uri: string; oxyUserId?: string }>,
): Promise<Map<string, OxyUser>> {
  const byUri = new Map<string, OxyUser>();
  const oxyUserIds = Array.from(
    new Set(actors.map((a) => a.oxyUserId).filter((id): id is string => Boolean(id))),
  );
  if (oxyUserIds.length === 0) return byUri;

  let users: OxyUser[] = [];
  try {
    users = (await lookupOxyUsers(oxyUserIds, 'federation.actor_names')).found;
  } catch (err) {
    logger.warn('Failed to resolve Oxy display names for federated actors:', err);
    return byUri;
  }

  const userByOxyId = new Map<string, OxyUser>();
  for (const user of users) {
    if (user.id) userByOxyId.set(user.id, user);
    const aliases = 'redirectedUserIds' in user ? user.redirectedUserIds : undefined;
    if (Array.isArray(aliases)) {
      for (const alias of aliases) {
        if (typeof alias === 'string') userByOxyId.set(alias, user);
      }
    }
  }

  for (const actor of actors) {
    if (!actor.oxyUserId) continue;
    const user = userByOxyId.get(actor.oxyUserId);
    if (user) byUri.set(actor.uri, user);
  }
  return byUri;
}

// --- Routes ---
// A profile by handle, federated ones included, is `GET /profile/by-handle`
// (`routes/profileByHandle.routes.ts`), which asks Oxy server-to-server. These
// routes handle cross-network federation operations (resolve, follows, posts).

/**
 * GET /federation/blocked-domains
 *
 * The instances Mention refuses to federate with, and why — public, because
 * moderation policy is a statement to the outside world and every instance whose
 * published blocklist we read makes the same one.
 *
 * Served from {@link FEDERATION_BLOCKS}, the SAME array the federation policy
 * derives its enforced set from, so what this returns and what the server
 * actually does cannot drift apart. Our own domains and the Oxy identity apex are
 * rejected by that policy too but are not moderation decisions, and are not in
 * this list — see `activitypub/federationBlockPolicy`.
 *
 * No auth: an unauthenticated reader is the audience.
 */
router.get('/blocked-domains', (_req: AuthRequest, res: Response) => {
  const body: FederationBlocksResponse = { blocks: [...FEDERATION_BLOCKS] };
  return res.json(body);
});

/**
 * Whether Mention's instance policy refuses a resolved source: an ActivityPub
 * actor on a blocked instance, our own domains or the Oxy identity apex, judged
 * by the actor's host and its transport acct's host, as the actor fetch judges
 * them before it stores one. Other protocols' ids carry no instance host.
 */
function isRefusedSource(source: { actorUri: string; transportAcct: string }): boolean {
  if (!isAbsoluteHttpUrl(source.actorUri)) return false;
  const transportHost = domainFromAcct(source.transportAcct);
  return (
    isBlockedDomain(new URL(source.actorUri).hostname.toLowerCase()) ||
    Boolean(transportHost && isBlockedDomain(transportHost))
  );
}

/**
 * Resolve a public identifier to the person Oxy verified behind it.
 *
 * Oxy owns discovery and verification (`POST /federation/identities/resolve`):
 * its answer binds the source actor to the person, and `resolveOxyIdentity`
 * refuses one whose actor is not among that person's verified identities or
 * whose ids disagree, so a row can never pair one person's handle with another's
 * actor. This route adds no remote fetch of its own. It used to re-fetch the
 * actor and answer `null` when that fetch failed or saw anything else, which
 * vetoed Oxy's verified answer whenever the source answered badly: bird.makeup
 * 404s a freshly mirrored actor on most requests, so an X account Oxy had just
 * created (`elctrixr@x.com`, 2026-11-04) was "nobody" here on nearly every try,
 * after 1–4 s. Mention's own copy of the actor is imported where Mention uses it
 * — sync-on-profile-view, follow delivery, inbound activity — all off this path.
 */
router.get('/resolve', async (req: AuthRequest, res: Response) => {
  if (!requireAnyConnector(res)) return;

  const parsed = resolveQuerySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });

  const query = parsed.data.handle;
  const isPastedUrl = isAbsoluteHttpUrl(query);
  // NOT AN ERROR STATUS, AND THE REASON IS WHAT THIS ENDPOINT IS FOR.
  //
  // This is a search-as-you-type probe: the caller fires it on a debounced
  // keystroke and merges any hit into the people results as one extra row. So
  // "no such actor" is not an exceptional outcome, it is the MAJORITY outcome —
  // most queries name nobody on another network, and the sole consumer already
  // mapped the 404 straight to `null` without reading it.
  //
  // Representing the common case as an error misreports it everywhere it is
  // counted: a red line in the browser console for an ordinary search, a 404
  // rate in monitoring that reads as breakage, and a log full of failures that
  // are not. Same reasoning that made an exhausted `maxTimeMS` a 503 rather than
  // a 500 — the status has to describe what actually happened.
  //
  // A genuinely malformed request is still a 400, and an upstream failure is
  // still a 500: `{ actor: null }` means "asked, answered, nobody", never
  // "something went wrong and we swallowed it".
  if (!isPastedUrl && classifyQuery(query) === 'local') {
    return res.json({ actor: null });
  }

  try {
    const resolved = await resolveOxyIdentity({ handle: query });
    const source = resolved.externalIdentity;
    const connector = connectorRegistry.connectorFor(source.actorUri);
    if (!connector?.enabled || connector.id !== source.protocol || isRefusedSource(source))
      return res.json({ actor: null });

    // Follow state for the (optional) viewer — keyed on the actor's protocol id.
    const viewerId = req.user?.id;
    const followed = viewerId
      ? await existsFollow({
          localUserId: viewerId,
          remoteActorUri: source.actorUri,
          direction: 'outbound',
          statuses: ['accepted', 'pending'],
        })
      : false;

    return res.json({
      actor: {
        network: source.protocol,
        externalId: source.actorUri,
        // The IDENTITY, never the protocol address. `handle` is the account this
        // row IS — the same `local@domain` the ingest just stored in Oxy — while
        // `externalId` stays the protocol id the follow is addressed to. The two
        // differ for exactly the actors this lane exists to reach: a bridged actor's
        // protocol acct names the BRIDGE (`elonmusk@bird.makeup`), so returning it
        // renders a reader the hostname a copy happened to arrive through instead
        // of the account that wrote the posts, and — because the client dedupes the
        // resolved actor against the people results BY HANDLE — leaves it sitting
        // next to the Oxy row for the same person as a visible twin. An atproto
        // actor's differs too (`alice.bsky.social` addresses, `alice@bsky.social`
        // identifies), and had the same duplicate-row consequence.
        handle: resolved.user.username,
        displayName: resolved.user.name?.displayName,
        avatarUrl: resolveAvatarUrl(resolved.user.avatar),
        oxyUserId: resolved.user.id,
        followed,
      },
    });
  } catch (err) {
    if (getErrorStatus(err) === 404) return res.json({ actor: null });
    logger.error('Federation resolve error:', err);
    return res.status(500).json({ error: 'Resolve failed' });
  }
});

/**
 * Serve a follow/unfollow whose target is a LOCAL Oxy account, or return false
 * and let the federated path handle it.
 *
 * Runs before the connector and fediverse-sharing gates: a local follow sends
 * no outbound activity and needs no connector. It moves Oxy's follow graph,
 * which only the account's owner may do. A session caller follows through Oxy
 * directly, as the app does. A central MCP request has Oxy do it with the
 * connector's token as the consent. Anything else has no proof Oxy accepts and
 * is refused.
 */
async function handleLocalFollow(
  req: AuthRequest,
  res: Response,
  action: 'follow' | 'unfollow',
): Promise<boolean> {
  const raw = (req.body as { actorUri?: unknown } | undefined)?.actorUri;
  if (typeof raw !== 'string' || raw.length > 2048) return false;
  const ref = parseLocalFollowRef(raw);
  if (!ref) return false;

  const userId = resolveUserOr401(req, res);
  if (!userId) return true;

  const target = await resolveLocalFollowTarget(ref);
  if (!target) {
    res.status(404).json({ error: 'User not found' });
    return true;
  }
  if (target.federated) {
    res
      .status(400)
      .json({ error: 'That is a federated account: follow it by its actor handle or URI' });
    return true;
  }
  if (target.id === userId) {
    res.status(400).json({ error: 'You cannot follow yourself' });
    return true;
  }

  const mcp = (req as OxyAuthRequestWithMcp).mcp;
  const connectionToken = mcp ? extractBearerToken(req.headers) : undefined;
  if (!connectionToken) {
    res
      .status(400)
      .json({ error: 'Local accounts are followed through Oxy with your own session' });
    return true;
  }

  try {
    const result = await followThroughConnection({
      connectionToken,
      servedAccountId: userId,
      targetUserId: target.id,
      action,
    });
    await invalidateViewerRelations(userId);
    res.json({
      success: true,
      pending: false,
      changed: result.changed,
      oxyUserId: target.id,
      ...(target.username ? { username: target.username } : {}),
    });
  } catch (err) {
    const status = getErrorStatus(err);
    if (status === 403) {
      res.status(403).json({ error: 'This connection is not authorized to follow accounts' });
      return true;
    }
    logger.error(`Local ${action} through the MCP connection failed:`, err);
    res.status(500).json({ error: action === 'follow' ? 'Follow failed' : 'Unfollow failed' });
  }
  return true;
}

/**
 * A follow/unfollow the publication policy refuses (`authorizeFederationDelivery`
 * — e.g. the caller's account protections forbid federation) is the caller's
 * state, not a server fault: answer 403 with the stable code, and keep 500 for
 * everything else.
 */
function respondFollowFailure(
  res: Response,
  err: unknown,
  logMessage: string,
  clientMessage: string,
) {
  if (err instanceof DeliveryAuthorizationDeniedError) {
    return res.status(403).json({ error: err.code });
  }
  logger.error(logMessage, err);
  return res.status(500).json({ error: clientMessage });
}

/**
 * POST /federation/follow
 * Follow a remote actor (ActivityPub or atproto), dispatched by protocol.
 * Repeating a follow that stands sends nothing (`ensureTransportFollow`).
 */
router.post('/follow', ...followRateLimiters, async (req: AuthRequest, res: Response) => {
  if (await handleLocalFollow(req, res, 'follow')) return;
  if (!requireAnyConnector(res)) return;
  const userId = resolveUserOr401(req, res);
  if (!userId) return;

  // A user who has turned fediverse sharing off must not send outbound
  // activity of any kind — including a Follow of a remote actor, which would
  // reveal them to the fediverse. Mirrors the `ConnectorRegistry.deliver` seam
  // gate; this route calls `connector.deliver` directly, so it needs its own
  // check.
  if (!(await isFediverseSharingEnabled(userId))) {
    return res.status(403).json({ error: 'Fediverse sharing is disabled' });
  }

  const parsed = actorRefSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });

  try {
    const connector = await resolveTargetConnector(parsed.data.actorUri);
    if (!connector) return res.status(404).json({ error: 'Unsupported or unknown actor' });

    // Service-authed Oxy client — the process-wide request-auth client is
    // unauthenticated and reserved for validating incoming request tokens
    // (`oxy.auth()`), so resolving a user on it returns nothing.
    const user = await getServiceOxyClient().users.get(userId);
    if (!user?.username) return res.status(404).json({ error: 'User not found' });

    const follower = { oxyUserId: userId, username: user.username };
    const followed = await ensureTransportFollow(follower, parsed.data.actorUri, {
      connector,
      resendStalePending: true,
    });

    // The response carries the CANONICAL id the system stores — atproto resolves a
    // handle → DID before writing the follow record — the same id
    // `GET /federation/following` returns. It is the raw input when no actor was
    // persisted (e.g. a transient resolution failure stored the follow under it).
    // `pending` reflects whether the target manually approves followers (an
    // ActivityPub locked account; atproto actors never do) and has not already
    // accepted this follow.
    const canonicalActorUri = followed.actorUri;
    const actor = await findActorByUri(canonicalActorUri);
    const accepted = !followed.sent && followed.status === 'accepted';
    const pending = !accepted && actor?.manuallyApprovesFollowers === true;

    // The person's other transports follow in the background; the answer is
    // about the actor the caller named.
    void syncOtherTransports(follower, canonicalActorUri, 'follow', { resendStalePending: true });

    return res.json({ success: true, pending, actorUri: canonicalActorUri });
  } catch (err) {
    return respondFollowFailure(res, err, 'Federation follow error:', 'Follow failed');
  }
});

/**
 * POST /federation/unfollow
 * Unfollow a remote actor (ActivityPub or atproto), dispatched by protocol.
 * While the follow sync enforces, a session unfollow of an account Oxy still
 * follows, or one that cannot be judged yet, sends nothing
 * (`judgeSessionUnfollow`).
 */
router.post('/unfollow', async (req: AuthRequest, res: Response) => {
  if (await handleLocalFollow(req, res, 'unfollow')) return;
  if (!requireAnyConnector(res)) return;
  const userId = resolveUserOr401(req, res);
  if (!userId) return;

  // Same gate as `/follow`: even an Undo(Follow) is outbound activity, and the
  // remote server cannot verify it once the actor 404s — no carve-out for
  // unfollow.
  if (!(await isFediverseSharingEnabled(userId))) {
    return res.status(403).json({ error: 'Fediverse sharing is disabled' });
  }

  const parsed = actorRefSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });

  try {
    const connector = await resolveTargetConnector(parsed.data.actorUri);
    if (!connector) return res.status(404).json({ error: 'Unsupported or unknown actor' });

    // The app's own unfollow overtaking its Oxy write: the follow feed applies it.
    const verdict = await judgeSessionUnfollow(req, userId, parsed.data.actorUri);
    if (verdict === 'ignore') {
      return res.json({ success: true, actorUri: parsed.data.actorUri });
    }
    if (verdict === 'unavailable') {
      return res.status(503).json({ error: 'Could not unfollow right now; try again' });
    }

    const user = await getServiceOxyClient().users.get(userId);
    if (!user?.username) return res.status(404).json({ error: 'User not found' });

    await connector.deliver({
      kind: 'follow.remove',
      localOxyUserId: userId,
      localUsername: user.username,
      targetActorUri: parsed.data.actorUri,
    });
    // Every other transport of the person this follower follows goes too.
    const actor = await findActorByUriOrAcct(parsed.data.actorUri);
    void syncOtherTransports(
      { oxyUserId: userId, username: user.username },
      actor?.uri ?? parsed.data.actorUri,
      'unfollow',
    );

    return res.json({ success: true, actorUri: parsed.data.actorUri });
  } catch (err) {
    return respondFollowFailure(res, err, 'Federation unfollow error:', 'Unfollow failed');
  }
});

/**
 * POST /federation/sharing-changed
 *
 * Session-authenticated notification that the caller's `fediverseSharing` flag
 * may have just changed in Oxy (no body — the route never trusts a
 * client-supplied value). Evicts every cache keyed on the OLD value, re-reads
 * the flag from Oxy, and — only on a transition to OFF — queues the
 * Delete(actor) + follower-teardown cleanup (`runSharingCleanup`).
 *
 * Two independent caches key on this flag and MUST both be evicted on every
 * call, regardless of the new value:
 *  - `isFediverseSharingEnabled`'s own Redis cache (`invalidateFediverseSharing`).
 *  - The WebFinger JRD cache (`invalidateWebfingerCache`) — `GET
 *    /.well-known/webfinger` serves a cache hit BEFORE its sharing gate runs,
 *    so a stale entry would keep a toggled user (un)discoverable for up to 1h.
 */
router.post('/sharing-changed', async (req: AuthRequest, res: Response) => {
  if (!requireAnyConnector(res)) return;
  const userId = resolveUserOr401(req, res);
  if (!userId) return;

  try {
    await invalidateFediverseSharing(userId);
    // Fresh read from Oxy, AFTER invalidating — never trust the client's view
    // of the flag.
    const enabled = await isFediverseSharingEnabled(userId);

    const user = await getServiceOxyClient().users.get(userId);

    let cleanupQueued = false;
    if (user?.username) {
      await invalidateWebfingerCache(user.username);

      if (!enabled) {
        cleanupQueued = true;
        const nonce = String(Date.now());
        const queued = await enqueueSharingCleanup({
          oxyUserId: userId,
          username: user.username,
          nonce,
        });
        if (!queued) {
          runSharingCleanup(userId, user.username).catch((err) => {
            logger.error('sharing cleanup inline failed:', err);
          });
        }
      }
    }

    return res.status(202).json({ status: 'ok', cleanupQueued });
  } catch (err) {
    logger.error('sharing-changed error:', err);
    return res.status(500).json({ error: 'Failed to apply sharing change' });
  }
});

/**
 * GET /federation/following
 * List remote accounts the current user follows (any network).
 */
router.get('/following', async (req: AuthRequest, res: Response) => {
  if (!requireAnyConnector(res)) return;
  const userId = resolveUserOr401(req, res);
  if (!userId) return;

  try {
    const follows = await findFollows({
      localUserId: userId,
      direction: 'outbound',
      statuses: ['accepted', 'pending'],
    });

    const actorUris = follows.map((f) => f.remoteActorUri);
    const actors = await findActorsByUris(actorUris);
    const actorMap = new Map(actors.map((a) => [a.uri, a]));
    const profilesByUri = await resolveActorProfilesByUri(actors);

    const results = follows.map((f) => {
      const actor = actorMap.get(f.remoteActorUri);
      const profile = actor ? profilesByUri.get(actor.uri) : undefined;
      const username = profile?.username ?? '';
      const separator = username.lastIndexOf('@');
      return {
        actorUri: f.remoteActorUri,
        network: actor?.protocol ?? f.network ?? 'activitypub',
        handle: separator > 0 ? username.slice(0, separator) : username,
        instance: separator > 0 ? username.slice(separator + 1) : '',
        fullHandle: username ? `@${username}` : '',
        displayName:
          profile?.name?.displayName || (username ? `@${username}` : 'Unavailable profile'),
        avatarUrl: resolveAvatarUrl(profile?.avatar),
        oxyUserId: profile?.id,
        isFollowing: f.status === 'accepted',
        isFollowPending: f.status === 'pending',
      };
    });

    return res.json({ following: results });
  } catch (err) {
    logger.error('Federation following list error:', err);
    return res.status(500).json({ error: 'Failed to fetch following' });
  }
});

/**
 * GET /federation/followers
 * List remote accounts following the current user.
 */
router.get('/followers', async (req: AuthRequest, res: Response) => {
  if (!requireAnyConnector(res)) return;
  const userId = resolveUserOr401(req, res);
  if (!userId) return;

  try {
    const follows = await findFollows({
      localUserId: userId,
      direction: 'inbound',
      statuses: ['accepted'],
    });

    const actorUris = follows.map((f) => f.remoteActorUri);
    const actors = await findActorsByUris(actorUris);
    const actorMap = new Map(actors.map((a) => [a.uri, a]));
    const profilesByUri = await resolveActorProfilesByUri(actors);

    const results = follows.map((f) => {
      const actor = actorMap.get(f.remoteActorUri);
      const profile = actor ? profilesByUri.get(actor.uri) : undefined;
      const username = profile?.username ?? '';
      const separator = username.lastIndexOf('@');
      return {
        actorUri: f.remoteActorUri,
        network: actor?.protocol ?? f.network ?? 'activitypub',
        handle: separator > 0 ? username.slice(0, separator) : username,
        instance: separator > 0 ? username.slice(separator + 1) : '',
        fullHandle: username ? `@${username}` : '',
        displayName:
          profile?.name?.displayName || (username ? `@${username}` : 'Unavailable profile'),
        avatarUrl: resolveAvatarUrl(profile?.avatar),
        oxyUserId: profile?.id,
      };
    });

    return res.json({ followers: results });
  } catch (err) {
    logger.error('Federation followers list error:', err);
    return res.status(500).json({ error: 'Failed to fetch followers' });
  }
});

/**
 * Which stored posts belong to one remote actor's page.
 *
 * Exported, and for the same reason as `buildPostsByHashtagFilter` /
 * `buildPostsByTopicFilter`: the scope IS the whole decision this route makes
 * about which posts exist for an actor, and naming it lets that be asserted
 * against rows rather than against the page a stubbed route happened to build.
 *
 * Two branches, because an actor Oxy has adopted and one it has not are reached
 * by different keys:
 *
 *  - With an Oxy link, `is not null`, NOT `<> null`: SQL's `<>` against NULL
 *    is NULL and matches nothing — the literal translation would return an empty
 *    author feed for every actor that HAS an Oxy link, which is all of them.
 *  - Without one, a PREFIX rather than a range — see `activityIdUnderActor`. The
 *    range this replaces matched nothing under a linguistic collation, so an
 *    actor with no Oxy link served an empty feed however many posts it had.
 *
 * The collapsed half of a Meta cross-post is excluded from the FIRST branch
 * only, and the asymmetry is real rather than an oversight: one Oxy person can
 * own both source actors of a proven Instagram ↔ Threads pair, so that branch is
 * exactly where both halves can reach one page. The prefix branch is scoped to a
 * single actor URI, where at most one half can match at all.
 */
export function buildActorPostsScopeSql(actor: { uri: string; oxyUserId?: string | null }): SQL {
  const reachedBy = actor.oxyUserId
    ? [
        eq(postsTable.oxyUserId, actor.oxyUserId),
        isNotNull(postsTable.federationActivityId),
        notCollapsedCrosspostSql(),
      ]
    : [activityIdUnderActor(actor.uri)];
  return and(eq(postsTable.visibility, PostVisibility.PUBLIC), ...reachedBy) as SQL;
}

/**
 * GET /federation/actor/posts?uri=...&cursor=...
 * Get posts from a federated actor stored locally (any network). The empty-state
 * background sync dispatches by the actor's protocol, behind the profile view
 * cooldown and policy (`federatedProfileSync.readForActorPosts`); `syncing` is
 * only reported for a sync that is starting or running, and a crawler starts none.
 */
router.get('/actor/posts', async (req: AuthRequest, res: Response) => {
  if (!requireAnyConnector(res)) return;

  const parsed = actorPostsQuerySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });

  try {
    const actor = await findActorByUri(parsed.data.uri);
    if (!actor) return res.json({ posts: [], hasMore: false });

    const limit = 20;
    // `and` drops an `undefined` operand, so the cursor needs no array to live in.
    const cursor = parsed.data.cursor
      ? lt(postsTable.createdAt, new Date(parsed.data.cursor))
      : undefined;

    const posts = await findPostRecords(and(buildActorPostsScopeSql(actor), cursor), {
      orderBy: CHRONO_DESC,
      limit: limit + 1,
    });

    // If no local posts and no cursor (first page), trigger an async backfill
    // dispatched by the actor's network.
    if (posts.length === 0 && !parsed.data.cursor) {
      const viewer = profileViewerOf(req);
      // An Instagram identity — a kilogram bridge actor, whose outbox is always an
      // empty collection, or an `instagram-graph` actor — reads its posts from
      // the Graph API instead. `syncing` only while a first sync has never
      // finished, so the empty profile does not flicker on every cooldown.
      if (instagramGraphConnector.enabled && instagramGraphConnector.isInstagramIdentity(actor)) {
        const gate = await federatedProfileSync.readForActorPosts(actor, viewer, async () => {
          instagramGraphConnector.syncOnProfileView(actor);
          return false;
        });
        return res.json({
          posts: [],
          hasMore: false,
          // The Graph sync is queued, so it can outlast the claim on it.
          syncing: gate !== 'refused' && instagramGraphConnector.isProfileSyncPending(actor),
        });
      }

      if (actor.protocol === 'atproto') {
        if (actor.uri) {
          const connector = connectorRegistry.connectorFor(actor.uri);
          if (connector) {
            const gate = await federatedProfileSync.readForActorPosts(actor, viewer, async () => {
              // Stamps the attempt itself.
              await readAtprotoAccountOnView(actor, connector, {
                limit,
                anonymousViewer: !viewer.signedIn,
              });
              return false;
            });
            return res.json({
              posts: [],
              hasMore: false,
              syncing: gate === 'started' || gate === 'running',
            });
          }
        }
        return res.json({ posts: [], hasMore: false });
      }

      // ActivityPub outbox backfill, through the same decision as the profile
      // sync: an outbox marked unavailable is not fetched again, but the
      // account's public statuses are still tried. It reports no `syncing`
      // then, because nothing promises the empty feed will fill.
      if (actor.outboxUrl) {
        const gate = await federatedProfileSync.readForActorPosts(actor, viewer, async () => {
          const result = await activityPubConnector.syncProfileOutbox(
            actor,
            await federatedProfileSync.viewOutboxOptions(actor.uri, viewer),
          );
          // A permanently unavailable outbox cleared the stamp; it stays clear.
          return result.shouldStampCooldown && !isPermanentlyUnavailableOutboxReason(result.reason);
        });
        if (isOutboxMarkedUnavailable(actor)) {
          return res.json({ posts: [], hasMore: false, syncing: false, syncUnavailable: true });
        }
        return res.json({
          posts: [],
          hasMore: false,
          syncing: gate === 'started' || gate === 'running',
        });
      }
    }

    const hasMore = posts.length > limit;
    const sliced = hasMore ? posts.slice(0, limit) : posts;
    const nextCursor = hasMore ? sliced[sliced.length - 1].createdAt : undefined;

    // Hydrate posts so they render identically to native posts. maxDepth:1 is
    // REQUIRED so federated boosts (empty body, hydrated via boostOf) render.
    const hydrated = await postHydrationService.hydratePosts(sliced, {
      ...hydrationOptionsFor(req),
      maxDepth: 1,
      publicReferencesOnly: true,
      includeLinkMetadata: false,
    });

    return res.json({
      posts: await withholdSensitivePosts(hydrated, { viewerId: req.user?.id }),
      hasMore,
      nextCursor,
      syncing: false,
    });
  } catch (err) {
    logger.error('Federation actor posts error:', err);
    return res.status(500).json({ error: 'Failed to fetch posts' });
  }
});

export default router;
