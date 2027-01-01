/**
 * Web-shell OpenGraph renderer — the `bskyweb` model, ported from the retired
 * Cloudflare Pages `_worker.js`.
 *
 * These are the PURE, dependency-light building blocks: they map already-fetched
 * profile / post data into an {@link OgData} record, render the OG/Twitter
 * `<meta>` block, and splice it into a static SPA shell (replacing `<title>` and
 * injecting the meta before `</head>`). They perform NO IO and NEVER import the
 * server module / models, so they are unit-testable in isolation and can be
 * called from the request path without pulling a heavy dependency graph.
 *
 * The IO layer (fetching the shell, the Oxy profile, and the hydrated post) lives
 * in `routes/webShell.routes.ts`, which is the only caller of these functions.
 */
import { getNormalizedUserHandle } from '@oxy.so/core';
import type { AccountKind } from '@oxy.so/core';
import { handlePathSegment } from '@mention/shared-types/handle';
import { type ProfileLayout, resolveProfileLayout } from '@mention/shared-types/profileUrls';
import type { HydratedPost } from '@mention/shared-types';
import type { RemoteProfileStats } from '@mention/shared-types/profile';
import {
  HOME_PAGE_VARIANTS,
  homePageVariant,
  isMentionOrigin,
  schemaOrgProfileType,
  siteStructuredData,
  interfaceLanguageOf,
  type INTERFACE_LANGUAGES,
} from '@mention/shared-types/seo';
import { toReaderText } from '@mention/shared-types/textEntities';
import { isAbsoluteHttpUrl, resolveMediaRef } from '../../utils/mediaResolver';
import { config } from '../../config';
import type { PrerenderPost } from './prerender';
import { exploreCopy, pageLanguageOf } from './publicPageLinks';

/** Normalized OG payload injected into a shell for one profile / post URL. */
export interface OgData {
  title: string;
  description: string;
  /** Absolute image URL; omitted entirely when the entity has no image. */
  image?: string;
  imageWidth?: number;
  imageHeight?: number;
  imageType?: string;
  imageAlt?: string;
  url: string;
  /** OpenGraph object type (`profile` | `article`). */
  type: string;
  /** `profile:username` for an `og:type=profile` document. */
  profileUsername?: string;
  /** BCP-47 language of the public document. */
  lang?: string;
  /** Search indexing policy. Public entity pages default to index/follow. */
  robots?: 'index,follow' | 'noindex,follow' | 'noindex,nofollow';
  /**
   * Leave the `<link rel="canonical">` out: a `noindex` page that repeats
   * another one (a profile's tab) must not also name that page as its canonical,
   * which tells a search engine the two are one.
   */
  omitCanonical?: boolean;
  /** The page's other languages, itself included, as `<link rel="alternate" hreflang>`. */
  alternates?: readonly { hreflang: string; href: string }[];
  /** JSON-LD entity represented by the public profile or post. */
  jsonLd?: Record<string, unknown>;
  /**
   * The page's largest contentful paint image, at the EXACT URL the app's media
   * card requests (`thumbUrl`, else `url`): preloaded at high priority, and the
   * card loads it eagerly (`frontend/lib/lcpImage.ts`).
   */
  lcpImage?: string;
  /**
   * The image the dark scheme paints in `lcpImage`'s place (a profile with a dark banner): then each is
   * preloaded only where its scheme applies, and `lcpImage` alone is the light scheme's.
   */
  lcpImageDark?: string;
  /** A public, ungated post's first frame (`prerender.ts`), shown before the app runs. */
  prerender?: PrerenderPost;
  /** A video page's playable file, as `og:video` (`videoPage.ts`). */
  video?: { url: string; type?: string; width?: number; height?: number };
  /**
   * The page's embeddable player (`/embed/<id>`): the card becomes
   * `twitter:card=player`, which X and others play in place.
   */
  player?: { url: string; width: number; height: number };
  /** The page's oEmbed document, announced with `<link rel="alternate">` for discovery. */
  oembed?: { href: string; title: string };
}

/** The `<link rel=preload>` for a page's LCP image, or nothing. */
export function lcpPreloadHtml(og: OgData | null): string {
  const isUrl = (url: string | undefined): url is string => !!url && /^https?:\/\//i.test(url);
  const light = isUrl(og?.lcpImage) ? og.lcpImage : undefined;
  const dark = isUrl(og?.lcpImageDark) ? og.lcpImageDark : undefined;
  const preload = (href: string, scheme?: 'light' | 'dark') =>
    `<link rel="preload" as="image" href="${escapeHtml(href)}"${scheme ? ` media="(prefers-color-scheme: ${scheme})"` : ''} fetchpriority="high" data-mention-lcp>`;
  // Two images: each is preloaded where its scheme applies, so a reader never fetches the one they will not see.
  if (dark) return (light ? preload(light, 'light') : '') + preload(dark, 'dark');
  return light ? preload(light) : '';
}

/** Canonical web origin used for `og:url` (the apex the SPA is served from). */
const WEB_ORIGIN = config.web.origin;

/** The brand image a page without one of its own shares (`frontend/public/og-image.jpg`). */
const BRAND_IMAGE = {
  image: `${WEB_ORIGIN}/og-image.jpg`,
  imageWidth: 1200,
  imageHeight: 630,
  imageType: 'image/jpeg',
  imageAlt:
    'Two people lean toward a blue Mention mark surrounded by green leaves and speech bubbles.',
} as const;

/**
 * Homepage metadata is served ONLY by the exact apex root route, never baked into
 * the SPA fallback. `language` is the address's `?hl=`: Mention's homepage is
 * served in each of `HOME_PAGE_VARIANTS`, each its own canonical page naming the
 * others (`hreflang`), English being the default. Another deployment's homepage
 * is one English page. The app claims no head on Home, so this one stays.
 */
