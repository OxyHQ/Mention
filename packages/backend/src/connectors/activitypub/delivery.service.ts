import { authorizeFederationDelivery } from '../../services/federation/publicationPolicy';
import {
  createDeliveryService,
  type DeliveryService,
  type DeliveryServiceConfig,
} from '@oxy.so/federation/node';
import { assertSafePublicUrl, safeFetch } from '@oxy.so/core/server';
import { logger } from '../../utils/logger';
import { withEngineId, type EngineFederatedActorRecord } from '../../db/federation/actorRecord';
import { findActorInboxesByUris, findActorByUri } from '../../db/federation/actorRepository';
import {
  deleteFollowById,
  distinctRemoteActorUris,
  findFollow,
  upsertOutboundPending,
} from '../../db/federation/followRepository';
import { insertDeliveries, insertDelivery } from '../../db/federation/deliveryQueueRepository';
import { getPublicKey, signViaOxy } from './crypto';
import {
  AP_CONTENT_TYPE,
  FEDERATION_ENABLED,
  USER_AGENT,
  LEGACY_FEDERATION_DOMAIN,
  federationUrls,
  isBlockedDomain,
  isLegacyActorUri,
  legacyFederationUrls,
  resolveOxyUser,
} from './constants';
import { actorService } from './actor.service';
import { buildLocalActorObject, loadProfileBanner } from './actorObject';
import { enqueueDelivery } from '../../queue/producers';
import { isFediverseSharingEnabled } from '../../services/federation/fediverseSharing';

/**
 * Mention's outbound DELIVERY service.
 *
 * The delivery transport (sign → SSRF-safe POST → BullMQ/Postgres durable queue), the
 * shared-inbox dedup fan-out, and the follow protocol (Follow / Undo(Follow) /
 * Accept(Follow)) + the `Update(Person)` rebroadcast now live in
 * `@oxy.so/federation`'s `createDeliveryService` so every Oxy app federates
 * identically. This module is the Mention wiring: it binds the engine to Mention's
 * private-key custody (oxy-api, via `crypto.ts`), the SSRF-safe single-hop POST
 * (core's `safeFetch`, `redirect: 'manual'`), the BullMQ producer + the `federation_delivery_queue`
 * fallback, the `federated_actors` / `federated_follows` stores, the actor resolver,
 * the fediverse-sharing consent gate, and the canonical actor builder.
 *
 * The CONTENT federate methods (`federateNewPost` / `federateBoost` / … in
 * `follow.service.ts`) keep building their Notes/boosts/likes and call
 * `deliveryService.deliverToFollowers` / `queueDelivery` / `resolveActorInbox`.
 */
