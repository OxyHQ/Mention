/**
 * Cloudflare's purge call (`POST /zones/:zone/purge_cache` with `{ files }`,
 * `{ prefixes }` or `{ tags }`), and nothing else: the token it is given may only
 * purge the mention.earth and mention.org caches (oxy-infra runbook 73), so this
 * is the whole of what Mention does with Cloudflare.
 *
 * Errors are split by what a retry can change. A 429, a 5xx, a timeout or a
 * refused connection may pass on the next attempt; any other 4xx (a revoked or
 * expired token, a malformed request) will fail the same way every time, so it
 * is reported once rather than retried for ten minutes. Neither error carries
 * the token.
 */

const CLOUDFLARE_API_ORIGIN = 'https://api.cloudflare.com/client/v4';

/**
 * The URLs or prefixes one purge call carries. Cloudflare's own limit is 100 per
 * call on every plan below Enterprise; 30 is what the post-page purge has always
 * sent, and its job sizes and budget are counted in it.
 */
export const CLOUDFLARE_PURGE_MAX_URLS = 30;

/**
 * The cache tags one purge call carries: Cloudflare's limit on every plan below
 * Enterprise ("max operations per request", developers.cloudflare.com, cache
 * purge limits, read 2026-11-30). Tag purges have a budget of their own, much
 * tighter on Free than URL purges (5 a minute per account, bucket 25; Business
 * 10 a second), so a call carries as many as it may.
 */
export const CLOUDFLARE_PURGE_MAX_TAGS = 100;

/** The most items Cloudflare takes in one call, by kind. */
const MAX_ITEMS: Record<PurgeKind, number> = {
  files: CLOUDFLARE_PURGE_MAX_URLS,
  prefixes: CLOUDFLARE_PURGE_MAX_URLS,
  tags: CLOUDFLARE_PURGE_MAX_TAGS,
};

type PurgeKind = 'files' | 'prefixes' | 'tags';

/** One purge call's budget, so a hung connection cannot hold a worker slot. */
const PURGE_REQUEST_TIMEOUT_MS = 10_000;

/** A purge that may succeed if tried again. */
export class CloudflarePurgeRetryableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CloudflarePurgeRetryableError';
  }
}

/** A purge Cloudflare refused in a way no retry changes. */
export class CloudflarePurgeRejectedError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'CloudflarePurgeRejectedError';
  }
}

interface CloudflareEnvelope {
  success?: boolean;
  errors?: Array<{ code?: number; message?: string }>;
}

export interface CloudflarePurgeTarget {
  zoneId: string;
  token: string;
  /** Injected by tests; the global `fetch` otherwise. */
  fetchImpl?: typeof fetch;
}

function describeErrors(body: CloudflareEnvelope | null): string {
  const errors = body?.errors ?? [];
  if (errors.length === 0) return 'no error detail';
  return errors
    .slice(0, 3)
    .map((error) => `${error.code ?? '?'} ${error.message ?? ''}`.trim())
    .join('; ');
}

/** Purge these exact URLs from the zone's cache. Throws on anything but success. */
export async function purgeCloudflareUrls(
  urls: readonly string[],
  target: CloudflarePurgeTarget,
): Promise<void> {
  return purgeCloudflare('files', urls, target);
}

/**
 * Purge everything cached under these prefixes (`host/path`, no scheme). One
 * prefix covers a page with and without its trailing slash and every query
 * string variant (`?utm_source=…`), which purge-by-URL cannot. Measured on the
 * mention.org zone on 2026-11-28: purge-by-URL answered success and the page
 * stayed a cache HIT, while a prefix purge emptied it at once.
 */
export async function purgeCloudflarePrefixes(
  prefixes: readonly string[],
  target: CloudflarePurgeTarget,
): Promise<void> {
  return purgeCloudflare('prefixes', prefixes, target);
}

/**
 * Purge every cached response carrying one of these cache tags (`Cache-Tag`),
 * in every host of the zone. The federated-media proxy tags its responses by
 * remote URL and remote host (`services/media/mediaEdgeTags.ts`), because no
 * list of URLs names every spelling a client may have cached.
 */
export async function purgeCloudflareTags(
  tags: readonly string[],
  target: CloudflarePurgeTarget,
): Promise<void> {
  return purgeCloudflare('tags', tags, target);
}

async function purgeCloudflare(
  kind: PurgeKind,
  urls: readonly string[],
  target: CloudflarePurgeTarget,
): Promise<void> {
  if (urls.length === 0) return;
  if (urls.length > MAX_ITEMS[kind]) {
    throw new RangeError(
      `A Cloudflare purge takes at most ${MAX_ITEMS[kind]} ${kind}, got ${urls.length}`,
    );
  }
  const fetchImpl = target.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(`${CLOUDFLARE_API_ORIGIN}/zones/${target.zoneId}/purge_cache`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${target.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ [kind]: urls }),
      signal: AbortSignal.timeout(PURGE_REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new CloudflarePurgeRetryableError(
      `Cloudflare purge request failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const body = (await response.json().catch(() => null)) as CloudflareEnvelope | null;
  if (response.ok && body?.success === true) return;

  const message = `Cloudflare purge answered ${response.status}: ${describeErrors(body)}`;
  if (response.ok || response.status === 429 || response.status >= 500) {
    throw new CloudflarePurgeRetryableError(message);
  }
  throw new CloudflarePurgeRejectedError(response.status, message);
}
