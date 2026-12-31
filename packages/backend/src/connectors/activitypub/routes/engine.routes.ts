import { type Request, Router } from 'express';
import { authorsMayFederate } from '../../../services/posts/access/postPublicationPolicy';
import rateLimit from 'express-rate-limit';
import type { User } from '@oxy.so/core';
import {
  createWebfingerRouter,
  createActorRouter,
  type WebfingerJrd,
  type FollowPage,
} from '@oxy.so/federation/node';
import { logger } from '../../../utils/logger';
import { getRedisClient } from '../../../utils/redis';
import { RedisStore } from '../../../middleware/rateLimitStore';
import { hashedIpKey } from '../../../utils/ipKey';
import { getServiceOxyClient } from '../../../utils/oxyHelpers';
import { getPublicKey } from '../crypto';
import { buildLocalActorObject, loadProfileBanner } from '../actorObject';
import { actorService } from '../actor.service';
import { inboxProcessingService, processMoveDestinationFollow } from '../inbox.service';
import { buildInboundSignaturePolicy } from '../inboundSignaturePolicy';
import { answerRefusedDeliveries, enqueueInboxDelivery } from '../../../queue/inboxBackpressure';
import { webfingerCacheKey } from '../webfingerCache';
import { withWebfingerAliasDomains } from '../webfingerAliasDomains';
import { withWebfingerHandleDomain } from '../webfingerHandleDomain';
import { withWebfingerUrlResources } from '../webfingerUrlResources';
import { federationHandlePolicy } from '../federationHandleDomain';
import { config } from '../../../config';
import {
  ACTOR_DOMAIN,
  FEDERATION_DOMAIN,
  FEDERATION_ENABLED,
  AP_CONTENT_TYPE,
  isActivityPubAccept,
  federationUrls,
  resolveOxyUser,
} from '../constants';
import {
  isFediverseSharingEnabledFromUser,
  getFediverseSharingStateByUsername,
} from '../../../services/federation/fediverseSharing';
import { isErasedActorHandle } from '../../../services/accounts/accountErasure/erasedAccounts';
import { instanceActorPageRedirect } from './instanceActorPage';
import { hasFederationMoveIntent } from '../../../services/federation/federationMoveIntent';
import { MENTION_MOVE_DESTINATION, MENTION_MOVE_SOURCE } from '../federationMoveFollow';
import { federationMoveInboxRouter } from './federationMoveInbox';

/**
 * Mention's binding of the shared `@oxy.so/federation` webfinger + actor + inbox
 * routers.
 *
 * The routers themselves (discovery bytes, the HTTP-signature-verified inbox, the
 * 404-when-sharing-off gate, the follow-graph collection pages) live in the engine
 * so every Oxy app federates identically; this module supplies Mention's domain
 * config, the Oxy profile/consent reads, the key custody, the banner, the actor
 * builder, the Redis JRD cache, the inbox enqueue transport, the inbound
 * dispatcher, and the Oxy follow-graph page fetch.
 *
 * The CONTENT routes (outbox / featured / per-post dereference) stay in
 * `ap.routes.ts`, mounted on the SAME `/ap/users/:username/*` prefix the actor
 * advertises.
 */

/** WebFinger JRD cache TTL (seconds) — matches the engine's response `max-age`. */
const WEBFINGER_CACHE_TTL = 3600;

/**
 * Rate-limit the AP protocol endpoints (300 req/min per IP — abuse/DDoS guard).
 * Mounted ONCE at `/ap` in `app.ts`, before both the engine actor router and
 * the content router, so every `/ap/*` request is counted exactly once. AP
 * endpoints are anonymous (remote servers), so key by an HMAC of the
 * IPv6-subnet-normalized IP — the raw address must never reach a Redis key.
 */
export const apRateLimiter = rateLimit({
  store: new RedisStore({ prefix: 'rate-limit:ap:', windowMs: 60 * 1000 }),
  windowMs: 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too Many Requests' },
  keyGenerator: (req: Request) => hashedIpKey(req),
});

/**
 * Fetch one page of a user's follow graph (followers OR following) from the Oxy
 * API — the AUTHORITATIVE graph containing BOTH local Mention edges AND the
 * federated edges `handleIncomingFollow` bridges in.
 */
