/** @jest-environment jsdom */
import { URL as NodeURL } from 'node:url';
import {
  initialSEODocumentPath,
  matchesServerSEOPath,
  matchesSEOPath,
  profileSEOPolicy,
  readServerSEO,
  releaseServerSEO,
  releaseServerSEOForNavigation,
  serverDocumentPathIs,
} from '../seoHandoff';

let document: Document;

beforeEach(() => {
  document = window.document.implementation.createHTMLDocument();
  Object.defineProperty(document, 'URL', {
    configurable: true,
    value: 'https://mention.earth/@nate',
  });
  Object.defineProperty(globalThis, 'URL', { configurable: true, writable: true, value: NodeURL });
  document.head.innerHTML = `<title data-mention-seo="true">Nate on Mention</title>
    <link data-mention-seo="true" rel="canonical" href="https://mention.earth/@nate">
    <meta data-mention-seo="true" property="og:url" content="https://mention.earth/@nate">
    <script data-mention-seo="true" type="application/ld+json">{"@type":"ProfilePage"}</script>
    <link rel="manifest" href="/manifest.json">`;
  document.body.innerHTML = '<div id="root">Application content</div>';
});

test('keeps complete initial metadata while the same route loads', () => {
  releaseServerSEOForNavigation(document, '/@nate');
  expect(document.querySelector('link[data-mention-seo]')).not.toBeNull();
  expect(document.body.innerHTML).toBe('<div id="root">Application content</div>');
  expect(document.querySelectorAll('link[rel="canonical"]')).toHaveLength(1);
  expect(document.querySelector('script[type="application/ld+json"]')).not.toBeNull();
});

test('handoff preserves title adopted by Helmet and its new canonical', () => {
  document.title = 'Nate (@nate) on Mention';
  const canonical = document.createElement('link');
  canonical.rel = 'canonical';
  canonical.href = 'https://mention.earth/@nate';
  canonical.setAttribute('data-rh', 'true');
  document.head.append(canonical);
  releaseServerSEO(document);
  expect(document.title).toBe('Nate (@nate) on Mention');
  expect(document.querySelectorAll('title')).toHaveLength(1);
  expect(document.querySelectorAll('link[rel="canonical"]')).toHaveLength(1);
  expect(document.querySelector('link[data-mention-seo]')).toBeNull();
  expect(document.querySelector('link[rel="manifest"]')).not.toBeNull();
});

test('navigation to a route without SEO removes old schema and canonical', () => {
  releaseServerSEOForNavigation(document, '/explore');
  expect(document.querySelector('script[type="application/ld+json"]')).toBeNull();
  expect(document.querySelector('link[data-mention-seo]')).toBeNull();
  expect(document.querySelector('meta[property="og:url"]')).toBeNull();
  expect(document.querySelector('link[rel="canonical"]')).toBeNull();
  releaseServerSEOForNavigation(document, '/explore');
});

test('post adoption retains server noindex and sanitized metadata, never guessing from DTO visibility', () => {
  document.head.innerHTML = `<title data-mention-seo="true">Sensitive post</title>
    <link data-mention-seo="true" rel="canonical" href="https://mention.earth/p/123">
    <meta data-mention-seo="true" name="robots" content="noindex,nofollow">
    <meta data-mention-seo="true" name="description" content="Sensitive content">`;
  const seo = readServerSEO(document, '/p/123');
  expect(seo?.robots).toBe('noindex,nofollow');
  expect(seo?.description).toBe('Sensitive content');
  expect(seo?.jsonLd).toBeUndefined();
  expect(seo?.image).toBeUndefined();
  expect(readServerSEO(document, '/p/456')).toBeUndefined();
});

test('a route without SEO receives the instance title instead of the stale profile title', () => {
  releaseServerSEOForNavigation(document, '/settings', document.title, 'Managed Mention');
  expect(document.title).toBe('Managed Mention');
});

test('navigation never overwrites a destination title Helmet already adopted', () => {
  const initialTitle = document.title;
  document.title = 'Explore';
  releaseServerSEOForNavigation(document, '/explore', initialTitle, 'Managed Mention');
  expect(document.title).toBe('Explore');
});

test('malformed route escapes cannot crash the root handoff effect', () => {
  expect(() => releaseServerSEOForNavigation(document, '/%E0%A4%A')).not.toThrow();
  expect(document.querySelector('link[data-mention-seo]')).toBeNull();
});

test('federated encoded handles and trailing slashes retain the matching initial document', () => {
  const canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]')!;
  canonical.href = 'https://mention.earth/@aida_quilcue%40x.com';
  // The server renders `og:url` beside the canonical, and routes match on it.
  document
    .querySelector<HTMLMetaElement>('meta[property="og:url"]')!
    .setAttribute('content', 'https://mention.earth/@aida_quilcue%40x.com');
  releaseServerSEOForNavigation(document, '/@aida_quilcue@x.com/');
  expect(document.querySelector('link[data-mention-seo]')).not.toBeNull();
  expect(matchesSEOPath('https://mention.earth/@a%2Fb', '/@a/b')).toBe(false);
});

