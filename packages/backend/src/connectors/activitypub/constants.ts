import type { User } from '@oxy.so/core';
import {
  canonicalFederationHost,
  createDomainPolicy,
  createUrlBuilders,
  normalizeActorUsername,
} from '@oxy.so/federation';
import { config } from '../../config';
import { canonicalHost } from '../../utils/federation/canonicalHost';
import { logger } from '../../utils/logger';
import { getServiceOxyClient } from '../../utils/oxyHelpers';
import { getBlockedDomainPolicy, resolveFederationBlocks } from './federationBlockPolicy';
import { OXY_IDENTITY_APEX } from './ownDomain';

export const FEDERATION_DOMAIN = config.federation.domain;
export const ACTOR_DOMAIN = config.federation.actorDomain;
if (ACTOR_DOMAIN !== FEDERATION_DOMAIN) {
  logger.warn(
    `Federation domains differ: ACTOR_DOMAIN=${ACTOR_DOMAIN} FEDERATION_DOMAIN=${FEDERATION_DOMAIN}`,
  );
}
export const OXY_API_URL = config.oxyApiUrl;

export const FEDERATION_ENABLED = config.federation.enabled;
export const FEDERATION_MAX_CONTENT_LENGTH = config.federation.maxContentLength;
export const FEDERATION_DELIVERY_RETRIES = config.federation.deliveryRetries;
/**
 * Every moderation block in force, in the exact form the public transparency
 * page renders — the committed policy file unioned with the
 * `FEDERATION_BLOCKED_DOMAINS` emergency lever. See
 * {@link ./federationBlockPolicy} for why the list is committed rather than
 * configured.
 */
export const FEDERATION_BLOCKS = resolveFederationBlocks(
  getBlockedDomainPolicy(),
  config.federation.blockedDomains,
);

/**
 * The enforced set, DERIVED from the published list rather than assembled beside
 * it. That derivation is what makes the transparency page structurally unable to
 * disagree with the server: a domain can only be blocked here by first being
 * published there.
 */
const FEDERATION_BLOCKED_DOMAINS = new Set(FEDERATION_BLOCKS.map((block) => block.domain));

/**
 * Whether a published moderation block covers the host of `url`. Unlike
 * `isBlockedDomain`, our own domains and the Oxy apex are not blocks.
 */
export function isModerationBlockedUrl(url: string): boolean {
  try {
    const host = canonicalHost(new URL(url).hostname);
    return FEDERATION_BLOCKED_DOMAINS.has(canonicalFederationHost(host));
  } catch {
    return false;
  }
}

export const AP_CONTENT_TYPE = 'application/activity+json';

/**
 * Returns true when an Accept header asks for ActivityPub JSON.
 *
 * Some federated clients send plain `application/ld+json`, differently-cased
 * media types, or profiled JSON-LD variants. Keep this intentionally aligned
 * with the Cloudflare Pages profile worker to avoid profile URL ↔ actor URL
 * redirect loops during ActivityPub discovery.
 */
export function isActivityPubAccept(accept: string | string[] | undefined): boolean {
  if (!accept) return false;
  const value = Array.isArray(accept) ? accept.join(',') : accept;
  const lower = value.toLowerCase();
  return lower.includes('activity+json') || lower.includes('ld+json');
}

/**
 * Per-instance ActivityPub URL builders, bound to Mention's FEDERATION_DOMAIN /
 * ACTOR_DOMAIN via the shared `@oxy.so/federation` factory. The URL SHAPES live in
 * the engine (so every Oxy app federates identically); this module owns only the
 * domain configuration. `actorUrl` is `ACTOR_DOMAIN`-scoped; the rest are
 * `FEDERATION_DOMAIN`-scoped — unchanged from the previous hand-written builders.
 */
export const federationUrls = createUrlBuilders(FEDERATION_DOMAIN, ACTOR_DOMAIN);
export const actorUrl = federationUrls.actor;
export const inboxUrl = federationUrls.inbox;
export const outboxUrl = federationUrls.outbox;
export const featuredUrl = federationUrls.featured;
export const followersUrl = federationUrls.followers;
export const followingUrl = federationUrls.following;
export const sharedInboxUrl = federationUrls.sharedInbox;

/**
 * Canonical href for a hashtag — the SINGLE shape shared by the Note's `Hashtag`
 * `tag` entries and the body linkifier, so a `#tag` in the text and its
 * machine-readable tag point at the same URL. Mirrors Mastodon's `/tags/:name`.
 */
export function hashtagUrl(tag: string): string {
  return `https://${FEDERATION_DOMAIN}/hashtag/${encodeURIComponent(tag)}`;
}

/**
 * Mention's per-instance domain policy, bound via the shared `@oxy.so/federation`
 * factory. `isBlockedDomain` rejects our own ActivityPub domains, the Oxy identity
 * apex (both publish our own users), and every published moderation block
 * ({@link FEDERATION_BLOCKS}); `extractLocalPostId` recognises our own AP post
 * URIs. The URI/domain LOGIC lives in the engine; this module owns the domain
 * configuration.
 *
 * The first two are NOT moderation decisions and are deliberately absent from the
 * published list — see the note in `./federationBlockPolicy`.
 */
