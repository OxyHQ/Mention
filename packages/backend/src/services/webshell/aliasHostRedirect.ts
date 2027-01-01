/**
 * The one answer an alias host gives to a page: a permanent redirect to the
 * canonical web origin, in a single hop.
 *
 * This service answers every web host of the app (`config.web.hosts`): the
 * canonical one (`mention.org`) and its aliases (`mention.earth`, and a `www.`
 * twin of any of them). A page served at an alias is a second copy of the
 * canonical one, and what reaches this service from an alias is what the
 * Cloudflare redirect rule on that zone let through: the rule is a dashboard
 * setting, not code, and exempts every request asking for ActivityPub JSON
 * (`Accept: application/activity+json` or `application/ld+json`). Most such
 * requests are answered with JSON or a redirect to it, but a request for a page
 * that has no ActivityPub form (the homepage, a remote profile, a hashtag)
 * negotiates down to `text/html` and was served the app there: an indexable
 * duplicate of the canonical page (`/@nymag.com@bsky.social`, `/hashtag/ccc`).
 *
 * So the rule lives here too, and does not depend on the dashboard's: a GET or
 * HEAD for a page on an alias host is sent once, permanently, to
 * `config.web.origin` at the page's canonical spelling (`canonicalRequestUrl`:
 * `%40` decoded in a profile path, the handle lowercased, no trailing slash, the
 * query kept), so the target is already where the canonical host would have
 * sent it and no second redirect follows.
 *
 * What stays where it is, because it is not a page a search engine indexes or
 * is a real ActivityPub answer: federation endpoints, `.well-known`, media,
 * oEmbed and the build's assets (`NOT_A_PAGE`), any file (`robots.txt`, a
 * sitemap, an image), and an ActivityPub request for the two addresses that
 * answer it — a local profile (a redirect to the actor) and a post (a redirect to
 * its object). Bluesky handles (`<label>.mention.earth`) are not web hosts of
 * the app and never reach this.
 */

import type { NextFunction, Request, Response } from 'express';
import { config } from '../../config';
import { NOT_A_PAGE, canonicalRequestUrl } from './canonicalRequestUrl';

/** Whether the `Accept` header asks for ActivityPub JSON (Mastodon may send `ld+json`). */
export function wantsActivityPub(accept: string | undefined): boolean {
  if (!accept) return false;
  const value = accept.toLowerCase();
  return value.includes('activity+json') || value.includes('ld+json');
}

/** A LOCAL profile path: a single `@handle` segment with no second `@` and no sub-tab. */
export const LOCAL_PROFILE_RE = /^\/@([^/@]+)$/;
/** A post's page, `/p/<id>`. */
export const POST_PAGE_RE = /^\/p\/([^/]+)\/?$/;
/** A path whose last segment names a file by its extension (`/robots.txt`, `/sitemaps/x.xml`). */
const FILE_EXTENSION = /\.[a-z0-9]{1,8}$/i;

/** The hosts that redirect: every alias of the web app, and a `www.` twin of any web host. */
const ALIAS_HOSTS: ReadonlySet<string> = (() => {
  const [canonical, ...aliases] = config.web.hosts;
  const hosts = new Set([...aliases, ...config.web.hosts.map((host) => `www.${host}`)]);
  hosts.delete(canonical);
  return hosts;
})();

/**
 * The host the client asked for: the first `X-Forwarded-Host` token (the ALB's
 * and the edge's record of it) when there is one, else the request's own.
 */
function requestedHost(req: Request): string {
  const forwarded = req.headers['x-forwarded-host'];
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim();
  return (first || req.hostname || '').toLowerCase().replace(/:\d+$/, '');
}

/**
 * Where this request, a GET or HEAD to an alias host, is sent: the same URL on
 * the canonical origin, at its canonical spelling. `null` for any other host or
 * method.
 */
export function aliasCanonicalUrl(req: Request): string | null {
  if ((req.method !== 'GET' && req.method !== 'HEAD') || !ALIAS_HOSTS.has(requestedHost(req))) {
    return null;
  }
  const url = req.originalUrl;
  if (!url.startsWith('/')) return null;
  return `${config.web.origin}${canonicalRequestUrl(url) ?? url}`;
}

/**
 * Whether the answer to this request is a page: not a non-page path, not a file,
 * and not an ActivityPub request for an address that answers it.
 */
function asksForPage(req: Request): boolean {
  const path = req.path;
  const segments = path.split('/');
  const first = segments[1] ?? '';
  if (NOT_A_PAGE.has(first)) return false;
  // A handle's domain looks like an extension (`/@nymag.com`): a profile is a page.
  if (!first.startsWith('@') && !first.toLowerCase().startsWith('%40')) {
    if (FILE_EXTENSION.test(segments[segments.length - 1] ?? '')) return false;
  }
  if (wantsActivityPub(req.headers.accept)) {
    // A handle with an escaped `@` is a remote account's (`/@user%40host`): no local actor.
    const localProfile = LOCAL_PROFILE_RE.test(path) && !/%40/i.test(path);
    if (localProfile || POST_PAGE_RE.test(path)) return false;
  }
  return true;
}

/** Send `req` to its canonical URL: one permanent redirect, cacheable per `Accept`. */
export function redirectToCanonicalUrl(res: Response, location: string): void {
  res.setHeader('Cache-Control', 'public, max-age=3600');
  // The same address answers ActivityPub (JSON, or a redirect to it) to another `Accept`.
  res.vary('Accept');
  res.redirect(301, location);
}

/**
 * Middleware: a page requested at an alias host is redirected to the canonical
 * origin. Mounted before every page route (`routes/webShell.routes.ts`).
 */
export function redirectAliasPageToCanonical(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const location = aliasCanonicalUrl(req);
  if (!location || !asksForPage(req)) {
    next();
    return;
  }
  redirectToCanonicalUrl(res, location);
}