test('pending or failed appearance privacy cannot authorize public bio, image or schema', () => {
  expect(profileSEOPolicy(undefined)).toMatchObject({
    detailsAllowed: false,
    robots: 'noindex,nofollow',
  });
  expect(profileSEOPolicy('public')).toMatchObject({
    detailsAllowed: true,
    robots: 'index,follow',
  });
  const restricted = {
    documentPath: '/@nate',
    url: 'https://mention.earth/@nate',
    pageUrl: 'https://mention.earth/@nate',
    title: 'Profile',
    robots: 'noindex,nofollow',
    description: undefined,
    image: undefined,
    jsonLd: undefined,
  };
  expect(profileSEOPolicy(undefined, restricted)).toMatchObject({
    detailsAllowed: false,
    robots: 'noindex,nofollow',
  });
  expect(profileSEOPolicy('public', restricted)).toMatchObject({
    detailsAllowed: false,
    robots: 'noindex,nofollow',
  });
  expect(profileSEOPolicy('private', { ...restricted, robots: 'index,follow' })).toMatchObject({
    detailsAllowed: false,
    robots: 'noindex,nofollow',
    server: undefined,
  });
});

test('an account that opted out of search engines keeps its details, without being indexed', () => {
  expect(profileSEOPolicy('public', undefined, false)).toMatchObject({
    detailsAllowed: true,
    robots: 'noindex,follow',
  });
  expect(profileSEOPolicy('public', undefined, true)).toMatchObject({
    detailsAllowed: true,
    robots: 'index,follow',
  });
  // A private profile stays private whatever the indexing choice.
  expect(profileSEOPolicy('private', undefined, true)).toMatchObject({
    robots: 'noindex,nofollow',
  });
});

test('a verified alias retains its document and canonical proof until ready or genuine navigation', () => {
  Object.defineProperty(document, 'URL', {
    configurable: true,
    value: 'https://mention.earth/@nate-alias',
  });
  initialSEODocumentPath(document);
  releaseServerSEOForNavigation(document, '/@nate-alias');
  expect(document.querySelector('link[data-mention-seo]')).not.toBeNull();
  const server = readServerSEO(document, '/@nate-alias');
  expect(server?.url).toBe('https://mention.earth/@nate');
  expect(matchesServerSEOPath(server, '/@nate-alias')).toBe(true);
  expect(matchesServerSEOPath(server, '/@nate')).toBe(true);
  expect(matchesServerSEOPath(server, '/explore')).toBe(false);
  releaseServerSEOForNavigation(document, '/@nate');
  expect(document.querySelector('link[data-mention-seo]')).not.toBeNull();
  // document.URL changes with history; the initial document identity must not.
  Object.defineProperty(document, 'URL', {
    configurable: true,
    value: 'https://mention.earth/explore',
  });
  releaseServerSEOForNavigation(document, '/explore');
  expect(document.querySelector('link[data-mention-seo]')).toBeNull();
  expect(document.querySelector('script[type="application/ld+json"]')).toBeNull();
});

test('invalid structured data is omitted while the restrictive metadata remains usable', () => {
  document.querySelector('script')!.textContent = 'invalid JSON';
  const server = readServerSEO(document, '/@nate');
  expect(server?.jsonLd).toBeUndefined();
  expect(server?.robots).toBe('noindex,nofollow');
  expect(matchesSEOPath('not an absolute URL', '/@nate')).toBe(false);
});

test('missing canonical metadata never authorizes a body mutation', () => {
  document.querySelector('link[rel="canonical"]')!.remove();
  expect(readServerSEO(document, '/@nate')).toBeUndefined();
  releaseServerSEOForNavigation(document, '/explore');
  expect(document.body.innerHTML).toBe('<div id="root">Application content</div>');
});

test("a federated copy's document describes its own path, though its canonical is the origin's", () => {
  Object.defineProperty(document, 'URL', {
    configurable: true,
    value: 'https://mention.earth/p/019f-copy',
  });
  document.head.innerHTML = `<title data-mention-seo="true">Someone on Mention</title>
    <link data-mention-seo="true" rel="canonical" href="https://origin.example/@someone/1">
    <meta data-mention-seo="true" name="robots" content="noindex,follow">`;
  const server = readServerSEO(document, '/p/019f-copy');
  expect(server?.url).toBe('https://origin.example/@someone/1');
  expect(server?.robots).toBe('noindex,follow');
  expect(server && serverDocumentPathIs(server, '/p/019f-copy')).toBe(true);
  expect(server && serverDocumentPathIs(server, '/p/another')).toBe(false);
});

test("a federated profile's origin canonical never matches the Mention route with its path", () => {
  Object.defineProperty(document, 'URL', {
    configurable: true,
    value: 'https://mention.earth/@x@mastodon.social',
  });
  document.head.innerHTML = `<title data-mention-seo="true">X on Mention</title>
    <link data-mention-seo="true" rel="canonical" href="https://mastodon.social/@x">
    <meta data-mention-seo="true" property="og:url" content="https://mention.earth/@x@mastodon.social">
    <meta data-mention-seo="true" name="robots" content="noindex,follow">`;
  const server = readServerSEO(document, '/@x@mastodon.social');
  expect(server?.url).toBe('https://mastodon.social/@x');
  expect(server?.pageUrl).toBe('https://mention.earth/@x@mastodon.social');
  expect(matchesServerSEOPath(server, '/@x@mastodon.social')).toBe(true);
  // `/@x` is the origin page's path, and a LOCAL Mention account's route.
  expect(matchesServerSEOPath(server, '/@x')).toBe(false);
  expect(readServerSEO(document, '/@x')).toBeUndefined();
  releaseServerSEOForNavigation(document, '/@x');
  expect(document.querySelector('link[data-mention-seo]')).toBeNull();
});

test('a self-canonical document names the same page as its canonical', () => {
  const server = readServerSEO(document, '/@nate');
  expect(server?.url).toBe('https://mention.earth/@nate');
  expect(server?.pageUrl).toBe(server?.url);
});
