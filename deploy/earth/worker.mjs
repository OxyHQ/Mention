/**
 * mention.earth's one job after mention.org became Mention's domain: Bluesky handles
 * (docs/mention-org-vacate-earth.md, "Bluesky handles").
 *
 * - `<user>.mention.earth/.well-known/atproto-did` answers the person's DID as text/plain, or 404.
 *   AT Protocol's HTTPS handle verification; no `_atproto` TXT record per person.
 * - Any other path on `<user>.mention.earth` is a 301 to the profile on mention.org. The profile's own
 *   canonical-spelling 301 fixes the case of the username.
 * - The apex and `www` are a 301 to the same path and query on mention.org, except the federation paths while
 *   mention.earth is still the ActivityPub identity (`FEDERATION_PASSTHROUGH`): a redirected inbound POST loses its
 *   signature, and remote servers key every object by its mention.earth id.
 * - The service hosts are never handles: their routes exclude this Worker, and one that reaches it anyway is passed
 *   to its origin untouched.
 */

export const ZONE = 'mention.earth';
export const TARGET = 'https://mention.org';

/** Hosts under the zone that are services, never someone's handle. */
export const SERVICE_LABELS = new Set(['api', 'mcp', 'cloud', 'shell', 'auth']);

/** One DNS label of an AT Protocol handle: letters, digits and inner hyphens, at most 63. */
const HANDLE_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** A DID as AT Protocol accepts one for a handle (`did:plc`, `did:web`). */
const DID = /^did:(?:plc:[a-z2-7]{24}|web:[a-zA-Z0-9.%:-]+)$/;

const ATPROTO_DID_PATH = '/.well-known/atproto-did';

/** How long the edge and resolvers may keep a DID answer (and a 404). Bluesky re-verifies handles on its own. */
const DID_CACHE_SECONDS = 300;

const ACTIVITYPUB_ACCEPT = /application\/(?:activity\+json|ld\+json)/i;

/** The apex paths that stay on mention.earth while it is the ActivityPub identity. */
function isFederationRequest(request, url) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return true;
  const path = url.pathname;
  if (path.startsWith('/ap/') || path === '/ap') return true;
  if (path.startsWith('/.well-known/') || path.startsWith('/nodeinfo')) return true;
  return ACTIVITYPUB_ACCEPT.test(request.headers.get('accept') ?? '');
}

function redirect(location) {
  return new Response(null, {
    status: 301,
    headers: { location, 'cache-control': 'public, max-age=86400' },
  });
}

function plain(status, body) {
  return new Response(body, {
    status,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': `public, max-age=${DID_CACHE_SECONDS}`,
      'x-content-type-options': 'nosniff',
    },
  });
}

/**
 * Where a request goes: `{ kind: 'redirect', location }`, `{ kind: 'did', handle }`, `{ kind: 'notFound' }` or
 * `{ kind: 'origin' }` (served by the host's own origin). Pure, so every rule is tested without a network.
 */
export function route(request, { federationPassthrough }) {
  const url = new URL(request.url);
  const host = url.hostname.toLowerCase();
  if (host === ZONE || host === `www.${ZONE}`) {
    if (federationPassthrough && host === ZONE && isFederationRequest(request, url))
      return { kind: 'origin' };
    return { kind: 'redirect', location: `${TARGET}${url.pathname}${url.search}` };
  }
  if (!host.endsWith(`.${ZONE}`)) return { kind: 'origin' };
  const label = host.slice(0, -(ZONE.length + 1));
  if (SERVICE_LABELS.has(label)) return { kind: 'origin' };
  if (!HANDLE_LABEL.test(label)) return { kind: 'notFound' };
  if (url.pathname === ATPROTO_DID_PATH) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return { kind: 'notFound' };
    return { kind: 'did', handle: label };
  }
  return { kind: 'redirect', location: `${TARGET}/@${label}` };
}

/**
 * The DID the person opted to show for `<handle>.mention.earth`, or null. Mention's API answers
 * `GET /atproto/handles/<handle>/did` with `{ did }` only for a person who turned the handle on; anything else
 * (404, an error, a malformed DID) is "no DID", so a fault never serves someone else's identity.
 */
export async function resolveDid(handle, env, fetchImpl = fetch) {
  const origin = env.MENTION_API_ORIGIN;
  if (!origin) return null;
  let response;
  try {
    response = await fetchImpl(`${origin}/atproto/handles/${encodeURIComponent(handle)}/did`, {
      headers: { accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    return null;
  }
  if (response.status !== 200) return null;
  const body = await response.json().catch(() => null);
  const did = typeof body?.did === 'string' ? body.did : '';
  return DID.test(did) ? did : null;
}

export async function handle(request, env, fetchImpl = fetch) {
  const target = route(request, { federationPassthrough: env.FEDERATION_PASSTHROUGH !== 'off' });
  switch (target.kind) {
    case 'redirect':
      return redirect(target.location);
    case 'notFound':
      return plain(404, 'Not found\n');
    case 'did': {
      const did = await resolveDid(target.handle, env, fetchImpl);
      const response = did ? plain(200, did) : plain(404, 'Not found\n');
      return request.method === 'HEAD' ? new Response(null, response) : response;
    }
    default:
      return fetchImpl(request);
  }
}

export default {
  fetch(request, env) {
    return handle(request, env);
  },
};