export function mapHomepageOg(language?: unknown): OgData {
  const name = config.deployment?.branding.name ?? 'Mention';
  const url = `${WEB_ORIGIN}/`;
  const page: Pick<OgData, 'type' | 'robots' | 'jsonLd'> = {
    type: 'website',
    robots: 'index,follow',
    jsonLd: siteStructuredData({
      origin: WEB_ORIGIN,
      name,
      logoUrl: config.deployment?.branding.logoUrl,
    }),
  };
  if (!isMentionOrigin(WEB_ORIGIN)) {
    return {
      ...page,
      title: `${name}: a social network connected to the Fediverse`,
      description: `${name} is a social network on the web. Follow people, share posts and join the conversation — and connect with Mastodon and the rest of the Fediverse.`,
      url,
    };
  }
  const variant = homePageVariant(language);
  return {
    ...page,
    title: variant.title,
    description: variant.description,
    url: `${WEB_ORIGIN}${variant.path}`,
    // The shell is already `lang="en"`; naming it would hold it over the app's own language.
    ...(variant.lang === 'en' ? {} : { lang: variant.lang }),
    alternates: [
      ...HOME_PAGE_VARIANTS.map((other) => ({
        hreflang: other.lang,
        href: `${WEB_ORIGIN}${other.path}`,
      })),
      { hreflang: 'x-default', href: url },
    ],
  };
}

/**
 * The interface language a page was explicitly asked for with `?hl=` (`/?hl=es`, `/@oxy?hl=ja`, `/explore?hl=en`): any language
 * Mention's interface ships in (`INTERFACE_LANGUAGES`, the catalogs of `packages/frontend/locales`), on any page it answers, and only
 * when the address names it; none for any other value, or on another deployment. It travels as the document origin's `interfaceLang`
 * (Bloom's `data-bloom-ui-lang`, `Browser.interfaceLanguage`), never as the document's `lang`: that is the page's content's language
 * (a Spanish post's page, an English profile's), and a localized interface does not change what the content is written in. The page's
 * canonical, robots and alternates are untouched, so a localized copy of a profile or a post is not a page of its own to a search engine,
 * and the homepage's variants (`HOME_PAGE_VARIANTS`: en, es, ca) stay the only ones with copy of their own.
 */
export function requestedInterfaceLanguage(language: unknown): string | undefined {
  if (!isMentionOrigin(WEB_ORIGIN)) return undefined;
  return interfaceLanguageOf(language);
}

/**
 * The card of a route of the app the shell has no page for: its own title, so no
 * page but the homepage is titled by the brand alone. `label` names the route,
 * none when no route of the app answers the path (`appRouteLabel`).
 */
export function mapAppRouteOg(path: string, label: string | undefined, noindex: boolean): OgData {
  const name = config.deployment?.branding.name ?? 'Mention';
  return {
    title: `${label ?? 'Page not found'} - ${name}`,
    description: `${name} is a social network on the web and Android.`,
    url: `${WEB_ORIGIN}${path}`,
    type: 'website',
    robots: noindex ? 'noindex,follow' : 'index,follow',
    // The app names the canonical of the pages that have one (`PageHead.bloom`).
    omitCanonical: true,
  };
}

/**
 * `/explore`, in the language `?hl=` asked for (`requestedInterfaceLanguage`: English, Spanish or Catalan words, English for any other), which
 * the app's own `seo.explore.*` replaces once it loads. One canonical page, as every page `?hl=` localizes.
 */
export function mapExploreOg(language?: unknown): OgData {
  const name = config.deployment?.branding.name ?? 'Mention';
  const url = `${WEB_ORIGIN}/explore`;
  const page = pageLanguageOf(language);
  const copy = exploreCopy(page);
  return {
    title: copy.title(name),
    description: copy.description(name),
    url,
    type: 'website',
    robots: 'index,follow',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: copy.name,
      url,
      breadcrumb: breadcrumbList([homeCrumb(), { name: copy.name, url }]),
      isPartOf: { '@id': `${WEB_ORIGIN}/#website` },
    },
  };
}

/**
 * The `og:image` for an avatar, always on one of OUR origins.
 *
 * A federated avatar arrives as an absolute URL on the remote instance's own
 * media host, and emitting it verbatim made every card renderer — crawlers,
 * Slack, WhatsApp, the browser's own preview — fetch the image straight from
 * that third party. `resolveMediaRef` is the codebase's single answer to that
 * question: a remote reference comes back proxied, a bare Oxy file id comes back
 * on the Oxy CDN, both at card size.
 *
 * It is also the profile's structured-data `image`, which a search engine
 * rejects unless it is a real URL: a reference that is neither an `http(s)` URL
 * nor a file id (a `data:` URI, a relative path, blank), or one that resolves to
 * no URL a crawler can fetch, names no image and is left out.
 */
export function ogImageForAvatar(avatar: unknown): string | undefined {
  if (typeof avatar !== 'string') return undefined;
  const ref = avatar.trim();
  if (!isAbsoluteHttpUrl(ref) && !OXY_FILE_ID_RE.test(ref)) return undefined;
  const resolved = resolveMediaRef(ref);
  // `thumbUrl` is absent only for a URL already on one of our origins, which is
  // servable as it stands.
  return publicUrl(resolved.thumbUrl ?? resolved.url);
}

/** A file id as Oxy mints them (a UUID or an ObjectId): the one reference that is not a URL. */
const OXY_FILE_ID_RE = /^[A-Za-z0-9_-]+$/;

/**
 * `value` as an absolute, encoded URL, or nothing. It must be `https`, unless it
 * is on this instance's own API origin (plain `http` only in local development).
 */
function publicUrl(value: string): string | undefined {
  if (!URL.canParse(value)) return undefined;
  const url = new URL(value);
  const own = url.origin === new URL(config.publicApiUrl).origin;
  return url.protocol === 'https:' || own ? url.href : undefined;
}