const deliveryConfig: DeliveryServiceConfig<EngineFederatedActorRecord> = {
  federationEnabled: FEDERATION_ENABLED,
  authorizeDelivery: authorizeFederationDelivery,
  userAgent: USER_AGENT,
  apContentType: AP_CONTENT_TYPE,
  // The SAME predicate inbound dispatch and actor resolution use, not a second
  // one: outbound has to refuse a blocked origin symmetrically, or a domain
  // blocked inbound keeps receiving Follow/Undo/Accept and follower fan-out
  // through an inbox we already cached.
  isBlockedDomain,
  // `sign` is wrapped rather than passed by reference so `signViaOxy` is read at
  // CALL time (matching the former `deliverActivity`), not at module init — the
  // private-key signer is a runtime credential, never touched just to load.
  keys: { getPublicKey, sign: (keyId, signingString) => signViaOxy(keyId, signingString) },
  urls: federationUrls,
  // The SSRF-safe single-hop POST — validates + IP-pins the inbox URL and returns
  // the raw `IncomingMessage` (which the engine reads a bounded preview of on
  // failure and destroys on success). Does NOT follow redirects (an inbox POST
  // never legitimately redirects).
  deliverSingleHop: (url, init) =>
    safeFetch(url, {
      redirect: 'manual',
      method: init.method,
      headers: init.headers,
      body: init.body,
      signal: init.signal,
      headersTimeoutMs: init.headersTimeoutMs,
    }).then((result) => ({ response: result.response, status: result.status })),
  assertSafeInboxUrl: (url) => assertSafePublicUrl(url),
  transport: {
    // Wrapped so `enqueueDelivery` is read at CALL time, not module init (a
    // delivery producer is a runtime dependency, never touched just to load).
    enqueueDelivery: (job) => enqueueDelivery(job),
    fallbackQueue: {
      create: (job) => insertDelivery(job),
      insertMany: (jobs) => insertDeliveries(jobs),
    },
  },
  store: {
    // `_id` is what the engine embeds in the Follow / Undo(Follow) activity ids
    // remote servers already hold — see `EngineFederatedActorRecord`.
    findActorByUri: async (uri) => withEngineId(await findActorByUri(uri)),
    findActorInboxesByUris: (uris) => findActorInboxesByUris(uris),
  },
  follows: {
    // DISTINCT in SQL rather than a `Set` here: this is the first step of every
    // outbound fan-out, and a popular local account has one row per follower.
    listAcceptedInboundFollowerActorUris: (localOxyUserId) =>
      distinctRemoteActorUris({
        localUserId: localOxyUserId,
        direction: 'inbound',
        statuses: ['accepted'],
      }),
    upsertOutboundPending: (localOxyUserId, remoteActorUri, activityId) =>
      upsertOutboundPending(localOxyUserId, remoteActorUri, activityId),
    findOutbound: async (localOxyUserId, remoteActorUri) => {
      const follow = await findFollow(localOxyUserId, remoteActorUri, 'outbound');
      return follow === null ? null : { _id: follow.id, activityId: follow.activityId };
    },
    deleteById: (id) => deleteFollowById(String(id)),
  },
  actorRefresh: {
    refreshActorInBackground: (actorUri, existing) =>
      actorService.refreshActorInBackground(actorUri, existing),
    fetchRemoteActor: (actorUri) => actorService.fetchRemoteActor(actorUri),
  },
  consent: { isSharingEnabled: (oxyUserId) => isFediverseSharingEnabled(oxyUserId) },
  identity: { resolveUserByUsername: (username) => resolveOxyUser(username) },
  profile: {
    getBanner: (oxyUserId) => loadProfileBanner(oxyUserId),
  },
  buildLocalActorObject,
  logger: {
    debug: (message, detail) =>
      detail === undefined ? logger.debug(message) : logger.debug(message, detail),
    info: (message) => logger.info(message),
    warn: (message) => logger.warn(message),
    error: (message, detail) =>
      detail === undefined ? logger.error(message) : logger.error(message, detail),
  },
};

export const deliveryService: DeliveryService = createDeliveryService(deliveryConfig);

/**
 * The same delivery, signed as the OLD identity's actor (`https://mention.earth/ap/users/<u>#main-key`
 * since the Move). An activity whose `actor` is an old actor can only be verified with that actor's
 * key: a `Move` (`scripts/moveFederationAccounts.ts`, which runs on the old identity and is delivered
 * by this service's workers), and a job queued before the cutover and delivered after it. Undefined
 * when this deployment has no old identity.
 */
const legacyDeliveryService: DeliveryService | undefined =
  LEGACY_FEDERATION_DOMAIN && legacyFederationUrls
    ? createDeliveryService({
        ...deliveryConfig,
        keys: {
          getPublicKey: (username) => getPublicKey(username, LEGACY_FEDERATION_DOMAIN),
          sign: (keyId, signingString) => signViaOxy(keyId, signingString),
        },
        urls: legacyFederationUrls,
      })
    : undefined;

/**
 * Deliver one signed activity to one inbox, signed with the key of the actor it names: the old
 * identity's for an old actor, this deployment's otherwise.
 */
export function deliverSignedActivity(
  activity: Record<string, unknown>,
  targetInbox: string,
  senderOxyUserId: string,
  senderUsername: string,
): Promise<boolean> {
  const service =
    legacyDeliveryService && isLegacyActorUri(activity.actor)
      ? legacyDeliveryService
      : deliveryService;
  return service.deliverActivity(activity, targetInbox, senderOxyUserId, senderUsername);
}

export default deliveryService;