async function fetchFollowPage(
  userId: string,
  direction: 'followers' | 'following',
  offset: number,
  limit: number,
): Promise<FollowPage> {
  const oxy = getServiceOxyClient();
  if (direction === 'followers') {
    const result = await oxy.follows.followers(userId, { limit, offset });
    return {
      members: Array.isArray(result.followers) ? (result.followers as User[]) : [],
      total: typeof result.total === 'number' ? result.total : 0,
      hasMore: result.hasMore === true,
    };
  }
  const result = await oxy.follows.following(userId, { limit, offset });
  return {
    members: Array.isArray(result.following) ? (result.following as User[]) : [],
    total: typeof result.total === 'number' ? result.total : 0,
    hasMore: result.hasMore === true,
  };
}

/** Public identity reads must recheck current privacy and supervision, even on a cached JRD. */
async function resolvePublicFederatingUser(username: string) {
  const user = await resolveOxyUser(username);
  if (!user) return null;
  const accountId = String(user.id || user._id);
  const [profile, publish] = await Promise.all([
    getServiceOxyClient().safety.profileAccess(
      { subjectAccountId: accountId },
      { accessToken: null },
    ),
    authorsMayFederate([accountId]),
  ]);
  return profile.allowed && publish ? user : null;
}

/**
 * WebFinger + host-meta discovery router. It also answers `acct:` resources on the
 * web alias hosts (`mention.org`) with the SAME JRD as the federation domain's:
 * subject and links stay on FEDERATION_DOMAIN (`webfingerAliasDomains.ts`).
 *
 * An account switched to the handle domain (`FEDERATION_HANDLE_DOMAIN`, off by
 * default) answers with its handle there instead, its actor id unchanged
 * (`webfingerHandleDomain.ts`). The rewrite happens after the cache below, which
 * keeps holding the engine's own answer.
 *
 * `https:` actor and profile URLs of local accounts answer as the `acct:` of the
 * same account (`webfingerUrlResources.ts`).
 */
export const webfingerRouter = withWebfingerUrlResources(
  withWebfingerHandleDomain(
    withWebfingerAliasDomains(
      createWebfingerRouter({
        domain: FEDERATION_DOMAIN,
        // People's pages are on the web origin; the subject and actor id are not.
        webOrigin: config.web.origin,
        federationEnabled: FEDERATION_ENABLED,
        httpCacheTtlSeconds: 0,
        urls: federationUrls,
        resolveUser: resolvePublicFederatingUser,
        consent: {
          isSharingEnabledFromUser: (user) => isFediverseSharingEnabledFromUser(user),
          getSharingStateByUsername: (username) => getFediverseSharingStateByUsername(username),
        },
        // An account Oxy told us was deleted answers 410, which is what makes Mastodon
        // drop its copy (`services/accountErasure`, docs/account-erasure.md).
        isActorGone: (username) => isErasedActorHandle(username),
        cache: {
          get: async (username) => {
            if (!(await resolvePublicFederatingUser(username))) return null;
            const redis = getRedisClient();
            if (!redis?.isReady) return null;
            try {
              const cached = await redis.get(webfingerCacheKey(username));
              if (!cached) return null;
              // Keep authority errors outside the Redis fail-soft block below.
              return JSON.parse(cached) as WebfingerJrd;
            } catch {
              // Redis unavailable / malformed entry — treat as a cache miss.
              return null;
            }
          },
          set: (username, jrd) => {
            const redis = getRedisClient();
            if (redis?.isReady) {
              redis
                .setEx(webfingerCacheKey(username), WEBFINGER_CACHE_TTL, JSON.stringify(jrd))
                .catch(() => {});
            }
          },
        },
        logger: { error: (message, detail) => logger.error(message, detail) },
      }),
      { domain: FEDERATION_DOMAIN, aliasDomains: config.federation.webfingerAliasDomains },
    ),
    { policy: federationHandlePolicy, urls: federationUrls, webOrigin: config.web.origin },
  ),
  {
    domain: FEDERATION_DOMAIN,
    actorDomain: ACTOR_DOMAIN,
    aliasDomains: config.federation.webfingerAliasDomains,
  },
);