/** Shape of the Oxy `/profiles/username/<handle>` payload we read for OG. */
export interface OxyProfileData {
  externalIdentities?: unknown;
  id?: string;
  username?: string;
  name?: { displayName?: string };
  avatar?: string | null;
  bio?: string;
  description?: string;
  createdAt?: string;
  updatedAt?: string;
  links?: string[];
  _count?: { followers?: number; following?: number };
  /** Set on an account Mention minted for a remote (fediverse / atproto) actor. */
  isFederated?: boolean;
  type?: string;
  federation?: { actorUri?: string; domain?: string };
  /**
   * The Oxy account classification: which canonical URL the profile lives at
   * ({@link canonicalProfilePath}) and what schema.org calls it
   * ({@link schemaOrgProfileType}).
   */
  kind?: AccountKind;
  /** Oxy verified the account is who it says: what makes a `project` a brand. */
  verified?: boolean;
  /**
   * `person` or `organization`, as Oxy's per-application profile answers it
   * (`readAppProfile`): which schema.org type the page's entity is. Absent for a
   * remote account and when Oxy could not say; {@link schemaOrgProfileType} then
   * reads `kind`.
   */
  accountType?: 'person' | 'organization';
}

/**
 * Where a profile canonically lives on the web: `/@<handle>`, lowercase, for every account.
 * A profile's layout (`ProfileLayout`: a person's page or a publication's)
 * chooses the page, never the URL; the retired `/c/<handle>` family redirects
 * here.
 *
 * ONE definition, so the OG `og:url` a crawler reads and the redirect a browser
 * follows cannot disagree — a canonical URL that redirects is a canonical URL
 * that is wrong.
 */
export function canonicalProfilePath(profile: Pick<OxyProfileData, 'username'>): string {
  return `/@${handlePathSegment((profile.username ?? '').toLowerCase())}`;
}

/**
 * How a profile's page is laid out: its owner's stored choice
 * ({@link ProfileSeoFacts.profileLayout}) or the default for its kind
 * (`resolveProfileLayout`), a remote account always `standard`.
 */
export function profilePageLayout(
  profile: Pick<OxyProfileData, 'username' | 'kind' | 'isFederated' | 'type'>,
  facts: Pick<ProfileSeoFacts, 'profileLayout'> = {},
): ProfileLayout {
  return resolveProfileLayout(
    { kind: profile.kind, isFederated: isFederatedProfile(profile) },
    facts.profileLayout,
  );
}

/**
 * Whether a profile is a copy of an account on another server (a fediverse,
 * Bluesky or bridged account Mention minted when it resolved the actor). Its
 * page is indexed only when its origin allows it (`originAllowsIndexing`).
 */
export function isFederatedProfile(
  profile: Pick<OxyProfileData, 'username' | 'isFederated' | 'type'>,
): boolean {
  return (
    Boolean(profile.isFederated) ||
    profile.type === 'federated' ||
    // A remote account's handle carries its origin's domain (`user@host`).
    Boolean(profile.username?.includes('@'))
  );
}

/**
 * Escape a string for safe interpolation into HTML attribute / text contexts.
 * Handles the minimum dangerous set (`& < > "`), matching the retired worker.
 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** The territory `og:locale` names for a language written without one (`es` is `es_ES`). */
const OG_LOCALE_TERRITORY: Readonly<Record<string, string>> = {
  ar: 'AR',
  ca: 'ES',
  cs: 'CZ',
  da: 'DK',
  de: 'DE',
  el: 'GR',
  en: 'US',
  es: 'ES',
  eu: 'ES',
  fa: 'IR',
  fi: 'FI',
  fr: 'FR',
  gl: 'ES',
  he: 'IL',
  hi: 'IN',
  hu: 'HU',
  id: 'ID',
  it: 'IT',
  ja: 'JP',
  ko: 'KR',
  nl: 'NL',
  no: 'NO',
  pl: 'PL',
  pt: 'BR',
  ro: 'RO',
  ru: 'RU',
  sv: 'SE',
  th: 'TH',
  tr: 'TR',
  uk: 'UA',
  vi: 'VN',
  zh: 'CN',
};

/**
 * A page language as Open Graph's `og:locale` writes it (`language_TERRITORY`: `es-MX` is `es_MX`,
 * `es` is `es_ES`), or `undefined` for one it cannot name.
 */
export function ogLocale(lang: string | undefined): string | undefined {
  const [language, region] = (lang ?? '').trim().split(/[-_]/);
  const primary = language?.toLowerCase();
  if (!primary || !/^[a-z]{2}$/.test(primary)) return undefined;
  if (region && /^[a-z]{2}$/i.test(region)) return `${primary}_${region.toUpperCase()}`;
  const territory = OG_LOCALE_TERRITORY[primary];
  return territory ? `${primary}_${territory}` : undefined;
}

/**
 * Render the OG/Twitter `<meta>` block for injection into `<head>`. Every dynamic
 * value is HTML-escaped. Every card is `summary_large_image` (a video page's is
 * `player`), so every card has an image: the page's own, else {@link BRAND_IMAGE}.
 */
