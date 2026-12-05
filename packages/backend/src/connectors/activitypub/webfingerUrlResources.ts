/**
 * WebFinger `resource` values that are HTTPS URLs of a local account.
 *
 * RFC 7033 lets `resource` be any URI, and Mastodon and other servers query
 * WebFinger with the actor id (`https://<host>/ap/users/<user>`) and sometimes
 * the profile page (`https://<host>/@<user>`). The shared engine router
 * (`@oxy.so/federation/node` `createWebfingerRouter`) only reads `acct:` and
 * answers every other resource with `400 Resource must start with acct:`.
 *
 * This wrapper maps those two URL shapes on OUR hosts to the `acct:` resource of
 * the same account and hands that to the next router, so the answer is exactly
 * the one the `acct:` query gets: same subject, same links, same 404/410 for an
 * unknown, hidden or erased account. A URL on a web alias host (`mention.org`)
 * maps to `acct:<user>@<that host>`, which the alias wrapper
 * (`webfingerAliasDomains.ts`) and the handle-domain wrapper
 * (`webfingerHandleDomain.ts`) already answer; any other local host maps to the
 * federation domain.
 *
 * WHAT IT NEVER DOES:
 * - Resolve or proxy another host. An `https:` URL on a host that is not ours is
 *   answered `404` here and nothing is fetched.
 * - Touch an `acct:` resource or a missing, empty or repeated `resource`: those
 *   go to the next router exactly as before.
 */
import { isSameFederationHost, normalizeActorUsername } from '@oxy.so/federation';
import { type RequestHandler, Router } from 'express';
import { pinQuery } from './webfingerAliasDomains';

const ACCT_SCHEME = 'acct:';
const HTTPS_SCHEME = 'https:';
const ACTOR_PATH = /^\/ap\/users\/([A-Za-z0-9_.-]{1,64})\/?$/;
const PROFILE_PATH = /^\/@([A-Za-z0-9_.-]{1,64})\/?$/;

export interface WebfingerUrlResourceOptions {
  /** FEDERATION_DOMAIN: the `acct:` domain the engine answers for. */
  domain: string;
  /** ACTOR_DOMAIN: the host actor ids are minted on. */
  actorDomain: string;
  /** The web alias hosts the alias wrapper answers `acct:` for. */
  aliasDomains: readonly string[];
}

/** What a URL resource maps to: the `acct:` to ask for, or why it cannot be asked for. */
export type WebfingerUrlResource =
  | { kind: 'acct'; resource: string }
  | { kind: 'not-found' }
  | { kind: 'invalid' };

/**
 * The `acct:` resource an `https:` actor or profile URL of a local account maps
 * to. `invalid` for a value that is not an HTTPS URL we can read (malformed, any
 * other scheme, credentials); `not-found` for a well-formed HTTPS URL that is not
 * an actor or profile URL on one of our hosts.
 */
export function webfingerUrlResource(
  resource: string,
  { domain, actorDomain, aliasDomains }: WebfingerUrlResourceOptions,
): WebfingerUrlResource {
  let url: URL;
  try {
    url = new URL(resource);
  } catch {
    return { kind: 'invalid' };
  }
  if (url.protocol !== HTTPS_SCHEME || url.username !== '' || url.password !== '') {
    return { kind: 'invalid' };
  }
  // An actor id or profile URL has no port, query or fragment of its own.
  if (url.port !== '' || url.search !== '' || url.hash !== '') return { kind: 'not-found' };
  const host = url.hostname;
  const aliasHost = aliasDomains.find((alias) => isSameFederationHost(host, alias));
  const isLocal =
    aliasHost !== undefined ||
    isSameFederationHost(host, domain) ||
    isSameFederationHost(host, actorDomain);
  if (!isLocal) return { kind: 'not-found' };
  const match = ACTOR_PATH.exec(url.pathname) ?? PROFILE_PATH.exec(url.pathname);
  if (!match?.[1]) return { kind: 'not-found' };
  const username = normalizeActorUsername(match[1]);
  return { kind: 'acct', resource: `${ACCT_SCHEME}${username}@${aliasHost ?? domain}` };
}

/**
 * The WebFinger router also answering `https:` actor and profile URLs of local
 * accounts. An `acct:` resource, or a `resource` that is not a single non-empty
 * string, reaches `router` untouched; any other value that is not a local actor
 * or profile URL is answered here with 404 (a well-formed HTTPS URL) or 400.
 */
export function withWebfingerUrlResources(
  router: RequestHandler,
  options: WebfingerUrlResourceOptions,
): RequestHandler {
  const wrapper = Router();
  wrapper.get('/webfinger', (req, res, next) => {
    const resource = req.query.resource;
    if (typeof resource !== 'string' || resource === '' || resource.startsWith(ACCT_SCHEME)) {
      return next();
    }
    const target = webfingerUrlResource(resource, options);
    if (target.kind === 'acct') {
      pinQuery(req, { ...req.query, resource: target.resource });
      return next();
    }
    if (target.kind === 'not-found') {
      return res.status(404).json({ error: 'Unknown resource' });
    }
    return res.status(400).json({
      error: 'Resource must be an acct: URI or an https URL of a local actor or profile',
    });
  });
  wrapper.use(router);
  return wrapper;
}
