import { createLogger } from '@oxy.so/core/logger';

const logger = createLogger('SEOHandoff');

const documentPaths = new WeakMap<Document, string>();

/** Capture before the router can navigate; the canonical may name a proven alias. */
export function initialSEODocumentPath(document: Document): string {
  let pathname = documentPaths.get(document);
  if (pathname === undefined) {
    pathname = new URL(document.URL).pathname;
    documentPaths.set(document, pathname);
  }
  return pathname;
}

/** Only the backend marks these nodes; ExpoHead owns its own lifecycle. */
export function releaseServerSEO(document: Document): void {
  document.head.querySelectorAll('[data-mention-seo="true"]').forEach((node) => {
    // Helmet updates document.title in place: do not delete the adopted title.
    if (node.tagName === 'TITLE') node.removeAttribute('data-mention-seo');
    else node.remove();
  });
}

/** Compare decoded segments without confusing an encoded slash with a separator. */
function pathKey(pathname: string): string {
  return JSON.stringify(
    pathname
      .replace(/\/+$/, '')
      .split('/')
      .map((segment) => {
        try {
          return decodeURIComponent(segment);
        } catch {
          logger.warn('Malformed route encoding in SEO handoff');
          return segment;
        }
      }),
  );
}

/** Whether two paths name the same route (decoded segments, trailing slash ignored). */
export function samePath(a: string, b: string): boolean {
  return pathKey(a) === pathKey(b);
}

export function matchesSEOPath(url: string, pathname: string): boolean {
  try {
    return pathKey(new URL(url).pathname) === pathKey(pathname);
  } catch {
    logger.warn('Invalid server canonical in SEO handoff');
    return false;
  }
}

/**
 * The server document's own URL on Mention: its `og:url`, or its canonical when
 * it has none. They differ for a federated copy, whose canonical names its page
 * on the origin server (`https://mastodon.social/@x`) while `og:url` stays here.
 * Routes are matched against THIS URL, never an origin's: that page's path
 * (`/@x`) can name a different Mention route (the local `@x`).
 */
function serverPageUrl(document: Document, canonical: HTMLLinkElement): string {
  return (
    document.querySelector<HTMLMetaElement>('meta[data-mention-seo="true"][property="og:url"]')
      ?.content || canonical.href
  );
}

export function releaseServerSEOForNavigation(
  document: Document,
  pathname: string,
  initialTitle?: string,
  siteName = 'Mention',
): void {
  const canonical = document.querySelector<HTMLLinkElement>(
    'link[data-mention-seo="true"][rel="canonical"]',
  );
  if (!canonical?.href) return;
  const initialUrl = serverPageUrl(document, canonical);
  const initialPath = initialSEODocumentPath(document);
  if (pathKey(initialPath) !== pathKey(pathname) && !matchesSEOPath(initialUrl, pathname)) {
    const serverTitle = document.querySelector('title[data-mention-seo="true"]');
    // Helmet may already have updated this very node for the destination.
    // Reset only an unchanged initial title when nobody has adopted it yet.
    const resetTitle = initialTitle !== undefined && serverTitle?.textContent === initialTitle;
    releaseServerSEO(document);
    if (resetTitle) document.title = siteName;
  }
}

/** The hydrated post DTO does not contain every discovery/privacy safety flag. */
export function readServerSEO(document: Document, pathname: string) {
  const canonical = document.querySelector<HTMLLinkElement>(
    'link[data-mention-seo="true"][rel="canonical"]',
  );
  const documentPath = initialSEODocumentPath(document);
  if (!canonical) return undefined;
  const pageUrl = serverPageUrl(document, canonical);
  if (pathKey(documentPath) !== pathKey(pathname) && !matchesSEOPath(pageUrl, pathname))
    return undefined;
  const meta = (selector: string) =>
    document.querySelector<HTMLMetaElement>(`meta[data-mention-seo="true"]${selector}`)?.content;
  const structured = document.querySelector(
    'script[data-mention-seo="true"][type="application/ld+json"]',
  )?.textContent;
  let jsonLd: Record<string, unknown> | undefined;
  try {
    jsonLd = structured ? JSON.parse(structured) : undefined;
  } catch {
    logger.warn('Invalid server structured metadata; omitted during handoff');
  }
  return {
    /** The `rel=canonical` target — an origin's page for a federated copy. */
    url: canonical.href,
    /** This page's own URL on Mention (`og:url`); equals {@link url} unless the copy is federated. */
    pageUrl,
    documentPath,
    title: document.title,
    description: meta('[name="description"]'),
    image: meta('[property="og:image"]'),
    robots: meta('[name="robots"]') || 'noindex,nofollow',
    jsonLd,
  };
}

/** Whether the server document was served for exactly `pathname` (its own request path). */
export function serverDocumentPathIs(
  server: NonNullable<ReturnType<typeof readServerSEO>>,
  pathname: string,
): boolean {
  return pathKey(server.documentPath) === pathKey(pathname);
}

export function matchesServerSEOPath(
  server: ReturnType<typeof readServerSEO>,
  pathname: string,
): boolean {
  return Boolean(
    server &&
      (pathKey(server.documentPath) === pathKey(pathname) ||
        matchesSEOPath(server.pageUrl, pathname)),
  );
}

export function profileSEOPolicy(
  visibility: 'public' | 'private' | 'followers_only' | undefined,
  server?: ReturnType<typeof readServerSEO>,
  searchEngineIndexing?: boolean,
) {
  const restricted = visibility === 'private' || visibility === 'followers_only';
  const authoritative = restricted ? undefined : server;
  // Missing appearance data is UNKNOWN, including failed reads. Only explicit
  // public privacy can authorize fresh bio/image/schema from the client DTO.
  const detailsAllowed = visibility === 'public' && !server?.robots.startsWith('noindex');
  // An account that opted out of search engines stays public to people: its
  // details still render, the page is just not indexed.
  const fresh = !detailsAllowed
    ? 'noindex,nofollow'
    : searchEngineIndexing === false
      ? 'noindex,follow'
      : 'index,follow';
  return {
    detailsAllowed,
    server: authoritative,
    robots: restricted ? 'noindex,nofollow' : authoritative?.robots || fresh,
  };
}
