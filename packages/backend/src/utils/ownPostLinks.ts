import { config } from '../config';
import { extractUrls } from './extractUrls';

/**
 * WHICH URLS NAME A POST ON THIS INSTANCE — the backend's single answer.
 *
 * A link to one of our posts is a quote of it, not a web page: the write
 * boundary stores the quote it names (`services/posts/linkedPostQuote`), and
 * hydration leaves that link out of the body's cards because the quote is
 * already on screen (`quotedPostUrls`). Syntactic: nothing here fetches a URL.
 */

/**
 * The hosts whose `/@alice` URLs name a user in OUR namespace, and whose
 * `/p/<id>` URLs name one of our posts.
 *
 * These must be the same hosts the app recognises
 * (`main:packages/frontend/utils/ownProfileLinks.ts`, which derives its list from the
 * app's `WEB_BASE_URL` and is shared by the reader's linkifier and the composer's
 * mention summary), because the decisions are halves of one behaviour: the
 * renderer turns a profile URL into a mention, and `previewableUrls` withholds
 * the preview card that would otherwise sit under it. If the lists disagree the
 * reader sees the mismatch — a mention with a redundant card, or a link that lost
 * its card for no visible reason.
 *
 * The federation domain rather than `FRONTEND_URL`: they agree in production,
 * but `FRONTEND_URL` is a CORS origin and is `http://localhost:8110` in
 * development, where the app's own base URL is not. `ACTOR_DOMAIN` defaults to
 * the same value and is only distinct when actor URIs are served elsewhere. Read
 * from `config` (the same values `connectors/activitypub/constants` exports) so a
 * link-card helper does not reach into the ActivityPub connector.
 *
 * Plus every web host (`config.web.hosts`: `MENTION_WEB_ORIGIN` and its aliases,
 * mention.earth and mention.org on the public instance), the same hosts the app
 * adds from `WEB_ALIAS_HOSTS`: a profile served on mention.org is ours too
 * (docs/mention-org-domain-move.md).
 */
export const OWN_WEB_HOSTS: readonly string[] = [
  ...new Set(
    [config.federation.domain, config.federation.actorDomain, ...config.web.hosts].filter(
      (host): host is string => Boolean(host),
    ),
  ),
];

/**
 * Every host a link to one of our posts can carry. The identity we moved from
 * (`alsoKnownAsDomain`) still counts: its object ids are in posts already sent.
 */
export const OWN_POST_HOSTS: readonly string[] = [
  ...new Set(
    [...OWN_WEB_HOSTS, config.federation.alsoKnownAsDomain]
      .filter((host): host is string => Boolean(host))
      .map(canonicalHost),
  ),
];

/** The post page, `https://<us>/p/<id>`. A page under it (`/p/<id>/boost`) is not the post. */
const POST_PAGE_PATH = /^\/p\/([A-Za-z0-9-]+)\/?$/;

/** The post's ActivityPub object, `https://<us>/ap/users/<username>/posts/<id>`. */
const POST_OBJECT_PATH = /^\/ap\/users\/[^/]+\/posts\/([A-Za-z0-9-]+)\/?$/;

function canonicalHost(host: string): string {
  return host
    .trim()
    .toLowerCase()
    .replace(/^www\./, '');
}

/** The id of the post a URL names IF it is one of ours, whatever its query or fragment. */
export function ownPostLinkId(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
  if (!OWN_POST_HOSTS.includes(canonicalHost(parsed.hostname))) return undefined;
  return POST_PAGE_PATH.exec(parsed.pathname)?.[1] ?? POST_OBJECT_PATH.exec(parsed.pathname)?.[1];
}

/** The links in a text that name one of our posts, in text order, with the post each names. */
export function ownPostLinks(text: string): Array<{ url: string; postId: string }> {
  return extractUrls(text, Number.POSITIVE_INFINITY).flatMap((url) => {
    const postId = ownPostLinkId(url);
    return postId ? [{ url, postId }] : [];
  });
}