const domainPolicy = createDomainPolicy({
  domain: FEDERATION_DOMAIN,
  actorDomain: ACTOR_DOMAIN,
  identityApex: OXY_IDENTITY_APEX,
  blockedDomains: FEDERATION_BLOCKED_DOMAINS,
});

/**
 * The OLD identity's domain on the NEW one (`FEDERATION_ALSO_KNOWN_AS_DOMAIN`:
 * mention.earth on the main service since the Move, docs/mention-org-vacate-earth.md),
 * or undefined. Its actors and objects are still ours: remote servers keep the ids
 * they were sent before the Move, so a reply to, a like of or a boost of a
 * `https://mention.earth/ap/users/<u>/posts/<id>` must still find the local post,
 * and a mention.earth actor must never be fetched as a remote account.
 */
export const LEGACY_FEDERATION_DOMAIN: string | undefined =
  config.federation.alsoKnownAsDomain &&
  canonicalFederationHost(config.federation.alsoKnownAsDomain) !==
    canonicalFederationHost(FEDERATION_DOMAIN)
    ? config.federation.alsoKnownAsDomain
    : undefined;
const legacyDomainPolicy = LEGACY_FEDERATION_DOMAIN
  ? createDomainPolicy({ domain: LEGACY_FEDERATION_DOMAIN })
  : undefined;
/** The old identity's URL builders (its actor ids, keys and inboxes), or undefined. */
export const legacyFederationUrls = LEGACY_FEDERATION_DOMAIN
  ? createUrlBuilders(LEGACY_FEDERATION_DOMAIN)
  : undefined;

/** Judged by the host `domain` reaches, however it is spelled (`canonicalHost`). */
export const isBlockedDomain = (domain: string): boolean => {
  const host = canonicalHost(domain);
  return domainPolicy.isBlockedDomain(host) || (legacyDomainPolicy?.isBlockedDomain(host) ?? false);
};
/** The local post id of one of our AP post URIs, on the federation domain or the old one. */
export const extractLocalPostIdFromApUri = (objectUri: string): string | null =>
  domainPolicy.extractLocalPostId(objectUri) ??
  legacyDomainPolicy?.extractLocalPostId(objectUri) ??
  null;

/** Whether `uri` is the id of one of the OLD identity's actors (`https://<old domain>/ap/users/<u>`). */
export function isLegacyActorUri(uri: unknown): boolean {
  if (typeof uri !== 'string' || !legacyFederationUrls) return false;
  const prefix = legacyFederationUrls.actor('');
  return (
    uri.toLowerCase().startsWith(prefix.toLowerCase()) &&
    /^[A-Za-z0-9_.-]{1,64}$/.test(uri.slice(prefix.length))
  );
}

export const USER_AGENT = `Mention/${FEDERATION_DOMAIN} (ActivityPub)`;

/**
 * Resolve an Oxy user by username (tries getUserByUsername, falls back to searchUsers).
 * Returns the user object or null. Usernames are lowercase, so Oxy is asked for
 * the lowercase name however the caller's source spelled it.
 */
export async function resolveOxyUser(rawUsername: string): Promise<User | null> {
  const username = normalizeActorUsername(rawUsername);
  // Service-authed Oxy client — the process-wide request-auth client is
  // unauthenticated and reserved for validating incoming request tokens
  // (`oxy.auth()`), so resolving a profile on it returns nothing.
  const oxy = getServiceOxyClient();
  try {
    return await oxy.users.byUsername(username);
  } catch (err) {
    logger.debug('[Federation] profile lookup failed; trying profile search', err);
    try {
      const response = await oxy.users.search(username);
      const results = Array.isArray(response) ? response : response?.data;
      return (
        results?.find?.((u: { username?: string }) => u.username?.toLowerCase() === username) ||
        null
      );
    } catch (searchErr) {
      logger.warn('[Federation] Oxy user resolution failed', searchErr);
      return null;
    }
  }
}

/**
 * The same activity as the OLD identity would have sent it: every id of ours on the federation
 * domain (`https://<domain>/ap/…`: the actor, its followers, the object and the activity) moved to
 * the old domain, or undefined when this deployment has no old identity or the activity is not one
 * of ours. Remote servers hold what was federated before the Move under the old ids, so a retraction
 * or an edit of it is only matched in this form; one they hold under the new ids ignores it. The
 * twin's actor is an old actor, so it is signed with that actor's key (`deliverSignedActivity`).
 */
export function legacyTwinActivity(
  activity: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (!LEGACY_FEDERATION_DOMAIN) return undefined;
  const ours = `https://${FEDERATION_DOMAIN}/ap/`;
  if (typeof activity.actor !== 'string' || !activity.actor.startsWith(ours)) return undefined;
  const legacy = `https://${LEGACY_FEDERATION_DOMAIN}/ap/`;
  return JSON.parse(JSON.stringify(activity).split(ours).join(legacy)) as Record<string, unknown>;
}
