/**
 * The ONE spelling each apex page is served at, and the redirect that gets a
 * request there.
 *
 * A page reached by several spellings is, to a search engine, several pages
 * that Google then has to pick between ("Duplicate, Google chose different
 * canonical than user"): `/@alice%40remote.example` indexed as its own page
 * while every canonical says `/@alice@remote.example`. Every deviation from the
 * canonical spelling is therefore answered ONCE, with a permanent redirect to
 * the final URL, never a chain:
 *
 * - `%40` is `@` (`handlePathSegment` keeps the `@` literal everywhere this
 *   service and the app write a profile URL), and no other escape is touched;
 * - a trailing slash goes (`/explore/` is `/explore`), except the root's;
 * - a FEDERATED handle (`user@domain`) is lowercase: it is stored that way
 *   (`normalizeFederatedAcct`). A local handle keeps its stored spelling: one
 *   account is stored with capitals (`/@Elixyr`), and its canonical says so. A
 *   hashtag is its `normalizeHashtag` form;
 * - click-tracking parameters, and a watch page's `mediaIndex`, name no
 *   different page, so they are dropped. Every other parameter stays, in order;
 * - the retired `/mention?uri=<profile link>` (an imported mention, before the
 *   API pointed each one at its handle) is the account's own page,
 *   `/@user@domain`, when the link names it (`profileAcctFromLink`); one that
 *   names none is left to the route policy's 404.
 *
 * The result is a fixed point: asked again for the URL it returned, it answers
 * `null`, so no pair of rules can loop.
 */

import { profileAcctFromLink } from '../../utils/federation/sourceMentionHandle';
import { normalizeHashtag } from '../../utils/textProcessing';

/**
 * Click-tracking parameters: they name the link someone followed, never a
 * different page. Every one of them makes the same page a new URL to a crawler
 * (99.9% of `/p/*` origin hits were distinct URLs, runbook 74) and a new key to
 * the edge cache.
 */
const TRACKING_PARAM =
  /^(?:utm_[a-z_]+|fbclid|gclid|gbraid|wbraid|dclid|msclkid|yclid|twclid|ttclid|igshid|mc_cid|mc_eid|_hsenc|_hsmi|mkt_tok|ref_src|ref_url)$/i;

/**
 * First path segments that are not pages: federation endpoints, media and the
 * app's own build output. Their paths are other software's to read as written.
 */
const NOT_A_PAGE: ReadonlySet<string> = new Set([
  '.well-known',
  '_expo',
  'ap',
  'media',
  'nodeinfo',
  'xrpc',
]);

/** The four exact legal paths that must bypass canonicalisation so the
 * redirect route sees each spelling as written (no trailing-slash stripping). */
const LEGAL_PATHS: ReadonlySet<string> = new Set(['/terms', '/terms/', '/privacy', '/privacy/']);

/** An escape triplet, or a run of anything else. */
const ESCAPE_OR_TEXT = /%[0-9a-f]{2}|[^%]+|%/gi;

/** Lowercase everything but the escapes, whose hex digits are the URL's own. */
function lowercaseOutsideEscapes(segment: string): string {
  return segment.replace(ESCAPE_OR_TEXT, (part) =>
    part.length === 3 && part[0] === '%' ? part : part.toLowerCase(),
  );
}

function decoded(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/** The path's canonical spelling. */
function canonicalPath(path: string): string {
  let next = path.replace(/%40/gi, '@');
  if (next.length > 1) next = next.replace(/\/+$/, '') || '/';

  const segments = next.split('/');
  const first = segments[1];
  if (first?.startsWith('@')) {
    // Only an account of another server: its handle is stored lowercase.
    if (first.indexOf('@', 1) > 0) segments[1] = lowercaseOutsideEscapes(first);
    next = segments.join('/');
  } else if (first === 'hashtag' && segments.length === 3) {
    const tag = decoded(segments[2]);
    const normalized = tag === null ? '' : normalizeHashtag(tag);
    if (normalized && normalized !== tag) {
      next = `/hashtag/${encodeURIComponent(normalized)}`;
    }
  }
  return next;
}

/** The parameters of a query that name a different page, or `null` when all do. */
function canonicalQuery(path: string, query: string): string | null {
  const params = [...new URLSearchParams(query)];
  const watching = path.startsWith('/watch/');
  const kept = params.filter(
    ([key]) => !TRACKING_PARAM.test(key) && !(watching && key === 'mediaIndex'),
  );
  return kept.length === params.length ? null : new URLSearchParams(kept).toString();
}

/**
 * Where an apex page request must be redirected to reach its canonical
 * spelling, as a path and query; `null` when it already is there.
 */
export function canonicalRequestUrl(originalUrl: string): string | null {
  const queryAt = originalUrl.indexOf('?');
  const rawPath = queryAt < 0 ? originalUrl : originalUrl.slice(0, queryAt);
  const rawQuery = queryAt < 0 ? '' : originalUrl.slice(queryAt + 1);
  if (!rawPath.startsWith('/') || rawPath.startsWith('//')) return null;
  if (NOT_A_PAGE.has(rawPath.split('/')[1] ?? '')) return null;
  // Do not canonicalise the four exact legal paths — the route handler
  // matches `/terms`, `/terms/`, `/privacy` and `/privacy/` as separate
  // paths and must see each spelling as written.
  if (LEGAL_PATHS.has(rawPath)) return null;

  const path = canonicalPath(rawPath);
  if (path === '/mention') {
    const link = new URLSearchParams(rawQuery).get('uri');
    const acct = link ? profileAcctFromLink(link) : undefined;
    if (acct) return `/@${acct}`;
  }
  const query = canonicalQuery(path, rawQuery) ?? rawQuery;
  const target = query ? `${path}?${query}` : path;
  return target === originalUrl ? null : target;
}
