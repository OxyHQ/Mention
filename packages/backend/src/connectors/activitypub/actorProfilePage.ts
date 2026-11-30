import { isSameFederationHost } from '@oxy.so/federation';

/** Longer than any profile page a server publishes; a longer value is not one. */
const MAX_PAGE_URL_LENGTH = 2048;

/**
 * The account's HTML profile page on its origin, from the actor document's
 * `url` (`https://mastodon.social/@x`), or `undefined` when it names none Mention
 * can vouch for.
 *
 * The actor `id` is the ActivityPub document; `url` is the page a person reads.
 * It is stored so a federated profile's `rel=canonical` can name that page, and a
 * canonical is a claim made in Mention's name about which page is the original.
 * So the value is never guessed and never taken on the document's word alone:
 *
 * - an https URL with no credentials and no explicit port;
 * - on the actor's OWN host (`www.` aside, {@link isSameFederationHost}). A
 *   document can put any URL in `url`, and a page on another host is not this
 *   server's page about its own account. A bridge's accounts are not read from
 *   here at all: their origin page is derived from the network identity Oxy
 *   assigned (`federatedProfileOriginPage`).
 * - `url` may be a string, a `Link`, or a list of either (Mastodon sends a
 *   string; others send `Link`s, some with a `mediaType`). The first entry that
 *   is an HTML page (no `mediaType`, or `text/html`) is the one read; a later
 *   entry is never a fallback for a first one that failed the host check.
 */
export function actorProfilePageUrl(
  document: Readonly<Record<string, unknown>>,
  actorUri: string,
): string | undefined {
  const href = firstHtmlHref(document.url);
  if (!href || href.length > MAX_PAGE_URL_LENGTH) return undefined;
  let page: URL;
  let actor: URL;
  try {
    page = new URL(href);
    actor = new URL(actorUri);
  } catch {
    return undefined;
  }
  if (page.protocol !== 'https:' || page.username || page.password || page.port) return undefined;
  if (!isSameFederationHost(page.hostname, actor.hostname)) return undefined;
  return page.href;
}

/** The `href` of the first HTML entry of an AS2 `url` value. */
function firstHtmlHref(value: unknown): string | undefined {
  const entries = Array.isArray(value) ? value : [value];
  for (const entry of entries) {
    if (typeof entry === 'string') return entry;
    if (!entry || typeof entry !== 'object') continue;
    const link = entry as { href?: unknown; mediaType?: unknown };
    if (typeof link.href !== 'string') continue;
    if (link.mediaType !== undefined && link.mediaType !== null) {
      if (typeof link.mediaType !== 'string') continue;
      if (link.mediaType.split(';')[0]?.trim().toLowerCase() !== 'text/html') continue;
    }
    return link.href;
  }
  return undefined;
}