const engineActorRouter = createActorRouter({
  domain: FEDERATION_DOMAIN,
  federationEnabled: FEDERATION_ENABLED,
  httpCacheTtlSeconds: 0,
  apContentType: AP_CONTENT_TYPE,
  urls: federationUrls,
  wantsActivityPub: (accept) => isActivityPubAccept(accept),
  getPublicKey: (username) => getPublicKey(username),
  resolveUser: resolvePublicFederatingUser,
  consent: {
    isSharingEnabledFromUser: (user) => isFediverseSharingEnabledFromUser(user),
    getSharingStateByUsername: (username) => getFediverseSharingStateByUsername(username),
  },
  buildLocalActorObject,
  getBanner: (oxyUserId) => loadProfileBanner(oxyUserId),
  // A deleted account's actor, inbox and collections answer 410 with a Tombstone.
  isActorGone: (username) => isErasedActorHandle(username),
  inbound: {
    fetchPublicKey: (keyId, options) => actorService.fetchPublicKey(keyId, options),
    // The apex (mention.earth) is CF-proxied → ALB → backend, which rewrites the
    // origin Host to api.mention.earth while Mastodon signs over mention.earth
    // (forwarded in X-Forwarded-Host). Reconstruct the signed `host` line from it.
    trustForwardedHost: true,
    // What a signature must cover (`FEDERATION_SIGNATURE_POLICY`). The hosts
    // are the ones this service takes deliveries on: every actor document
    // advertises its inboxes on the federation domain, and the API host serves
    // the same `/ap` routes directly.
    signaturePolicy: buildInboundSignaturePolicy({
      mode: config.federation.signaturePolicy,
      expectedHosts: [
        config.federation.domain,
        config.federation.actorDomain,
        // The old identity's inboxes, which this service takes since the Move.
        ...(config.federation.alsoKnownAsDomain ? [config.federation.alsoKnownAsDomain] : []),
        new URL(config.web.apiOrigin).host,
      ],
    }),
    enqueueInboxActivity: (job) => enqueueInboxDelivery(job),
    // The path with no queue: a `Delete` that cannot be applied yet is retried
    // here instead of being lost (`queue/inboxInline`). Loaded on use, so the
    // router does not pull the queue and database layers in with it.
    processInboxActivity: async (activity, verifiedActorUri) => {
      const { processInboxInline } = await import('../../../queue/inboxInline.js');
      await processInboxInline({ activity, verifiedActorUri }, (job) =>
        inboxProcessingService.processInboxActivity(job.activity, job.verifiedActorUri),
      );
    },
  },
  fetchFollowPage,
  // A community's moderators — its active members, as Oxy publishes them — for
  // the `Group`'s `attributedTo` collection.
  fetchModerators: async (userId) =>
    (await getServiceOxyClient().users.moderators(userId)) as User[],
  logger: {
    debug: (message, detail) =>
      detail === undefined ? logger.debug(message) : logger.debug(message, detail),
    warn: (message, detail) =>
      detail === undefined ? logger.warn(message) : logger.warn(message, detail),
    error: (message, detail) =>
      detail === undefined ? logger.error(message) : logger.error(message, detail),
  },
});

const moveIdentity =
  config.runtime.processRole === 'backend' &&
  config.federation.actorDomain === MENTION_MOVE_DESTINATION &&
  config.federation.alsoKnownAsDomain === MENTION_MOVE_SOURCE;

const moveInbox = federationMoveInboxRouter({
  enabled: FEDERATION_ENABLED,
  fetchPublicKey: (keyId, options) => actorService.fetchPublicKey(keyId, options),
  async resolveMovingAccount(username, target) {
    const account = await resolvePublicFederatingUser(username);
    if (!account || !isFediverseSharingEnabledFromUser(account)) return null;
    const accountId = String(account._id || account.id || '');
    return accountId && (await hasFederationMoveIntent(accountId, MENTION_MOVE_SOURCE, target))
      ? accountId
      : null;
  },
  processFollow: (...args) => processMoveDestinationFollow(...args),
});

/** Actor GET + inbox POST + followers/following router. */
export const actorRouter = Router()
  .use((req, _res, next) => {
    // The source host must keep serving its actor and object IDs during the Move.
    // A profile redirect from here crosses to the destination through the web apex.
    if (
      FEDERATION_DOMAIN === MENTION_MOVE_SOURCE &&
      req.hostname === MENTION_MOVE_SOURCE &&
      (req.method === 'GET' || req.method === 'HEAD')
    ) {
      req.headers.accept = AP_CONTENT_TYPE;
    }
    next();
  })
  .get('/users/:username', (req, _res, next) => {
    // Mastodon's cull uses a bare HEAD that must remain on the old actor host.
    // An explicit HTML GET still opens the person's profile.
    if (
      FEDERATION_DOMAIN === MENTION_MOVE_SOURCE &&
      (req.method === 'HEAD' || !req.headers.accept || req.headers.accept === '*/*')
    )
      req.headers.accept = AP_CONTENT_TYPE;
    next();
  })
  .get(
    '/users/:username',
    instanceActorPageRedirect({
      federationEnabled: FEDERATION_ENABLED,
      wantsActivityPub: (accept) => isActivityPubAccept(accept),
      homeUrl: `${config.web.origin}/`,
    }),
  );

if (moveIdentity) actorRouter.use(moveInbox);
actorRouter.use(answerRefusedDeliveries, engineActorRouter);