export function buildOgMetaHtml(og: OgData): string {
  const title = escapeHtml(og.title);
  const description = escapeHtml(og.description);
  const url = escapeHtml(og.url);
  const type = escapeHtml(og.type);
  const robots = escapeHtml(og.robots ?? 'index,follow');

  let html =
    `<meta property="og:type" content="${type}">` +
    `<meta property="og:site_name" content="${escapeHtml(config.deployment?.branding.name ?? 'Mention')}">` +
    (ogLocale(og.lang) ? `<meta property="og:locale" content="${ogLocale(og.lang)}">` : '') +
    `<meta property="og:url" content="${url}">` +
    `<meta property="og:title" content="${title}">` +
    `<meta property="og:description" content="${description}">` +
    (og.profileUsername
      ? `<meta property="profile:username" content="${escapeHtml(og.profileUsername)}">`
      : '') +
    `<meta name="twitter:card" content="${og.player ? 'player' : 'summary_large_image'}">` +
    `<meta name="twitter:title" content="${title}">` +
    `<meta name="twitter:description" content="${description}">` +
    `<meta name="description" content="${description}">` +
    `<meta name="robots" content="${robots}">` +
    (og.omitCanonical ? '' : `<link rel="canonical" href="${url}">`) +
    (og.alternates ?? [])
      .map(
        ({ hreflang, href }) =>
          `<link rel="alternate" hreflang="${escapeHtml(hreflang)}" href="${escapeHtml(href)}">`,
      )
      .join('');

  const card = og.image ? og : BRAND_IMAGE;
  const image = escapeHtml(card.image ?? BRAND_IMAGE.image);
  html +=
    `<meta property="og:image" content="${image}">` +
    `<meta name="twitter:image" content="${image}">`;
  if (card.imageWidth) html += `<meta property="og:image:width" content="${card.imageWidth}">`;
  if (card.imageHeight) html += `<meta property="og:image:height" content="${card.imageHeight}">`;
  if (card.imageType)
    html += `<meta property="og:image:type" content="${escapeHtml(card.imageType)}">`;
  if (card.imageAlt)
    html +=
      `<meta property="og:image:alt" content="${escapeHtml(card.imageAlt)}">` +
      `<meta name="twitter:image:alt" content="${escapeHtml(card.imageAlt)}">`;

  if (og.video) {
    const video = escapeHtml(og.video.url);
    html += `<meta property="og:video" content="${video}">`;
    if (/^https:\/\//i.test(og.video.url)) {
      html += `<meta property="og:video:secure_url" content="${video}">`;
    }
    if (og.video.type) {
      html += `<meta property="og:video:type" content="${escapeHtml(og.video.type)}">`;
    }
    if (og.video.width) html += `<meta property="og:video:width" content="${og.video.width}">`;
    if (og.video.height) html += `<meta property="og:video:height" content="${og.video.height}">`;
  }
  if (og.player) {
    html +=
      `<meta name="twitter:player" content="${escapeHtml(og.player.url)}">` +
      `<meta name="twitter:player:width" content="${og.player.width}">` +
      `<meta name="twitter:player:height" content="${og.player.height}">`;
  }
  if (og.oembed) {
    html += `<link rel="alternate" type="application/json+oembed" href="${escapeHtml(og.oembed.href)}" title="${escapeHtml(og.oembed.title)}">`;
  }

  if (og.jsonLd) {
    // `<` is validly escaped inside JSON and prevents an attacker-controlled
    // string from closing the script element. JSON-LD consumers decode it.
    const json = JSON.stringify(og.jsonLd).replace(/</g, '\\u003c');
    html += `<script type="application/ld+json">${json}</script>`;
  }

  return html.replace(/<(meta|link|script)\b/g, '<$1 data-mention-seo="true"');
}

/**
 * The page's own head for a Bloom document origin request (`X-Bloom-Document:
 * parts`): its `<title>` and the {@link buildOgMetaHtml} block. Every tag also
 * carries `data-bloom-head="server"`, the mark Bloom's runtime reads as "this
 * describes the URL the document was served for": it stays authoritative until
 * the first client-side navigation, which retires it.
 */
export function buildDocumentHeadHtml(og: OgData): string {
  const head = `<title data-mention-seo="true">${escapeHtml(og.title)}</title>${buildOgMetaHtml(og)}`;
  return head.replace(
    /data-mention-seo="true"/g,
    'data-mention-seo="true" data-bloom-head="server"',
  );
}

const TITLE_RE = /<title\b[^>]*>[\s\S]*?<\/title>/i;
const HEAD_CLOSE_RE = /<\/head>/i;

/**
 * Insert an HTML snippet immediately before `</head>` (or prepend it when the
 * shell somehow lacks a head). Used for STATIC `<head>` hints (e.g. `preconnect`)
 * that are independent of the per-request OG block. A function replacement is used
 * so a `$` in the snippet is never treated as a `String.replace` back-reference.
 */
export function injectHeadHtml(shell: string, snippet: string): string {
  if (!snippet) return shell;
  return HEAD_CLOSE_RE.test(shell)
    ? shell.replace(HEAD_CLOSE_RE, () => `${snippet}</head>`)
    : snippet + shell;
}

/** The element id the frontend reads the bootstrap from (`lib/documentBootstrap`). */
export const SHELL_BOOTSTRAP_ELEMENT_ID = 'mention-bootstrap';

/**
 * Public data this document's route resolved while building it, handed to the
 * app so its first request does not have to wait for the same lookup.
 *
 * Only what any anonymous caller can already read: the page is publicly cached,
 * so nothing viewer-relative or permission-gated may go in here.
 */
export interface ShellBootstrap {
  /** A PUBLIC profile page's `/profiles/username/<handle>` payload. */
  profile?: { handle: string; data: OxyProfileData };
}

/**
 * The bootstrap as an inert JSON data block. `type="application/json"` is never
 * executed, so CSP's script rules do not apply to it; `<`, `>`, `&` and the two
 * JavaScript line terminators are escaped so no value can close the element.
 */
