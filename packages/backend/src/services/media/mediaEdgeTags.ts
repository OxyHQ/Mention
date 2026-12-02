/**
 * The Cloudflare cache tags of a `/media/proxy` or `/media/poster` response,
 * and the tags that purge them.
 *
 * WHY TAGS, NOT URLS — a remote media file is reachable under many URLs, each
 * its own entry under Cloudflare's default cache key (scheme, host, path and
 * the full query string, byte for byte):
 *  - two API hosts (`api.mention.org`, `api.mention.earth`), each in its own zone;
 *  - `?url=<ref>` alone, `&variant=w320|w2048|w96`, and `/media/poster`;
 *  - HLS components, spelled by `URLSearchParams` (`+` for a space, `%7E`) and
 *    carrying `&sig=…[&origin=1]`, whose URLs are only in the playlist;
 *  - any spelling a third party sends (`%3a` for `%3A`, the params reordered,
 *    an extra param), which Business and Free cannot normalise: a custom
 *    query-string cache key is refused there (oxy-infra runbook 72).
 * No list of URLs can name all of them, and purge-by-URL also misses when the
 * Cache Rule matches only GET and HEAD (Cloudflare purges with its own method;
 * measured on the post pages, OxyHQ/Mention#2124). So every response carries
 * the tags below, and a purge names the tags: whatever spelling, variant or
 * host was cached, it carries the same tags.
 *
 *  - `mention-media-url:<hash>` — the remote URL the request asked for
 *    (normalised, then SHA-256, first 128 bits). One post's media, exactly.
 *  - `mention-media-host:<host>` — the remote host, and every parent domain of
 *    it with at least two labels (`files.example.social` → also
 *    `example.social`), so purging a blocked domain also empties the media its
 *    subdomains serve without naming each URL.
 *
 * Cloudflare strips `Cache-Tag` before the response reaches a client.
 */
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { canonicalFederationHost } from '@oxy.so/federation';

/** The response header Cloudflare reads the tags from. */
export const MEDIA_CACHE_TAG_HEADER = 'Cache-Tag';

export const MEDIA_URL_TAG_PREFIX = 'mention-media-url:';
export const MEDIA_HOST_TAG_PREFIX = 'mention-media-host:';

/** Hex characters of the SHA-256 kept in a URL tag: 128 bits. */
const URL_TAG_HASH_LENGTH = 32;

/** A parent domain needs at least this many labels to be tagged (`example.social`, never `social`). */
const MIN_PARENT_LABELS = 2;

/**
 * The spelling of a remote URL that is hashed: the WHATWG serialisation, so
 * `HTTPS://Files.Example/a` and `https://files.example/a` are one file. An
 * unparseable string is hashed as given (the proxy refuses it anyway).
 */
export function normalizeMediaUrl(url: string): string {
  try {
    return new URL(url).href;
  } catch {
    return url;
  }
}

/** The tag of one remote media URL. */
export function mediaUrlTag(url: string): string {
  const hash = createHash('sha256').update(normalizeMediaUrl(url)).digest('hex');
  return `${MEDIA_URL_TAG_PREFIX}${hash.slice(0, URL_TAG_HASH_LENGTH)}`;
}

/** The tag of one remote host (or domain), spelled the way federation blocks compare it. */
export function mediaHostTag(host: string): string {
  return `${MEDIA_HOST_TAG_PREFIX}${canonicalFederationHost(host)}`;
}

/** The canonical host of a URL, or null when it has none. */
export function mediaHostOf(url: string): string | null {
  try {
    const host = canonicalFederationHost(new URL(url).hostname);
    return host.length > 0 ? host : null;
  } catch {
    return null;
  }
}

/** The host and each parent domain of at least two labels. An IP address is only itself. */
function hostAndParents(host: string): string[] {
  if (isIP(host.replace(/^\[|\]$/g, '')) !== 0) return [host];
  const labels = host.split('.');
  const hosts: string[] = [];
  for (let start = 0; labels.length - start >= MIN_PARENT_LABELS; start += 1) {
    hosts.push(labels.slice(start).join('.'));
  }
  return hosts.length > 0 ? hosts : [host];
}

/**
 * The tags of a response to `requestedUrl`. `finalUrl`, when the upstream
 * redirected, adds the hosts the bytes really came from, so a later block of
 * that host also reaches this entry.
 */
export function mediaResponseTags(requestedUrl: string, finalUrl?: string): string[] {
  const tags = new Set<string>([mediaUrlTag(requestedUrl)]);
  for (const url of finalUrl && finalUrl !== requestedUrl
    ? [requestedUrl, finalUrl]
    : [requestedUrl]) {
    const host = mediaHostOf(url);
    if (!host) continue;
    for (const name of hostAndParents(host)) tags.add(mediaHostTag(name));
  }
  return [...tags];
}

/** Whether `host` is `domain` or a subdomain of it. */
function isUnder(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/**
 * The tags that purge every response for these remote URLs and these domains.
 * A domain is one tag that covers it and its subdomains; a URL under one of
 * those domains needs no tag of its own, so a domain purge stays a call or two
 * however many files it held.
 */
export function mediaPurgeTags(input: {
  urls?: readonly string[];
  domains?: readonly string[];
  /** Domains purged by another call (a batch's own domain, purged once at the end): their URLs need no tag here. */
  coveredDomains?: readonly string[];
}): string[] {
  const canonical = (names: readonly string[] | undefined): string[] => [
    ...new Set(
      (names ?? [])
        .map((domain) => canonicalFederationHost(domain))
        .filter((domain) => domain.length > 0),
    ),
  ];
  const domains = canonical(input.domains);
  const covered = [...domains, ...canonical(input.coveredDomains)];
  const tags = new Set<string>(domains.map((domain) => mediaHostTag(domain)));
  for (const url of input.urls ?? []) {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) continue;
    const host = mediaHostOf(url);
    if (host && covered.some((domain) => isUnder(host, domain))) continue;
    tags.add(mediaUrlTag(url));
  }
  return [...tags];
}