export function buildShellBootstrapHtml(bootstrap: ShellBootstrap): string {
  const json = JSON.stringify(bootstrap).replace(
    /[<>&\u2028\u2029]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
  return `<script type="application/json" id="${SHELL_BOOTSTRAP_ELEMENT_ID}">${json}</script>`;
}

/**
 * Splice OG data into a static SPA shell: replace the existing `<title>` and
 * inject the OG/Twitter meta block immediately before `</head>`. When `og` is
 * null the shell is returned verbatim (browsers still boot the SPA; crawlers
 * simply see no rich preview). Function replacements are used so a `$` in the
 * injected content is never interpreted as a `String.replace` back-reference.
 */
export function renderShellWithOg(shell: string, og: OgData | null): string {
  if (!og) return shell;

  const meta = buildOgMetaHtml(og);
  const titleTag = `<title data-mention-seo="true">${escapeHtml(og.title)}</title>`;

  // The exported SPA may already contain generic SEO. Replace that ownership
  // rather than emitting competing canonical/robots/description values.
  // Keep a token boundary where a tag was removed. This transforms a trusted
  // executable shell; it is not an HTML sanitizer.
  let html = shell
    .replace(/<meta\b[^>]*>/gi, (tag) =>
      /\b(?:name|property)\s*=\s*(["'])(?:description|robots|og:[^"']+|twitter:[^"']+)\1/i.test(tag)
        ? ' '
        : tag,
    )
    .replace(/<link\b[^>]*>/gi, (tag) => (/\brel\s*=\s*(["'])canonical\1/i.test(tag) ? ' ' : tag))
    .replace(
      /<script\b[^>]*type\s*=\s*(["'])application\/ld\+json\1[^>]*>[\s\S]*?<\/script>/gi,
      ' ',
    );
  if (og.lang) {
    html = html.replace(
      /<html\b([^>]*)\blang=(['"])[^'"]*\2([^>]*)>/i,
      (_match, before, _quote, after) =>
        `<html${before}lang="${escapeHtml(og.lang ?? 'en')}"${after}>`,
    );
  }
  html = TITLE_RE.test(html)
    ? html.replace(TITLE_RE, () => titleTag)
    : injectHeadHtml(html, titleTag);
  html = HEAD_CLOSE_RE.test(html)
    ? html.replace(HEAD_CLOSE_RE, () => `${meta}</head>`)
    : meta + html;

  return html;
}

/**
 * What Mention itself knows about a profile, beyond the Oxy payload: the
 * author's public post count, and — for a federated account — the origin's own
 * totals and join date (see `remoteProfileStats`). Every field is optional and
 * an absent one is UNKNOWN, never zero.
 */
export interface ProfileSeoFacts {
  postsCount?: number;
  /** The reposts and replies counts the profile's header shows (its first frame). */
  repostsCount?: number;
  repliesCount?: number;
  remote?: RemoteProfileStats;
  /** The layout the owner chose for the page; absent = the kind's default ({@link profilePageLayout}). */
  profileLayout?: ProfileLayout;
}

/** One step of a page's breadcrumb trail. */
interface Crumb {
  name: string;
  url: string;
}

/**
 * A schema.org `BreadcrumbList` from the site's root to this page — the trail
 * Google shows above a result in place of the bare URL. It rides on the page's
 * own entity (`WebPage.breadcrumb`, or a post's `mainEntityOfPage`), so the one
 * JSON-LD document the app adopts after it loads keeps it.
 */
export function breadcrumbList(crumbs: readonly Crumb[]): Record<string, unknown> {
  return {
    '@type': 'BreadcrumbList',
    itemListElement: crumbs.map((crumb, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: crumb.name,
      item: crumb.url,
    })),
  };
}

/** The site's root, the first crumb of every trail. */
export function homeCrumb(): Crumb {
  return { name: config.deployment?.branding.name ?? 'Mention', url: `${WEB_ORIGIN}/` };
}

/** The schema.org actions an `InteractionCounter` here counts. */
export type InteractionAction =
  'FollowAction' | 'WriteAction' | 'LikeAction' | 'ShareAction' | 'CommentAction' | 'WatchAction';

/**
 * A schema.org `InteractionCounter` for one action type, or nothing when the
 * count is unknown or the author hid it (`null`).
 */
export function interactionCounter(action: InteractionAction, count: number | null | undefined) {
  return typeof count === 'number' && Number.isFinite(count) && count >= 0
    ? [
        {
          '@type': 'InteractionCounter',
          interactionType: `https://schema.org/${action}`,
          userInteractionCount: count,
        },
      ]
    : [];
}

/**
 * Map an Oxy profile payload (`/profiles/username/<handle>`) into OG data. Works
 * for local and federated handles — both resolve through the Oxy API. Returns
 * null when the handle is unknown (no `username`).
 *
 * The JSON-LD is Google's `ProfilePage`: the person (or organization — a
 * publication's page presents one, {@link profilePageLayout}) as `mainEntity`, with their followers as `interactionStatistic` and what they
 * did — posts written, accounts followed — as `agentInteractionStatistic`.
 *
 * A federated account is an Oxy account minted the day Mention first resolved
 * the actor, so its Oxy `createdAt` is a discovery date and its Oxy follow
 * graph holds only the follows made through this server. Its join date and
 * totals therefore come from the origin ({@link ProfileSeoFacts.remote}), and
 * are left out — not zeroed — when the origin did not report them.
 */
/**
 * Title templates per interface language: the exact order and punctuation the
 * request mandates, keyed by language so a missing entry fails typecheck.
 * Placeholders: `{name}` = display-name or @handle, `{brand}` = deployment
 * brand (always "Mention" on the public site).
 */
interface ProfileTitleTemplate {
  withName: string;
}

const PROFILE_TITLE_TEMPLATES: Readonly<
  Record<(typeof INTERFACE_LANGUAGES)[number], ProfileTitleTemplate>
> = {
  ar: { withName: `{name} على ${'{brand}'}` },
  bn: { withName: `${'{brand}'}-এ {name}` },
  ca: { withName: `{name} a ${'{brand}'}` },
  de: { withName: `{name} auf ${'{brand}'}` },
  en: { withName: `{name} on ${'{brand}'}` },
  es: { withName: `{name} en ${'{brand}'}` },
  fr: { withName: `{name} sur ${'{brand}'}` },
  hi: { withName: `${'{brand}'} पर {name}` },
  id: { withName: `{name} di ${'{brand}'}` },
  it: { withName: `{name} su ${'{brand}'}` },
  ja: { withName: `{name} - ${'{brand}'}` },
  pt: { withName: `{name} no ${'{brand}'}` },
  ru: { withName: `{name} в ${'{brand}'}` },
  tr: { withName: `{name} - ${'{brand}'}` },
  zh: { withName: `{name} - ${'{brand}'}` },
};

/**
 * Build the localized profile page title from the name part (`<N>` = display
 * name or `@username`), brand, and the resolved interface language.  Unknown or
 * absent languages fall back to the original English title.
 */
export function localizedProfileTitle(
  name: string,
  brand: string,
  rawLanguage: string | undefined,
): string {
  const lang = interfaceLanguageOf(rawLanguage);
  const template = lang ? PROFILE_TITLE_TEMPLATES[lang] : undefined;
  // Fallback to English template for unknown languages.
  const t = template ?? PROFILE_TITLE_TEMPLATES.en;
  return t.withName.replace('{name}', name).replace('{brand}', brand);
}

export function mapProfileOg(
  data: OxyProfileData | null | undefined,
  facts: ProfileSeoFacts = {},
  options: { adult?: boolean; interfaceLanguage?: string } = {},
): OgData | null {
  if (!data?.username) return null;

  const username = data.username.toLowerCase();
  const displayName = data.name?.displayName?.trim();
  const avatar = data.avatar;
  const url = `${WEB_ORIGIN}${canonicalProfilePath(data)}`;
  const name = displayName || `@${username}`;
  const brand = config.deployment?.branding.name ?? 'Mention';
  // <N> for the title: display name with handle, or bare handle.
  const titleNamePart = displayName ? `${displayName} (@${username})` : `@${username}`;

  // Localized title — <title>, og:title and twitter:title only.
  const title = localizedProfileTitle(titleNamePart, brand, options.interfaceLanguage);

  // An adult account (`indexability.ts`): who it is and where, nothing it wrote
  // or uploaded.  Description stays English.
  if (options.adult) {
    return {
      title,
      description: `@${username} on ${brand}.`,
      url,
      type: 'profile',
      profileUsername: username,
      robots: 'noindex,nofollow',
    };
  }
  const bio = (data.bio || data.description || '').trim();
  // A profile with no bio still gets a real description: an empty one leaves
  // the search snippet to whatever the crawler scrapes from the app chrome.
  // Description stays English — only the title is localized.
  const description =
    bio ||
    (displayName
      ? `${displayName} (@${username}) is on ${brand}. See their posts, replies and media.`
      : `@${username} is on ${brand}. See their posts, replies and media.`);
  const isFederated = Boolean(data.isFederated || data.type === 'federated');

  const followers = isFederated ? facts.remote?.followersCount : data._count?.followers;
  const following = isFederated ? facts.remote?.followingCount : data._count?.following;
  const createdAt = isFederated ? facts.remote?.joinedAt : data.createdAt;
  // The origin's total, as the page's posts stat shows it; Mention's own count
  // holds only the posts it imported.
  const postsCount = isFederated
    ? (facts.remote?.postsCount ?? facts.postsCount)
    : facts.postsCount;

  // The origin actor is the same person on the network they post from.
  const actorUri = isFederated ? data.federation?.actorUri : undefined;
  const sameAs = [
    ...new Set(
      [...(data.links ?? []), ...(actorUri ? [actorUri] : [])].filter((link) =>
        /^https?:\/\//i.test(link),
      ),
    ),
  ];

  const image = ogImageForAvatar(avatar);

  const interactionStatistic = interactionCounter('FollowAction', followers);
  const agentInteractionStatistic = [
    ...interactionCounter('WriteAction', postsCount),
    ...interactionCounter('FollowAction', following),
  ];

  return {
    title,
    description,
    image,
    url,
    type: 'profile',
    profileUsername: username,
    robots: 'index,follow',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'ProfilePage',
      url,
      breadcrumb: breadcrumbList([homeCrumb(), { name, url }]),
      ...(createdAt ? { dateCreated: createdAt } : {}),
      ...(data.updatedAt ? { dateModified: data.updatedAt } : {}),
      mainEntity: {
        '@type': schemaOrgProfileType({
          ...data,
          isFederated: isFederatedProfile(data),
          layout: profilePageLayout(data, facts),
          accountType: data.accountType,
        }),
        ...(data.id ? { identifier: data.id } : {}),
        name,
        alternateName: `@${username}`,
        url,
        ...(bio ? { description: bio } : {}),
        ...(image ? { image } : {}),
        ...(sameAs.length ? { sameAs } : {}),
        ...(interactionStatistic.length ? { interactionStatistic } : {}),
        ...(agentInteractionStatistic.length ? { agentInteractionStatistic } : {}),
      },
    },
  };
}

/**
 * What a hashtag's page is to a search engine: listable posts carry it, none
 * does, or the tag or its newest posts are adult (`indexability.ts`).
 */
export type HashtagVerdict = 'indexed' | 'empty' | 'adult';

/**
 * A hashtag's page. `tag` is normalized (`normalizeHashtag`), so every spelling
 * of it — `#Gaza`, `/hashtag/GAZA` — names one canonical URL. Indexed only while
 * some post Mention would list carries it: an empty tag page is a soft 404. An
 * adult one is not described at all.
 */
export function mapHashtagOg(tag: string, verdict: HashtagVerdict): OgData {
  const brand = config.deployment?.branding.name ?? 'Mention';
  const url = `${WEB_ORIGIN}/hashtag/${encodeURIComponent(tag)}`;
  return {
    title: `#${tag} on ${brand}`,
    description: `The latest posts about #${tag} on ${brand}.`,
    url,
    type: 'website',
    robots:
      verdict === 'indexed'
        ? 'index,follow'
        : verdict === 'empty'
          ? 'noindex,follow'
          : 'noindex,nofollow',
    ...(verdict === 'adult'
      ? {}
      : {
          jsonLd: {
            '@context': 'https://schema.org',
            '@type': 'CollectionPage',
            name: `#${tag}`,
            url,
            breadcrumb: breadcrumbList([homeCrumb(), { name: `#${tag}`, url }]),
            isPartOf: { '@id': `${WEB_ORIGIN}/#website` },
          },
        }),
  };
}

/**
 * The safety verdict a post's OG card is rendered under. Required rather than
 * optional so no future caller can render a card without having decided: an
 * unfurler has no viewer, so there is no per-user setting to consult and no way for
 * the people in that chat to opt in.
 */
export interface PostOgSafety {
  /**
   * Whether the post may only be shown behind a warning (sensitive/NSFW, or a
   * federated content warning). Computed by the caller from the RAW post row, which
   * carries every signal — see `mtn/feed/feedSafety.requiresContentWarning`.
   */
  requiresWarning: boolean;
  /** The federated content-warning label, when the post carries one. */
  contentWarning?: string;
}

/** Google reads a headline up to this many characters. */
const HEADLINE_LENGTH = 110;

/**
 * Description used for a gated post that carries no content-warning label of its
 * own. Deliberately says nothing about the post beyond the fact that it is gated.
 */
const GATED_POST_DESCRIPTION = 'This post is marked sensitive. Open it on Mention to view it.';

/**
 * Map a hydrated post into OG data. Media / poster / link-preview URLs are
 * already absolute (resolved server-side during hydration). The author avatar is
 * a canonical Oxy `User` shape: a federated absolute URL or a bare Oxy file id
 * resolved to its public CDN URL through the SDK — never a pre-resolved
 * `avatarUrl` shim.
 *
 * A post that {@link PostOgSafety.requiresWarning} gets NO image and none of its
 * body text. An unfurl renders at full size in Slack / Discord / iMessage for
 * everyone in the conversation, with no content warning and nobody having opted in —
 * so emitting the media there defeats the in-app warning completely, for people who
 * never asked to see it. Title and URL still go out: attributing a post to its
 * author and linking to it reveals nothing the warning was protecting, and a card
 * with no metadata at all would just look broken. The description carries the
 * author's own content warning when there is one (the fediverse convention — it is
 * written precisely to be read INSTEAD of the body), else a neutral notice.
 */
export function mapPostOg(
  post: HydratedPost,
  id: string,
  safety: PostOgSafety,
  shape: { isBoost: boolean } = { isBoost: false },
): OgData {
  const user = post.user;
  const handle = getNormalizedUserHandle(user);
  const author = user.name?.displayName?.trim() || (handle ? `@${handle}` : 'Someone');
  const brand = config.deployment?.branding.name ?? 'Mention';
  const url = `${WEB_ORIGIN}/p/${encodeURIComponent(id)}`;

  if (safety.requiresWarning) {
    const warning = safety.contentWarning?.trim();
    return {
      title: `${author} on ${brand}`,
      description: cutAtWord(warning || GATED_POST_DESCRIPTION, 200),
      url,
      type: 'article',
      robots: 'noindex,nofollow',
    };
  }

  // A boost has an intentionally empty body — its renderable text and media
  // live on the boosted original (embedded at maxDepth:1), so a boost's card
  // describes that. A quote's card never borrows from the post it quotes: those
  // are another author's words and media, which the quote's own safety verdict
  // says nothing about.
  const original = post.quotedPost ? undefined : post.originalPost?.content;
  const bodyText = cardText(post.content?.text?.trim() || original?.text);
  const media = (post.content?.media?.length ? post.content.media : original?.media) ?? [];

  // `og:image` must be an IMAGE: a video's own file is not one, its poster is.
  const first = media[0];
  const mediaImage =
    first?.type === 'video' ? first.posterUrl || first.thumbUrl : first?.url || first?.thumbUrl;
  const documentImage = post.documents?.[0]?.imageUrl;
  const avatarImage = ogImageForAvatar(user.avatar);
  const image = mediaImage || documentImage || avatarImage || undefined;
  const imageIsMedia = Boolean(mediaImage) && image === mediaImage;
  // What the media card renders first: an image's thumb (a GIF animates only at
  // its original), never a video's file.
  const lcpImage =
    first?.type === 'image'
      ? first.thumbUrl || first.url
      : first?.type === 'gif'
        ? first.url || first.fullUrl || first.thumbUrl
        : undefined;

  const authorHandle = handle ? `@${handle}` : author;
  const createdAt = post.metadata?.createdAt;
  const updatedAt = post.metadata?.updatedAt;
  const lang = post.content?.textLang || post.metadata?.language;
  const snippet = bodyText ? cutAtWord(bodyText, 70) : '';

  // The pictures of the post: an image's own file, a video's poster.
  const images = media
    .map((item) =>
      item.type === 'video' ? item.posterUrl || item.thumbUrl : item.url || item.thumbUrl,
    )
    .filter((value): value is string => Boolean(value));
  const videos = media
    .filter((item) => item.type === 'video' && item.url && (item.posterUrl || item.thumbUrl))
    .map((item) => ({
      '@type': 'VideoObject',
      name: snippet || `Video by ${author} on ${brand}`,
      // Required by Google's video results. The author's own words about the
      // clip first, then the post around it, then who posted it.
      description: codePointPrefix(
        item.alt?.trim() ||
          bodyText ||
          `A video posted by ${author} (${authorHandle}) on ${brand}.`,
        500,
      ),
      contentUrl: item.url,
      thumbnailUrl: item.posterUrl || item.thumbUrl,
      ...(createdAt ? { uploadDate: createdAt } : {}),
      ...(typeof item.durationSec === 'number' && item.durationSec > 0
        ? { duration: `PT${Math.round(item.durationSec)}S` }
        : {}),
    }));

  // What the author chose to hide is `null` and stays unsaid.
  const engagement = post.engagement;
  const interactionStatistic = [
    ...interactionCounter('LikeAction', engagement?.likes),
    ...interactionCounter('ShareAction', engagement?.reposts),
    ...interactionCounter('CommentAction', engagement?.replies),
  ];
  const replies = engagement?.replies;

  return {
    // The author first — that is who a reader is looking for — then the
    // opening of the post, which is what the page is about.
    title: snippet ? `${author} on ${brand}: "${snippet}"` : `${author} on ${brand}`,
    description: bodyText
      ? cutAtWord(bodyText, 200)
      : `A post by ${author} (${authorHandle}) on ${brand}.`,
    image,
    ...(imageIsMedia && first?.type !== 'video' && first?.width && first?.height
      ? { imageWidth: first.width, imageHeight: first.height }
      : {}),
    ...(imageIsMedia && first?.alt ? { imageAlt: first.alt } : {}),
    url,
    type: 'article',
    lang,
    ...(lcpImage ? { lcpImage } : {}),
    // A boost repeats someone else's post: the original is the page to index,
    // and this one still passes its links on.
    robots: shape.isBoost ? 'noindex,follow' : 'index,follow',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'SocialMediaPosting',
      url,
      identifier: id,
      ...postPage(url, author, handle, snippet),
      headline: cutAtWord(bodyText || `A post by ${author} on ${brand}`, HEADLINE_LENGTH),
      ...(bodyText ? { text: bodyText } : {}),
      ...(createdAt ? { datePublished: createdAt } : {}),
      ...(updatedAt ? { dateModified: updatedAt } : {}),
      ...(lang ? { inLanguage: lang } : {}),
      ...(images.length ? { image: images } : {}),
      ...(videos.length ? { video: videos } : {}),
      author: authorJsonLd(user, author, handle, avatarImage),
      ...(interactionStatistic.length ? { interactionStatistic } : {}),
      ...(typeof replies === 'number' && replies >= 0 ? { commentCount: replies } : {}),
    },
  };
}

/**
 * The page a post is the main entity of, with its trail: the site, the
 * author's profile, the post. Without an author handle there is no profile to
 * link, so the trail is the site and the post.
 */
function postPage(
  url: string,
  author: string,
  handle: string | null,
  snippet: string,
): Record<string, unknown> {
  const profile = handle
    ? [
        {
          name: author,
          url: `${WEB_ORIGIN}${canonicalProfilePath({ username: handle })}`,
        },
      ]
    : [];
  return {
    mainEntityOfPage: {
      '@type': 'WebPage',
      '@id': url,
      breadcrumb: breadcrumbList([homeCrumb(), ...profile, { name: snippet || 'Post', url }]),
    },
  };
}

/**
 * A post's author as schema.org reads one. Its `url` is the author's canonical
 * profile — `/@<handle>`, the rule {@link canonicalProfilePath} applies — because
 * a profile link that redirects is not the profile.
 */
function authorJsonLd(
  user: HydratedPost['user'],
  name: string,
  handle: string | null,
  image: string | undefined,
): Record<string, unknown> {
  return {
    '@type': schemaOrgProfileType({
      kind: user.kind,
      verified: user.verified,
      username: handle,
      isFederated: user.isFederated,
    }),
    name,
    alternateName: handle ? `@${handle}` : name,
    ...(handle
      ? {
          url: `${WEB_ORIGIN}${canonicalProfilePath({ username: handle })}`,
        }
      : {}),
    ...(image ? { image } : {}),
  };
}

/**
 * A public reply as a `Comment` on the post it answers — the `comment` a
 * discussion page is read by: its permalink, who wrote it, when, what it says
 * and the likes and reposts the page prints for it (`counts`). Null for a reply with no author to name, nothing to say or no date: Google
 * needs all three.
 *
 * `text` is the words the page shows for the reply (`prerenderListPost`), so the
 * structured data says exactly what a reader sees; it defaults to the reply's own.
 * The caller decides WHICH replies are shown here (`selectIndexableReplies`); this
 * only describes one.
 */
export function mapReplyComment(
  reply: HydratedPost,
  id: string,
  text: string = cardText(reply.content?.text),
  counts?: { likes?: number; reposts?: number },
): Record<string, unknown> | null {
  const handle = getNormalizedUserHandle(reply.user);
  const published = new Date(reply.metadata?.createdAt ?? Number.NaN);
  if (!handle || !text || Number.isNaN(published.getTime())) return null;

  const name = reply.user.name?.displayName?.trim() || `@${handle}`;
  const interactionStatistic = [
    ...interactionCounter('LikeAction', counts?.likes),
    ...interactionCounter('ShareAction', counts?.reposts),
  ];
  return {
    '@type': 'Comment',
    url: `${WEB_ORIGIN}/p/${encodeURIComponent(id)}`,
    text,
    datePublished: published.toISOString(),
    author: authorJsonLd(reply.user, name, handle, ogImageForAvatar(reply.user.avatar)),
    ...(interactionStatistic.length ? { interactionStatistic } : {}),
  };
}

/** A hydrated body as one line of reader text: mentions as their labels, whitespace collapsed. */
function cardText(text: string | undefined): string {
  return toReaderText(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The first `max` characters (code points, not UTF-16 units), so a cut never
 * splits a surrogate pair: a lone half would reach the page as U+FFFD.
 */
function codePointPrefix(text: string, max: number): string {
  const points = Array.from(text);
  return points.length <= max ? text : points.slice(0, max).join('');
}

/**
 * The opening of a text, at most `max` characters including the ellipsis, cut at
 * a word and never through a surrogate pair.
 */
export function cutAtWord(text: string, max: number): string {
  if (Array.from(text).length <= max) return text;
  const room = max - 1;
  const cut = codePointPrefix(text, room);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > room * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}
