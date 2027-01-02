/**
 * Public web shell with per-request OpenGraph — the `bskyweb` model.
 *
 * The BACKEND serves the whole apex: `server.ts` mounts the federation routers,
 * then this router, then `apexFrontendProxy` for everything else. So every apex
 * path already reaches here and adding one costs no infrastructure change — the
 * CF Origin Rule that used to route `/@*` and `/p/*` selectively was deleted with
 * the Cloudflare Pages worker on 2026-07-05. For the paths below we serve the
 * static SPA shell HTML with head metadata and JSON-LD
 * injected while leaving the application body unchanged.
 * This replaces the OG injection the retired `_worker.js` used to do at the edge.
 *
 * The shell (Expo's single static `index.html`) is fetched ONCE from the frontend
 * CDN and cached in-memory — it only changes on a frontend deploy. Root-relative
 * asset refs in that HTML (`/_expo/static/...`) resolve against the apex, which
 * CF still serves from Pages, so booting the SPA works unchanged.
 *
 * Everything here is PUBLIC (no auth). Missing entities return real 404s and a
 * transient dependency failure returns 503, avoiding generic-200 soft 404s.
 *
 * AP content negotiation: a request for a LOCAL profile URL (`/@user`, single
 * segment, no `@domain`, no sub-tab) that `Accept`s ActivityPub is 302-redirected
 * to the canonical actor — a GET-only redirect, mirroring the worker. All other
 * requests (browsers, crawlers, federated handles, sub-tabs) get the shell.
 *
 * Every profile lives at `/@<handle>`, whatever its layout (a person's page or
 * a publication's, `ProfileLayout`). The retired `/c/<handle>` family is gone,
 * with no redirect: those addresses answer the app shell's 404
 * (`appRoutePolicy`).
 */
import { handleKey } from '@mention/shared-types/handle';
import { homePageCopy, homePageVariant, isMentionOrigin } from '@mention/shared-types/seo';
import { type PageLanguage, pageLanguageOf } from '../services/webshell/publicPageLinks';
import { externalIdentityReferenceSchema } from '@oxy.so/contracts';
import { getNormalizedUserHandle } from '@oxy.so/core';
import { PROFILE_SUBPATHS, isProfileSubpath } from '@mention/shared-types/profileUrls';
import { Router, type Request, type Response } from 'express';
import { config } from '../config';
import { loadPostRecord } from '../db/posts/postRepository';
import { getOrLoadPostRecord } from '../services/posts/postDetailCache';
import {
  PAGE_REPLY_CANDIDATES,
  pageReplies,
  type ReplySelection,
  selectIndexableReplies,
  withPageReplies,
} from '../services/webshell/postPageReplies';
import { loadIndexableThreadReplies } from '../services/webshell/postPageReplyRows';
import type { PostRecord } from '../db/posts/postRecord';
import type { HydratedPost } from '@mention/shared-types';
import { postHydrationService } from '../services/posts/PostHydrationService';
import { logger } from '../utils/logger';
import {
  type OgData,
  type OxyProfileData,
  type PostOgSafety,
  type ProfileSeoFacts,
  canonicalProfilePath,
  profilePageLayout,
  injectHeadHtml,
  isFederatedProfile,
  lcpPreloadHtml,
  mapExploreOg,
  mapHashtagOg,
  mapHomepageOg,
  mapPostOg,
  mapProfileOg,
  requestedInterfaceLanguage,
  renderShellWithOg,
  buildDocumentHeadHtml,
  buildShellBootstrapHtml,
  type ShellBootstrap,
} from '../services/webshell/webShellRenderer';
import {
  getShellCached,
  hasShellCached,
  postOgCacheKey,
  profileFactsCacheKey,
  profileOgCacheKey,
  videoFactsCacheKey,
} from '../services/webshell/webShellOgCache';
import { rememberHandleOf } from '../services/accounts/profileByHandle';
import { withAccountType } from '../services/webshell/profileAccountType';
import { type DisclosedPost, discloseBoosts } from '../services/monetization/promotion/disclosure';
import {
  EMBED_CSP,
  type VideoFacts,
  mapVideoPageOg,
  oembedPostId,
  renderEmbedPage,
  renderEmbedUnavailable,
  videoFactsOf,
  videoOembed,
  videoPagePath,
} from '../services/webshell/videoPage';
import {
  isFilmId,
  isFilmSlug,
  WATCH_TAB_SLUGS,
  type WatchCatalogCategory,
  type WatchTab,
  watchTabOfSegment,
} from '@mention/shared-types/film';
import { filmAllowedIn, isCountryLimited } from '../services/watch/filmAvailability';
import { mapFilmPageOg } from '../services/webshell/filmPage';
import { filmEngagement } from '../services/watch/filmEngagement';
import { isCatalogPost } from '../services/watch/catalogPost';
import {
  buildCatalog,
  filmSubtitle,
  languageBase,
  publishedCatalog,
  isPublishedFilmPost,
  publishedFilm,
  publishedFilmIdOfSlug,
  toCatalogFilm,
  toCatalogFilmDetail,
} from '../services/watch/filmCatalog';
import {
  mapWatchTabOg,
  type WatchListEntry,
  watchPageLanguage,
  watchTabContent,
} from '../services/webshell/watchPages';
import { filmArtworkMayBeAltered } from '../services/watch/filmLicense';
import {
  filmOriginalArtwork,
  filmShareImage,
  originalImageType,
  renderShareImage,
  type ShareImageSource,
} from '../services/webshell/shareImage';
import { readerCountry } from '../utils/readerCountry';
import { postGeoVerdict } from '../services/moderation/directives/postGeoRestrictions';
import { requestLanguageCandidates } from '../utils/viewerLanguage';
import { canonicalRequestUrl } from '../services/webshell/canonicalRequestUrl';
import {
  LOCAL_PROFILE_RE,
  POST_PAGE_RE,
  redirectAliasPageToCanonical,
  wantsActivityPub,
} from '../services/webshell/aliasHostRedirect';
import { loadOriginReplies } from '../services/webshell/postSearchText';
import { loadJobPageOg } from '../services/webshell/jobPage';
import { loadStarterPackPage, starterPackFrame } from '../services/webshell/starterPackPage';
import {
  APP_ENTITY_STATIC_SEGMENTS,
  type AppEntityKind,
  appEntityExists,
} from '../services/webshell/appEntityPages';
import { PostRenderBudgetSpentError, drawPostRender } from '../services/webshell/postRenderBudget';
import { dominantLanguage, type PrerenderListPost } from '../services/webshell/prerender';
import {
  type ProfileFrameSource,
  type ProfilePalettes,
  prerenderProfile,
  profileFrameCss,
  renderPrerenderProfile,
} from '../services/webshell/prerenderProfile';
import { loadProfileFrameBanners } from '../services/webshell/profileFrameDesign';
import {
  deprioritizeAppBoot,
  firstPaintFontUrl,
  prerenderHideHtml,
  injectPrerender,
  postPath,
  prerenderPost,
  prerenderListPost,
  prerenderStyle,
  renderPrerenderPage,
  renderPrerenderPost,
  replaceNoscript,
  timelineRows,
  shellRemovesFirstFrame,
  avatarUrl,
} from '../services/webshell/prerender';
import { pinnedPostFor } from '../controllers/feed.controller';
import {
  accountContent,
  exploreContent,
  filmContent,
  hashtagContent,
  homeContent,
} from '../services/webshell/prerenderPages';
import {
  accountPostList,
  explorePostList,
  hashtagPostList,
} from '../services/webshell/prerenderPostLists';
import { normalizeHashtag } from '../utils/textProcessing';
import {
  loadPublicProfileFacts,
  loadPublicProfileLayout,
} from '../services/accounts/publicProfileFacts';
import {
  isAdultRecord,
  isFederatedPost,
  isThinRecord,
  postMayBeIndexed,
  isThinRemoteProfile,
} from '../services/webshell/indexability';
import { storedAccount } from '../services/webshell/recentPostSample';
import { hashtagVerdict } from '../services/webshell/hashtagVerdict';
import {
  type AuthorSeoPolicy,
  authorSeoPolicy,
  fetchProfile,
  profileSaysAdult,
} from '../services/webshell/postPageAuthorPolicy';
import { webShellRateLimiter } from '../middleware/security';
import { isCrawlerSignal } from '../utils/crawlerRequest';
import { namedRoutePattern } from '../middleware/requestObservability';
import { isApexHost } from '../middleware/apexFrontendProxy';
import { createUrlBuilders, normalizeActorUsername } from '@oxy.so/federation';
import { mget as mgetUserSummaries } from '../services/accounts/userSummaryCache';
import { lookupOxyUsers } from '../utils/oxyUserLookup';
import { getWebShellProfileClient } from '../utils/oxyHelpers';
import {
  ProfileReadBudgetSpentError,
  drawProfileRead,
} from '../services/webshell/profileReadBudget';
import {
  BLOOM_DOCUMENT_CONTENT_TYPE,
  BLOOM_DOCUMENT_HEADER,
  authorizeInlineScripts,
  getProfilePalettes,
  getShell,
  inlineScriptHashes,
  wantsDocumentParts,
} from '../services/webshell/webShellDocument';
import {
  SITEMAP_KINDS,
  SitemapNotReadyError,
  type SitemapKind,
  mentionProfileSeoPolicy,
  type MentionProfileSeoPolicy,
  sitemapIndex,
  sitemapShard,
  staticSitemap,
  readWatchPageLists,
  topSitemapHashtags,
  videoSitemap,
} from '../services/webshell/seoSitemap';
import { INTERNAL_ROBOTS_HEADER } from '../services/webshell/internalAccounts';
import { INDEXNOW_KEY } from '../services/webshell/indexNow';
import { LLMS_FULL_TXT, LLMS_TXT } from '../services/webshell/llmsTxt';

/**
 * Where a profile URL asked for ActivityPub sends the consumer: the actor on the
 * canonical web origin (`https://mention.org/ap/users/<u>` on the public
 * instance), the canonical fediverse identity, never the API host. On
 * mention.org `/ap/*` is the mention.org identity (oxy-infra#614); the API
 * host's `/ap/*` is the mention.earth one, whose actor is moved.
 */
const AP_ACTOR_BASE = `${config.deployment?.publicBaseUrl ?? config.web.origin}/ap/users/`;
/** Oxy file/media CDN origin — canonical avatars/media are served from here (see CSP `cloud.oxy.so`). */
const OXY_MEDIA_CDN_ORIGIN = config.web.oxyMediaCdnOrigin;

/**
 * Static `<head>` resource hints injected into every deep-link shell so the
 * browser opens TCP+TLS to the API and the media CDN in parallel with parsing the
 * SPA bundle (the SPA fetches feed/profile data from the API and images from the
 * CDN on mount). Crawlers ignore these; they cost browsers nothing but save a
 * round trip.
 */
const HEAD_HINTS =
  `<link rel="preconnect" href="${config.publicApiUrl}" crossorigin>` +
  `<link rel="preconnect" href="${OXY_MEDIA_CDN_ORIGIN}" crossorigin>`;

/** Any root profile URL, including federated handles containing a second `@`. */
const PROFILE_ROOT_RE = /^\/@([^/]+)$/;

/**
 * Minimal valid HTML served only in the extreme edge case where the shell CDN is
 * unreachable AND we have never cached a copy. It carries the OG tags (so
 * crawlers still get a preview) and never 500s; browsers hitting this rare state
 * simply reload once the CDN recovers.
 */
const FALLBACK_SHELL =
  '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width, initial-scale=1"><title>Mention</title>' +
  '</head><body><div id="root"></div></body></html>';

/** The cached profile for a handle, SWR-backed. Null when unknown or unreachable. */
async function cachedProfile(
  handle: string,
  options: { verifiedCrawler?: boolean } = {},
): Promise<OxyProfileData | null> {
  // A read Oxy is asked for draws on the page's budget (`profileReadBudget.ts`),
  // which keeps a crawl from spending Mention's whole Oxy allowance, and waits in
  // the page's own Oxy queue, not the one every other Oxy call of this process
  // waits in. A spent budget is a failure like an outage: 503, nothing cached.
  const profile = await getShellCached(
    profileOgCacheKey(handle),
    async () => {
      // A crawler the edge verified may take the budget's reserve (`profileReadBudget.ts`).
      if (!(await drawProfileRead(Date.now(), options))) throw new ProfileReadBudgetSpentError();
      const profile = await fetchProfile(handle, getWebShellProfileClient());
      // The page remembers whose address it was, so a rename or an erasure can find and purge it (`profile-page-edge-purge`).
      if (profile?.id) void rememberHandleOf(profile.id, handleKey(handle)).catch(() => undefined);
      return profile ? withAccountType(profile) : null;
    },
    { rethrow: true },
  );
  // Revalidate cached payloads too: transport lookups may return an Oxy person,
  // but only their canonical username or proven public aliases grant a URL.
  if (!profile?.username) return null;
  if (handleKey(handle) === handleKey(profile.username)) return profile;
  const aliases = externalIdentityReferenceSchema.array().safeParse(profile.externalIdentities);
  return aliases.success &&
    aliases.data.some((alias) => handleKey(alias.canonicalAcct) === handleKey(handle))
    ? profile
    : null;
}

/**
 * What Mention knows about a public profile beyond its Oxy payload — post count,
 * a federated account's origin totals, and the layout its owner chose for the
 * page — for its structured data and its first frame.
 *
 * Cached beside the profile itself, and FAIL-OPEN: these are descriptive facts,
 * so a failed read renders the page without them rather than turning an
 * indexable profile into a 503.
 */
async function profileSeoFacts(oxyUserId: string | undefined): Promise<ProfileSeoFacts> {
  if (!oxyUserId) return {};
  const facts = await getShellCached<ProfileSeoFacts>(profileFactsCacheKey(oxyUserId), async () => {
    const [{ counts, remote }, profileLayout] = await Promise.all([
      loadPublicProfileFacts(oxyUserId),
      loadPublicProfileLayout(oxyUserId),
    ]);
    return {
      postsCount: counts.postsCount,
      repostsCount: counts.boostsCount,
      repliesCount: counts.repliesCount,
      ...(remote ? { remote } : {}),
      ...(profileLayout ? { profileLayout } : {}),
    };
  });
  return facts ?? {};
}

/**
 * Where the Oxy CDN sends an image URL: `cloud.oxy.so/<id>?variant=…` answers
 * a 302 to its content-addressed rendition. The frame's cover is a profile's
 * LCP, and that hop cost ~0.75 s on Lighthouse's mobile profile (a fresh
 * connection before the first byte of the image). Asked once and held with the
 * card cache; anything but a same-host https redirect keeps the URL as given.
 */
async function finalImageUrl(url: string): Promise<string> {
  const resolved = await getShellCached(`image-final:v1:${url}`, async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    try {
      const response = await fetch(url, {
        method: 'HEAD',
        redirect: 'manual',
        signal: controller.signal,
      });
      const location = response.headers?.get?.('location');
      if (response.status < 300 || response.status >= 400 || !location) return { url };
      const next = new URL(location, url);
      return next.protocol === 'https:' && next.host === new URL(url).host
        ? { url: next.toString() }
        : { url };
    } catch {
      return { url };
    } finally {
      clearTimeout(timer);
    }
  });
  return resolved?.url ?? url;
}

/**
 * What the account's own content says about indexing its page, by the rules the
 * profile sitemaps list by (`indexability.ts`): `adult`, by what it says about
 * itself or posted lately, whose card then carries none of its words or
 * pictures; `thin`, a remote account with no bio and hardly a post.
 */
async function profileContent(profile: OxyProfileData): Promise<{ adult: boolean; thin: boolean }> {
  const said = profileSaysAdult(profile);
  if (said || !profile.id) return { adult: said, thin: false };
  const stored = await storedAccount(profile.id);
  return {
    adult: stored.adult,
    thin:
      isFederatedProfile(profile) &&
      isThinRemoteProfile(profile.bio || profile.description || stored.bio, stored.posts),
  };
}

/** The latest posts an indexed account page lists; none for one kept out of search engines. */
async function accountPosts(
  oxyUserId: string | undefined,
  indexable: boolean,
  verifiedCrawler: boolean,
): Promise<PrerenderListPost[]> {
  if (!oxyUserId || !indexable) return [];
  return (await accountPostList(oxyUserId, { verifiedCrawler })).posts;
}

/**
 * A LOCAL public profile's styled first frame (`prerenderProfile.ts`), in its
 * owner's colour, with its banner — or nothing when the frame could not match
 * the app (a free colour seed, palettes unavailable) or the profile is a copy of
 * another server's.
 */
async function styledProfileFrame(
  profile: OxyProfileData,
  facts: ProfileSeoFacts,
  posts: readonly PrerenderListPost[],
  language: PageLanguage,
): Promise<FirstFrame | null> {
  if (!profile.id || isFederatedProfile(profile)) return null;
  const [{ banner, bannerDark }, palettes, pinned] = await Promise.all([
    loadProfileFrameBanners(profile.id),
    getProfilePalettes(),
    // The post the profile's posts tab draws first, as a signed-out reader's app reads it (`GET /feed/user/:id/pinned`).
    pinnedPostFor(profile.id).catch(() => null),
  ]);
  const lcpImage = appBannerUrl(banner);
  const lcpImageDark = appBannerUrl(bannerDark);
  const page = prerenderProfile(
    profile as ProfileFrameSource,
    {
      banner,
      bannerDark,
      posts: facts.postsCount,
      reposts: facts.repostsCount,
      replies: facts.repliesCount,
    },
    palettes as ProfilePalettes | undefined,
  );
  if (!page) return null;
  const [finalBanner, finalBannerDark] = await Promise.all([
    page.banner ? finalImageUrl(page.banner) : undefined,
    page.bannerDark ? finalImageUrl(page.bannerDark) : undefined,
  ]);
  if (finalBanner) page.banner = finalBanner;
  if (finalBannerDark) page.bannerDark = finalBannerDark;
  const palette = page.preset ? (palettes as ProfilePalettes)[page.preset] : undefined;
  const pin = pinned ? prerenderListPost(pinned) : null;
  const all = [
    ...(pin ? [{ ...pin, pinned: true }] : []),
    ...posts.filter((post) => post.path !== pin?.path),
  ];
  // The posts tab's rows as the app draws them, up to the first it draws in another shape; every other post still listed under
  // them, for a reader without JavaScript and a crawler.
  const rows = timelineRows(all, PROFILE_TIMELINE_ROWS);
  return {
    html: renderPrerenderProfile(
      page,
      canonicalProfilePath(profile),
      rows,
      all.slice(rows.length),
      language,
    ),
    css: profileFrameCss(palette),
    imageFirst: Boolean(page.banner || page.bannerDark),
    lang: dominantLanguage(posts),
    ...(lcpImage ? { lcpImage } : {}),
    ...(lcpImageDark ? { lcpImageDark } : {}),
  };
}

/** The plain first frame of an account: who it is, its bio and its latest posts. */
function plainAccountFrame(
  profile: OxyProfileData,
  posts: readonly PrerenderListPost[],
  language: PageLanguage,
): FirstFrame | null {
  if (!profile.username) return null;
  // A remote account's own page, linked visibly: its actor URL, which its
  // server answers a browser with the profile.
  const actorUri = isFederatedProfile(profile) ? profile.federation?.actorUri : undefined;
  return {
    html: renderPrerenderPage(
      accountContent({
        name: profile.name?.displayName?.trim() || `@${profile.username}`,
        handle: profile.username,
        bio: (profile.bio || profile.description || '').trim(),
        avatar: avatarUrl(profile.avatar, 'thumb'),
        ...(actorUri && /^https:\/\//i.test(actorUri) ? { originUrl: actorUri } : {}),
        posts,
        language,
      }),
    ),
    lang: dominantLanguage(posts),
  };
}

/** The posts a profile's first frame draws under its tabs (the posts tab's rows, the pinned one first). */
const PROFILE_TIMELINE_ROWS = 4;

/**
 * A public profile's first frame: the styled one where the server can reproduce
 * the app's (a `standard` page), else the plain one. Reached only for a profile the route already
 * decided to publish (`policy.visible`). FAIL-OPEN to no frame: the frame is a
 * first paint, never the page.
 */
async function profileFrame(
  profile: OxyProfileData,
  facts: ProfileSeoFacts,
  options: { indexable: boolean; verifiedCrawler: boolean; language: PageLanguage },
): Promise<FirstFrame | null> {
  try {
    const posts = await accountPosts(profile.id, options.indexable, options.verifiedCrawler);
    // A publication's page has no banner and a centred masthead, which the styled
    // frame (a person's page) does not reproduce: it gets the plain one, as the
    // channel page it replaces did.
    if (profilePageLayout(profile, facts) === 'publication') {
      return plainAccountFrame(profile, posts, options.language);
    }
    return (
      (await styledProfileFrame(profile, facts, posts, options.language)) ??
      plainAccountFrame(profile, posts, options.language)
    );
  } catch (error) {
    logger.warn('[webShell] Profile first frame failed', describeShellFailure(error));
    return null;
  }
}

/** The author of one post row, as {@link authorSeoPolicy} asks about them. */
type AuthoredRow = Pick<PostRecord, 'oxyUserId' | 'federation'>;

/** Reads the {@link authorSeoPolicy} of a post's author. */
type AuthorPolicyReader = (post: AuthoredRow) => Promise<AuthorSeoPolicy>;

/**
 * {@link authorSeoPolicy} for ONE request: an author it asks about twice — a
 * post's author who also replied to it — is read once. Nothing here outlives
 * the request.
 */
function requestAuthorPolicies(): AuthorPolicyReader {
  const reads = new Map<string, Promise<AuthorSeoPolicy>>();
  return (post) => {
    const oxyUserId = post.oxyUserId ? String(post.oxyUserId) : '';
    const federated = isFederatedPost(post);
    const key = `${federated}:${oxyUserId}`;
    let read = reads.get(key);
    if (!read) {
      read = authorSeoPolicy(oxyUserId, { federated });
      reads.set(key, read);
    }
    return read;
  };
}

/**
 * The header that says what the page's `<meta name="robots">` says, for an author whose Ethos
 * is below zero (`ethosStanding.ts`): a crawler that reads headers, not markup, leaves the page
 * out too. Set for those pages only, so every other page's response is what it was.
 */
function noindexForEthos(res: Response): void {
  res.setHeader('X-Robots-Tag', 'noindex');
}

/**
 * The same for an internal test account (`internalAccounts.ts`): `noindex, follow` in the header beside
 * the meta's, on a page that still answers `200`, so a search engine can read it.
 */
function noindexForInternal(res: Response): void {
  res.setHeader('X-Robots-Tag', INTERNAL_ROBOTS_HEADER);
}

/**
 * The page stays public, but an author who opted out of search engines is not
 * indexed. Never LOOSENS a policy: a gated post's `noindex,nofollow` stands.
 */
function withoutIndexing(og: OgData): OgData {
  return og.robots === 'index,follow' ? { ...og, robots: 'noindex,follow' } : og;
}

/**
 * A federated post's page on its origin server — the note's HTML `url`, else its
 * id — which the page links visibly. Nothing for a local post.
 */
function originPageUrl(post: PostRecord): string | undefined {
  if (!isFederatedPost(post)) return undefined;
  return [post.federation?.url, post.federation?.activityId].find(
    (url): url is string => typeof url === 'string' && /^https:\/\/[^/\s]+\/\S*$/i.test(url),
  );
}

/**
 * Start the shell fetch while the route resolves its entity. `getShell` is
 * single-flight and cached, so this only matters when the process cache is
 * cold, where the shell download would otherwise wait for the entity reads.
 */
function warmShell(req: Request): void {
  // A Bloom document origin request is answered without the shell.
  if (wantsDocumentParts(req)) return;
  void getShell();
}

/**
 * The safety verdict for a post's OG card, read from the RAW rows (the hydrated DTO
 * exposes only a subset of the sensitivity signals). A post that is adult by its
 * words or hashtags (`isAdultPost`) is gated like a flagged one.
 *
 * A BOOST is checked against its original as well as itself: a boost's own body is
 * empty, so `mapPostOg` draws its description from the boosted original — which means
 * a boost of a sensitive post would otherwise unfurl that post's text while carrying
 * no signal of its own.
 */
function resolvePostOgSafety(
  post: PostRecord,
  original: PostRecord | null,
  adultAuthor: boolean,
): PostOgSafety {
  const rows = post.boostOf && original ? [post, original] : [post];

  const gated = rows.find(isAdultRecord);
  if (!gated) return { requiresWarning: adultAuthor };

  const spoiler = gated.federation?.spoilerText;
  return {
    requiresWarning: true,
    contentWarning: typeof spoiler === 'string' && spoiler.trim() ? spoiler : undefined,
  };
}

/**
 * Hydrate + map a post's OG data in-process (same path as `GET /feed/item/:id`),
 * from the row and safety verdict this request already read. Returns null when
 * the post has no author to show.
 */
async function fetchPostOg(post: PostRecord, safety: PostOgSafety): Promise<OgData | null> {
  try {
    // maxDepth:1 so boosts hydrate their original and link previews are included;
    // the OG mapping itself only reads the post's own top-level fields.
    const [hydrated] = await postHydrationService.hydratePosts([post], {
      maxDepth: 1,
      includeLinkMetadata: true,
      tipEligibility: false,
    });
    if (!hydrated?.user) return null;
    // The route already confirmed this author is public under a username, so a
    // nameless author here is a lookup that failed for this request — not a
    // card to cache for an hour as "Unknown user" with no profile to link.
    if (!getNormalizedUserHandle(hydrated.user)) throw new Error('post author did not resolve');
    const og = mapPostOg(hydrated, String(post.id), safety, { isBoost: Boolean(post.boostOf) });
    // A first frame only for a post anyone may read as it stands: never behind
    // a warning, and never a boost (whose page shows someone else's post under
    // the booster's name, which the frame would misattribute).
    return safety.requiresWarning || post.boostOf
      ? og
      : { ...og, prerender: prerenderPost(hydrated, originPageUrl(post)) };
  } catch (error) {
    logger.debug('[webShell] Post OG fetch failed', error);
    throw error;
  }
}

/**
 * The replies a post page lists and describes to search engines
 * (`postPageReplies.ts`), and how many replies it may say it has.
 *
 * Read on every request, never from the hour-long card cache: whether a reply
 * may be shown is decided the way the post's own indexing is — fresh, by the
 * same rules (`indexablePost` over the rows, `postMayBeIndexed` over what they
 * say and who wrote them). Each reply must be public and published, carry no
 * content warning, and be by an author who is public AND has not opted out of
 * search engines; their words go to a search engine only by their own leave.
 * The count is the same set, so a reply a search engine may not see is never
 * counted as one the page has.
 *
 * FAIL-OPEN: the replies describe the page, they are not the page, so a failed
 * read renders it without them rather than turning the post into a 503.
 */
async function postReplies(postId: string, policyFor: AuthorPolicyReader): Promise<PageReplyRead> {
  return hydrateReplies(postId, await selectComments(postId, policyFor));
}

/** The replies chosen for a page, and how many replies it may say it has. */
type CommentSelection = ReplySelection<PostRecord>;

/** The chosen replies, hydrated, and the number of replies the page may state. */
interface PageReplyRead {
  replies: HydratedPost[];
  /** Undefined when the read failed: the page then states no reply count. */
  eligible: number | undefined;
  /** Some reply could not be decided or hydrated: the list may fall short of the replies there are. */
  incomplete?: boolean;
  /** The paths of listed replies whose own page is `noindex` (thin): their links are `nofollow`. */
  unindexed?: ReadonlySet<string>;
}

/**
 * The first half of {@link postReplies}: the first replies, in thread order,
 * that may be indexed (`selectIndexableReplies`), and how many there are in all.
 * It reads rows and asks each reply author's policy; it builds nothing.
 * Fail-open: a failure is logged, and costs the reply it concerns, or the whole
 * selection when the rows cannot be read.
 */
async function selectComments(
  postId: string,
  policyFor: AuthorPolicyReader,
): Promise<CommentSelection | undefined> {
  try {
    const selection = await selectIndexableReplies(
      await loadIndexableThreadReplies(postId, PAGE_REPLY_CANDIDATES),
      policyFor,
    );
    if (selection.failure) reportCommentsFailure(postId, selection.failure.error);
    return selection;
  } catch (error) {
    reportCommentsFailure(postId, error);
    return undefined;
  }
}

/** The second half of {@link postReplies}: the chosen replies, hydrated. Fail-open. */
async function hydrateReplies(
  postId: string,
  selection: CommentSelection | undefined,
): Promise<PageReplyRead> {
  if (!selection) return { replies: [], eligible: undefined };
  const { chosen, eligible, failure } = selection;
  if (!chosen.length) return { replies: [], eligible, incomplete: Boolean(failure) };
  try {
    const hydrated = await postHydrationService.hydratePosts(chosen, {
      maxDepth: 0,
      tipEligibility: false,
    });
    // What the origin counted is read only for the replies that look thin without it.
    const thinLooking = chosen.filter((reply) => isThinRecord(reply));
    const originReplies = thinLooking.length
      ? await loadOriginReplies(thinLooking.map((reply) => String(reply.id)))
      : new Map<string, number>();
    const replies = hydrated.filter((reply): reply is HydratedPost => Boolean(reply));
    return {
      replies,
      eligible,
      incomplete: Boolean(failure) || replies.length < chosen.length,
      unindexed: new Set(
        thinLooking
          .filter((reply) => !originReplies.get(String(reply.id)))
          .map((reply) => postPath(String(reply.id))),
      ),
    };
  } catch (error) {
    reportCommentsFailure(postId, error);
    return { replies: [], eligible: undefined };
  }
}

function reportCommentsFailure(postId: string, error: unknown): void {
  logger.warn('[webShell] Post replies for structured data failed', {
    postId,
    ...describeShellFailure(error),
    // A `TypeError` is a defect in code, not a dependency's answer: say where.
    ...(error instanceof TypeError ? { stack: error.stack } : {}),
  });
}

/**
 * The replies of a page a search engine indexes, and the number it may state;
 * undefined for a page whose card is not indexed, whose replies are not read.
 *
 * The post ROW says whether anyone replied, as it is now: the cached card's
 * count can be an hour old, and a card that said 0 must not hide a reply that
 * arrived since. A post with no replies reads none and has 0 to state.
 *
 * `started` is the reply read the route began once every decision allowed the
 * page ({@link startPageComments}); the replies are read now when it was not
 * started.
 */
async function pageRepliesOf(
  og: OgData,
  post: PostRecord,
  policyFor: AuthorPolicyReader,
  started?: Promise<PageReplyRead>,
): Promise<PageReplyRead | undefined> {
  if (og.robots !== 'index,follow' || !og.jsonLd) return undefined;
  const count = post.stats?.commentsCount;
  if (typeof count === 'number' && count <= 0) return { replies: [], eligible: 0 };
  return started ?? postReplies(String(post.id), policyFor);
}

/**
 * Start reading a post page's replies beside its card instead of after it: on a
 * cold page the replies were Oxy round trips of their own that waited for the
 * visibility decision AND the card (`webShellPostPageOxyStages.integration.test.ts`).
 *
 * In two halves, so nothing is built before the page is allowed:
 * - {@link selectComments} starts BESIDE the visibility decision. It reads reply
 *   rows and asks each reply author's policy (the decisions {@link pageRepliesOf}
 *   always made); it builds nothing.
 * - {@link hydrateReplies} starts once every decision allowed the page and it
 *   is indexable, beside the card.
 *
 * Only for a page that can carry replies: not a boost (its page is `noindex`),
 * not behind a content warning (`noindex` too), whose row counts replies. The
 * answer is used only when the card asks for replies, and dropped otherwise.
 * Never rejects (both halves are fail-open).
 */
function startCommentSelection(
  post: PostRecord,
  policyFor: AuthorPolicyReader,
): Promise<CommentSelection | undefined> | undefined {
  if (post.boostOf) return undefined;
  const replies = post.stats?.commentsCount;
  if (typeof replies !== 'number' || replies <= 0) return undefined;
  if (isAdultRecord(post)) return undefined;
  return selectComments(String(post.id), policyFor);
}

/** The second half of {@link startCommentSelection}, for an allowed, indexable page. */
function startPageComments(
  postId: string,
  selected: Promise<CommentSelection | undefined> | undefined,
  verdict: { indexable: boolean },
): Promise<PageReplyRead> | undefined {
  if (!selected || !verdict.indexable) return undefined;
  return selected.then((selection) => hydrateReplies(postId, selection));
}

/**
 * A bounded description of a dependency failure, for the 503 paths below.
 *
 * Those catches used to be SILENT — a crawler sweeping deep links drew 48 503s
 * in twelve minutes with nothing in the log naming the path or the reason, and
 * `fetchPostOg`'s own report is at `debug`, which production does not emit. The
 * status is the part that decides what to do (a 429 is a rate budget, a 5xx is
 * an outage), and a plain `String(error)` prints `[object Object]` for the Oxy
 * SDK's plain-object rejections, so the fields are read defensively — off an
 * `Error` too, which is where an HTTP client usually hangs its status.
 */
function describeShellFailure(error: unknown): Record<string, unknown> {
  if (typeof error !== 'object' || error === null) return { reason: String(error) };

  // Read the same three fields whether or not this is an `Error`: an HTTP client
  // rejection is often an Error that ALSO carries `status`, and dropping it on
  // that branch would lose the one field that says "rate budget".
  const fields = error as {
    message?: unknown;
    status?: unknown;
    statusCode?: unknown;
    code?: unknown;
  };
  const status =
    typeof fields.status === 'number'
      ? fields.status
      : typeof fields.statusCode === 'number'
        ? fields.statusCode
        : undefined;
  const message =
    typeof fields.message === 'string' && fields.message.length > 0 ? fields.message : undefined;

  return {
    reason: message ?? 'unknown failure',
    ...(status !== undefined ? { status } : {}),
    ...(typeof fields.code === 'string' && fields.code.length > 0 ? { code: fields.code } : {}),
  };
}

/**
 * A profile or post preview: its metadata may be a minute old, and a crawler or a
 * shared-link unfurl hitting it again is served from cache. `stale-if-error`: the
 * Bloom Worker (and Cloudflare) serve the last copy for a day only while this
 * service fails or refuses (a release, a limiter), instead of a 503 (Bloom ADR 0013).
 */
const ENTITY_PREVIEW_CACHE =
  'public, max-age=60, s-maxage=300, stale-while-revalidate=3600, stale-if-error=86400';

/** A post page missing replies it could not read: a minute, so the next render replaces it. */
const INCOMPLETE_PAGE_CACHE = 'public, max-age=60, s-maxage=60';

/**
 * The homepage is the app's front door (and explore a page of the app like it),
 * so it caches like the shell the Worker serves for every other SPA path
 * (`no-cache`): revalidated on every load. It names the hashed JS of ONE release, and the entity-preview policy let a browser
 * keep booting the previous release for up to an hour after a deploy — which the
 * post-deploy apex smoke (`.github/scripts/smoke-frontend.sh`) exists to refuse.
 */
const HOMEPAGE_CACHE = 'no-cache';

/** A first-frame layer (`prerender.ts`) and its own style, beyond the shared one. */
interface FirstFrame {
  html: string;
  css?: string;
  /** What the document's `<noscript>` says, whether or not the layer goes out. */
  noscript?: string;
  /** Let the frame's image go before the app's boot downloads (`deprioritizeAppBoot`). */
  imageFirst?: boolean;
  /**
   * The language most of the frame's posts are written in (`dominantLanguage`): the page's `lang`
   * and `og:locale` when the card says none of its own (a profile, a hashtag).
   */
  lang?: string;
  /**
   * The page's largest picture at the exact URL the app requests it (a profile's banner): the
   * card's `lcpImage` when it names none, preloaded at high priority, which Bloom's runtime loads
   * eagerly and first (`media-first-paint.ts`).
   */
  lcpImage?: string;
  /** The dark scheme's `lcpImage`, when the page has one (`OgData.lcpImageDark`). */
  lcpImageDark?: string;
}

/** The card with the frame's language and largest picture when it says none of its own. */
function withFrameFacts(og: OgData | null, layer: FirstFrame | null): OgData | null {
  if (!og || !layer) return og;
  const lang = !og.lang && layer.lang ? { lang: layer.lang } : {};
  const lcp = !og.lcpImage && layer.lcpImage ? { lcpImage: layer.lcpImage } : {};
  const lcpDark = !og.lcpImage && layer.lcpImageDark ? { lcpImageDark: layer.lcpImageDark } : {};
  return Object.keys(lang).length || Object.keys(lcp).length || Object.keys(lcpDark).length
    ? { ...og, ...lang, ...lcp, ...lcpDark }
    : og;
}

/**
 * A profile's banner at the URL the app's profile header asks for (`ProfileScreen`'s
 * `profileImageURL(…, variant: "w1280")`): an absolute reference as it is, else Oxy's CDN at
 * `w1280`.
 */
function appBannerUrl(ref: string | undefined): string | undefined {
  if (!ref) return undefined;
  if (/^https?:\/\//i.test(ref)) return ref;
  return `https://cloud.oxy.so/${ref}?variant=w1280`;
}

/** Serve the shell with head hints + optional OG injected, overriding the API no-store default. */
async function serveShell(
  res: Response,
  card: OgData | null,
  status = 200,
  bootstrap?: ShellBootstrap,
  cacheControl: string = ENTITY_PREVIEW_CACHE,
  layer: FirstFrame | null = null,
): Promise<void> {
  const og = status === 200 ? withFrameFacts(card, layer) : card;
  if (wantsDocumentParts(res.req)) {
    // `?hl=es|ca|en` on any page: the interface language the reader asked for, apart from the page's content language (`og.lang`).
    serveDocumentParts(
      res,
      og,
      status,
      bootstrap,
      cacheControl,
      layer,
      requestedInterfaceLanguage(res.req.query.hl),
    );
    return;
  }
  const shell = (await getShell()) ?? FALLBACK_SHELL;
  // The first frame goes only on a page served as a success, in a release
  // that removes it.
  const frame = status === 200 && shellRemovesFirstFrame(shell) ? layer : null;
  res.status(status);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', status === 200 ? cacheControl : 'no-store');
  const head =
    HEAD_HINTS +
    lcpPreloadHtml(og) +
    (frame ? prerenderHideHtml() + prerenderStyle(firstPaintFontUrl(shell), frame.css) : '') +
    (bootstrap ? buildShellBootstrapHtml(bootstrap) : '');
  // The shell's own inline scripts (the theme prepaint); authorize exactly their bytes.
  authorizeInlineScripts(res, inlineScriptHashes(shell));
  const document = renderShellWithOg(injectHeadHtml(shell, head), og);
  // The frame itself is what a reader without JavaScript reads (`prerenderHideHtml` shows it to
  // them): the `<noscript>` says the page only when no frame goes out, never a second copy of it.
  const noscript = status === 200 && !frame ? layer?.noscript : undefined;
  const html = injectPrerender(
    noscript ? replaceNoscript(document, noscript) : document,
    frame?.html ?? '',
  );
  res.send(frame?.imageFirst ? deprioritizeAppBoot(html) : html);
}

/**
 * The Bloom document origin's answer (`X-Bloom-Document: parts`): what
 * {@link serveShell} would put into the shell, as JSON, for Bloom's edge Worker
 * to merge into the shell of its own release. The status, `Cache-Control` and
 * every header the route set are the page's own. Nothing here reads the shell:
 * the first frame goes on every success that has one (its style hides it from
 * a browser that runs scripts, as in the HTML document, always: a reader sees the app itself, never this frame;
 * no inline script), the font is the
 * system's, and the CSP of the merged page is the Worker's, not this one's.
 */
function serveDocumentParts(
  res: Response,
  og: OgData | null,
  status: number,
  bootstrap: ShellBootstrap | undefined,
  cacheControl: string,
  layer: FirstFrame | null,
  interfaceLanguage?: string,
): void {
  const frame = status === 200 ? layer : null;
  res.status(status);
  res.setHeader('Content-Type', BLOOM_DOCUMENT_CONTENT_TYPE);
  res.setHeader('Cache-Control', status === 200 ? cacheControl : 'no-store');
  res.vary(BLOOM_DOCUMENT_HEADER);
  const head =
    HEAD_HINTS +
    lcpPreloadHtml(og) +
    (frame ? prerenderHideHtml() + prerenderStyle(undefined, frame.css) : '') +
    (bootstrap ? buildShellBootstrapHtml(bootstrap) : '') +
    (og ? buildDocumentHeadHtml(og) : '');
  // The frame goes out with every success here, and it is the page for a reader without
  // JavaScript: no `<noscript>` copy of it (one `<h1>`, one of everything).
  const noscript = frame ? undefined : status === 200 ? layer?.noscript : undefined;
  res.send(
    JSON.stringify({
      document: 'page',
      head,
      body: frame?.html ?? '',
      ...(noscript ? { noscript } : {}),
      ...(og?.lang ? { lang: og.lang } : {}),
      ...(interfaceLanguage ? { interfaceLang: interfaceLanguage } : {}),
    }),
  );
}

function noindexPage(url: string, title: string, description: string): OgData {
  return {
    title,
    description,
    url,
    type: 'website',
    robots: 'noindex,nofollow',
  };
}

/** Whether the edge verified this request as a search engine's or unfurler's. */
function isVerifiedCrawler(req: Request): boolean {
  return isCrawlerSignal(req.get(config.federation.crawlerSignalHeader) ?? undefined);
}

const router = Router();

// A page asked for at an alias host (mention.earth) is sent to the canonical origin first, in one hop.
router.use(redirectAliasPageToCanonical);

/**
 * A page request for any spelling but the canonical one is sent once,
 * permanently, to the canonical URL (`canonicalRequestUrl`: `%40`, a trailing
 * slash, handle and hashtag case, click-tracking parameters, `/notifications`).
 * Apex page requests only: ActivityPub and API requests are never redirected.
 */
router.use((req, res, next) => {
  if (
    (req.method !== 'GET' && req.method !== 'HEAD') ||
    !isApexHost(req) ||
    wantsActivityPub(req.headers.accept)
  ) {
    next();
    return;
  }
  const canonical = canonicalRequestUrl(req.originalUrl);
  if (!canonical) {
    next();
    return;
  }
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.setHeader('Vary', 'Accept');
  res.redirect(301, canonical);
});

/**
 * A page that exists whatever the database holds — home and explore.
 * Their canonical and indexing metadata live here, never in the shell every
 * unknown path is answered with.
 */
function serveStaticPage(
  path: '/' | '/explore',
  og: (req: Request) => OgData,
  frame: (og: OgData, req: Request) => Promise<FirstFrame>,
): void {
  router.get(path, async (req, res, next) => {
    if (!isApexHost(req)) {
      next();
      return;
    }
    // Unlike an entity preview, these must not cache an empty app as a success.
    // getShell still returns a stale usable shell when a refresh fails. A Bloom
    // document origin request needs no shell: the Worker holds its own.
    if (!wantsDocumentParts(req) && !(await getShell())) {
      res.status(502).set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
      res.type('text/plain').send('Application temporarily unavailable');
      return;
    }
    const card = og(req);
    await serveShell(res, card, 200, undefined, HOMEPAGE_CACHE, await frame(card, req));
  });
}

/** The popular hashtags the homepage links; explore links all of them. */
const HOME_HASHTAG_COUNT = 12;

/** The homepage's content: what Mention is, where to go, and the app. For crawlers and readers without JavaScript only. */
async function homeFrame(og: OgData, req: Request): Promise<FirstFrame> {
  const variant = isMentionOrigin(config.web.origin) ? homePageVariant(req.query.hl) : undefined;
  const content = homeContent({
    heading: variant?.heading ?? og.title,
    description: og.description,
    copy: variant ? homePageCopy(variant.lang) : undefined,
    // From the last sitemap build; none before one. Never a request-time read.
    hashtags: (await topSitemapHashtags()).slice(0, HOME_HASHTAG_COUNT),
    // Mention's own account, linked from the footer (another deployment has no such page to point at).
    ...(variant ? { mentionProfileUrl: `${config.web.origin}/@mention` } : {}),
  });
  return { html: renderPrerenderPage(content, { landing: true }), noscript: content };
}

/** Explore's content: the newest indexed posts and the hashtags in use. */
async function exploreFrame(og: OgData, req: Request): Promise<FirstFrame> {
  const [list, hashtags] = await Promise.all([
    explorePostList({ verifiedCrawler: isVerifiedCrawler(req) }),
    topSitemapHashtags(),
  ]);
  const language = pageLanguageOf(requestedInterfaceLanguage(req.query.hl));
  const content = exploreContent({
    title: og.title,
    description: og.description,
    posts: list.posts,
    hashtags,
    language,
  });
  // Explore's landing is not the app's Explore (its tabs and trends): never shown over the app.
  return {
    html: renderPrerenderPage(content, { landing: true, language }),
    noscript: content,
  };
}

serveStaticPage('/', (req) => mapHomepageOg(req.query.hl), homeFrame);
serveStaticPage(
  '/explore',
  (req) => mapExploreOg(requestedInterfaceLanguage(req.query.hl)),
  exploreFrame,
);

for (const [path, text] of [
  ['/llms.txt', LLMS_TXT],
  ['/llms-full.txt', LLMS_FULL_TXT],
] as const) {
  router.get(path, (req, res, next) => {
    if (!isApexHost(req)) {
      next();
      return;
    }
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600, s-maxage=14400');
    res.send(text);
  });
}

/**
 * The crawl rules. Every `Disallow` in the `*` group is an UNBOUNDED or
 * signed-in URL space that holds nothing to index: search results (one URL per
 * query), a post's lists of reposts, quotes, boosts and corrections, a profile's
 * follower and following lists (each a crawl into thousands of federated
 * profiles), and the signed-in tools. Each of these is already `noindex`
 * (`appRoutePolicy`, the profile route); this stops crawlers spending their
 * budget fetching them. No search engine, and no agent that fetches a page
 * because a person asked (docs/seo.md), has a group of its own.
 *
 * The file is self-contained: it states the content signal and blocks
 * {@link BLOCKED_CRAWLERS} itself, so Cloudflare's managed robots.txt is off (on, it
 * prepends a second `User-agent: *` group).
 */
const UNBOUNDED_PATHS = [
  '/search',
  '/p/*/reposts',
  '/p/*/quotes',
  '/p/*/boost',
  '/p/*/corrections',
  // Every screen of a profile repeats it: its tabs, its follower lists, its
  // suggestions. Each is `noindex`, and none is worth a crawl.
  ...PROFILE_SUBPATHS.map((subpath) => `/@*/${subpath}`),
  '/activity',
  '/compose',
  '/settings',
  '/saved',
  '/deck',
  '/insights',
] as const;

/**
 * The search page the site's `WebSite` JSON-LD names as its `SearchAction`
 * (`/search?q={search_term_string}`, shared-types `siteStructuredData`): allowed,
 * so the action names a URL crawlers may fetch, and `noindex` like every search
 * page (`appRoutePolicy`). The longer rule wins over `Disallow: /search` for
 * Google and Bing, so the rest of `/search` (one URL per typed path) stays out.
 */
const SEARCH_ACTION_PATH = '/search?q=';

/** Search and reference use are welcome; training on what people posted is not. */
const CONTENT_SIGNAL = 'search=yes,ai-train=no,use=reference';

/**
 * Crawlers blocked outright: the ones that collect training data, and ones that
 * send no reader (Awario's monitoring). Search engines and agents fetching on a
 * person's request are not these.
 */
const BLOCKED_CRAWLERS = [
  'Amazonbot',
  'Applebot-Extended',
  'Bytespider',
  'CCBot',
  'ClaudeBot',
  'GPTBot',
  'meta-externalagent',
  'Google-CloudVertexBot',
  'Diffbot',
  'omgili',
  'anthropic-ai',
  'Claude-Web',
  'cohere-ai',
  'MistralAI-Training',
  'GoogleOther',
  'KimiBot',
  'Cotoyogi',
  'ICC-Crawler',
  'atlassian-bot',
  'QualifiedBot',
  'FishBot',
  'BorderxBot',
  'NavuBot',
  'SemrushBot-SWA',
  'WARDBot',
  'magpie-crawler',
  'CitibotSiteCrawler',
  'AwarioSmartBot',
  'AwarioRssBot',
] as const;

const disallow = (paths: readonly string[]) => paths.map((path) => `Disallow: ${path}`).join('\n');

const robotsGroup = (agents: readonly string[], rules: string) =>
  `${agents.map((agent) => `User-agent: ${agent}`).join('\n')}\n${rules}`;

const robotsTxt = (extraGroups: readonly string[] = []) =>
  [
    robotsGroup(
      ['*'],
      `Content-Signal: ${CONTENT_SIGNAL}\nAllow: /\nAllow: ${SEARCH_ACTION_PATH}\n${disallow(UNBOUNDED_PATHS)}`,
    ),
    ...extraGroups,
    // Gemini's grounding and training token: let in by the owner (2026-12-14).
    robotsGroup(['Google-Extended'], 'Allow: /'),
    robotsGroup(BLOCKED_CRAWLERS, 'Disallow: /'),
    `Sitemap: ${config.web.origin}/sitemap.xml\n`,
  ].join('\n\n');

const ROBOTS_TXT = robotsTxt();

/**
 * The API hosts answer the app, not readers: nothing on them is a page. Search
 * engines keep them, since rendering a page calls them; SEO tools, which index
 * nothing for anyone, do not.
 */
const API_ROBOTS_TXT = robotsTxt([robotsGroup(['AhrefsBot', 'AhrefsSiteAudit'], 'Disallow: /')]);

const API_HOSTS: ReadonlySet<string> = new Set(
  [config.web.apiOrigin, ...config.web.apiAliasOrigins].flatMap((origin) => {
    try {
      return [new URL(origin).hostname.toLowerCase()];
    } catch {
      return [];
    }
  }),
);

/**
 * Sitemaps are rebuilt every six hours (`scripts/buildSitemaps.ts`), so a crawler or a
 * cache in front of us may keep one for an hour, and the CDN for six. The
 * build time is the Last-Modified, which with Express's own ETag lets a
 * revalidating crawler get a bodiless 304.
 */
function sendXml(res: Response, xml: string, builtAt: string | undefined): void {
  res.status(200);
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader(
    'Cache-Control',
    'public, max-age=3600, s-maxage=21600, stale-while-revalidate=86400',
  );
  const lastModified = builtAt ? new Date(builtAt) : undefined;
  if (lastModified && !Number.isNaN(lastModified.getTime())) {
    res.setHeader('Last-Modified', lastModified.toUTCString());
  }
  // `res.send` sets the ETag and answers 304 itself when the request is fresh
  // against it or against the Last-Modified above.
  res.send(xml);
}

/** Nothing built yet (a fresh deployment or a flushed cache): ask the crawler to come back. */
function sitemapNotReady(res: Response): void {
  res.status(503).setHeader('Retry-After', '900').end();
}

router.get('/robots.txt', (req, res) => {
  res.type('text/plain').setHeader('Cache-Control', 'public, max-age=3600, s-maxage=14400');
  res.send(API_HOSTS.has(req.hostname.toLowerCase()) ? API_ROBOTS_TXT : ROBOTS_TXT);
});

// Mention has no legal pages of its own and no redirects for them: its links point
// straight at oxy.so (`LEGAL_PAGE_URLS`). `/trust.php` is an old address still linked
// from outside; the Transparency Center is its page today, so it redirects, only on
// the apex web host.
const OXY_PAGE_REDIRECTS: ReadonlyMap<string, string> = new Map([
  ['/trust.php', 'https://oxy.so/transparency/'],
]);

router.get([...OXY_PAGE_REDIRECTS.keys()], (req, res, next) => {
  // Express matches the path whatever its case, so the lookup does too.
  const target = OXY_PAGE_REDIRECTS.get(req.path.toLowerCase());
  if (!target || !isApexHost(req) || wantsActivityPub(req.headers.accept)) {
    next();
    return;
  }
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.redirect(301, target);
});

/**
 * The IndexNow key file: the key itself, which IndexNow fetches to check a
 * submission names this host (`services/webshell/indexNow.ts`). The key is
 * public by design.
 */
router.get(`/${INDEXNOW_KEY}.txt`, (_req, res) => {
  res.type('text/plain').setHeader('Cache-Control', 'public, max-age=3600');
  res.send(INDEXNOW_KEY);
});

router.get('/sitemap.xml', async (_req, res) => {
  try {
    const { xml, builtAt } = await sitemapIndex();
    sendXml(res, xml, builtAt);
  } catch (error) {
    if (!(error instanceof SitemapNotReadyError)) {
      logger.warn('[webShell] Failed to read the sitemap index', error);
    }
    sitemapNotReady(res);
  }
});

/**
 * A child sitemap that is gone: 410 with an empty `urlset`, cached a day.
 *
 * Crawlers keep child sitemap URLs after the root index changes (Googlebot and
 * bingbot still asked for 64-bucket names like `posts-32-1.xml` daily in
 * 2026-11, a 404 each). 410 says the URL is retired for good, so they drop it;
 * a 404 reads as possibly temporary and is retried. Not a 301 to the index: a
 * child sitemap URL that answers a sitemap INDEX nests one index in another,
 * which the protocol does not allow and Search Console reports as an error, and
 * the index is already where every crawler starts. HTML here (the SPA shell)
 * would be reported as a malformed sitemap.
 */
function sitemapGone(res: Response): void {
  res.status(410);
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=3600, s-maxage=86400');
  res.send(
    '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>',
  );
}

router.get('/sitemaps/static.xml', async (_req, res) => {
  try {
    sendXml(res, await staticSitemap(), undefined);
  } catch (error) {
    logger.warn('[webShell] Static sitemap failed', { ...describeShellFailure(error) });
    res.setHeader('Retry-After', '60');
    res.status(503).set('Cache-Control', 'no-store').send('Sitemap temporarily unavailable');
  }
});

// Mention's own videos, by their watch pages: a cache read and nothing else.
router.get('/sitemaps/videos.xml', async (_req, res) => {
  try {
    const lookup = await videoSitemap();
    if (lookup.status === 'absent') {
      sitemapGone(res);
      return;
    }
    sendXml(res, lookup.xml, lookup.builtAt);
  } catch (error) {
    if (!(error instanceof SitemapNotReadyError)) {
      logger.warn('[webShell] Failed to read the video sitemap', error);
    }
    sitemapNotReady(res);
  }
});

// The former numeric shards.
router.get(
  namedRoutePattern(/^\/sitemaps\/(profiles|posts)-(\d+)\.xml$/, '/sitemaps/:kind-:page.xml'),
  (_req, res) => sitemapGone(res),
);

router.get(
  namedRoutePattern(
    new RegExp(
      `^/sitemaps/(${SITEMAP_KINDS.join('|')})-([0-9a-f]{2})(?:-(\\d{4}-\\d{2}(?:-\\d{2})?))?-(\\d+)\\.xml$`,
    ),
    '/sitemaps/:kind-:bucket-:period?-:page.xml',
  ),
  async (req, res) => {
    // The pattern admits only {@link SITEMAP_KINDS}.
    const kind = req.params[0] as SitemapKind;
    const bucket = Number.parseInt(req.params[1], 16);
    // A post sitemap's period (`posts-01-2026-12-06-0.xml`, `postPeriod`).
    const period = req.params[2];
    const page = Number(req.params[3]);
    if (!Number.isSafeInteger(bucket) || !Number.isSafeInteger(page) || page < 0) {
      res.status(404).end();
      return;
    }
    try {
      // A cache read and nothing else: no request builds a sitemap (#1160).
      // A shard the current catalog does not list is retired: an earlier
      // build's bucket (the 64-bucket names), page or period.
      const shard = await sitemapShard(kind, period ? { bucket, page, period } : { bucket, page });
      if (shard.status === 'absent') {
        sitemapGone(res);
        return;
      }
      sendXml(res, shard.xml, shard.builtAt);
    } catch (error) {
      if (!(error instanceof SitemapNotReadyError)) {
        logger.warn(`[webShell] Failed to read the ${kind} sitemap`, error);
      }
      sitemapNotReady(res);
    }
  },
);

// Profile: `/@handle` plus sub-tabs (`/@handle/media`, `/@handle/followers`, …).
// The captured group is the handle segment (`user` or `user@domain`).
router.get(
  namedRoutePattern(/^\/@([^/]+)(?:\/.*)?$/, '/@:handle'),
  webShellRateLimiter,
  async (req: Request, res: Response) => {
    warmShell(req);
    // Express 5 has already decoded the captured segment; decoding it again
    // threw on any handle with a literal `%`, so a bad link was a 500, not a 404.
    const handle = req.params[0];
    const isLocalProfileUrl = LOCAL_PROFILE_RE.test(req.path);
    const isProfileRoot = PROFILE_ROOT_RE.test(req.path);
    const interfaceLanguage = requestedInterfaceLanguage(req.query.hl);

    // AP content negotiation — only for a LOCAL single-segment profile URL, and
    // FIRST: an ActivityPub consumer must reach the actor in one hop. Mastodon's
    // redirector is strict and does not re-sign, so a chain through any redirect
    // would silently kill inbound federation.
    if (isLocalProfileUrl && wantsActivityPub(req.headers.accept)) {
      res.setHeader('Vary', 'Accept');
      return res.redirect(302, AP_ACTOR_BASE + encodeURIComponent(normalizeActorUsername(handle)));
    }

    res.setHeader('Vary', 'Accept');

    // A segment after the handle that is no screen of the app is a real 404, not
    // the 200 the shell would answer every path with.
    const subpath = req.path.split('/').filter(Boolean)[1];
    if (subpath !== undefined && !isProfileSubpath(subpath)) {
      await serveShell(
        res,
        noindexPage(
          `${config.web.origin}${req.path}`,
          'Page not found',
          'This page is unavailable on Mention.',
        ),
        404,
      );
      return;
    }

    // A post named under its author's profile (`/@<handle>/posts/<id>`): a published catalog film's
    // sends to its film page as every address of its post does, one that is not there is a 404; any
    // other post is still the profile's page.
    const segments = req.path.split('/').filter(Boolean);
    if (segments.length === 3 && segments[1] === 'posts') {
      try {
        const address = await resolvePostAddress(req, res, segments[2]);
        if (address.kind === 'film') return;
        if (address.kind === 'missing') {
          await servePostNotFound(req, res);
          return;
        }
      } catch (error) {
        logger.warn('[webShell] Profile post resolution failed', {
          path: req.path,
          ...describeShellFailure(error),
        });
        res.setHeader('Retry-After', '60');
        await serveShell(
          res,
          noindexPage(
            `${config.web.origin}${req.path}`,
            'Mention is temporarily unavailable',
            'Please try again shortly.',
          ),
          503,
        );
        return;
      }
    }

    // ONE profile resolution, read by both decisions below.
    //
    // Every HTML client gets the same public representation. Resolution is
    // SWR-cached per handle, so the normal path is a Redis read.
    let profile: OxyProfileData | null;
    try {
      profile = await cachedProfile(handle, { verifiedCrawler: isVerifiedCrawler(req) });
    } catch (error) {
      logger.warn('[webShell] Profile page resolution failed', {
        path: req.path,
        ...describeShellFailure(error),
      });
      res.setHeader('Retry-After', '60');
      await serveShell(
        res,
        noindexPage(
          `${config.web.origin}${req.path}`,
          'Mention is temporarily unavailable',
          'Please try again shortly.',
        ),
        503,
      );
      return;
    }

    let policy: MentionProfileSeoPolicy = {
      visible: true,
      indexable: true,
      ethosNegative: false,
      internal: false,
    };
    let content = { adult: false, thin: false };
    try {
      if (profile) {
        policy = await mentionProfileSeoPolicy(profile.id, {
          federated: isFederatedProfile(profile),
          handle: profile.username,
        });
        if (!policy.visible) profile = null;
        else content = await profileContent(profile);
      }
    } catch (error) {
      logger.warn('[webShell] Profile visibility read failed', {
        path: req.path,
        ...describeShellFailure(error),
      });
      res.setHeader('Retry-After', '60');
      await serveShell(
        res,
        noindexPage(
          `${config.web.origin}${req.path}`,
          'Mention is temporarily unavailable',
          'Please try again shortly.',
        ),
        503,
      );
      return;
    }

    if (!profile) {
      await serveShell(
        res,
        noindexPage(
          `${config.web.origin}${req.path}`,
          'Profile not found',
          'This profile is unavailable on Mention.',
        ),
        404,
      );
      return;
    }

    const facts = await profileSeoFacts(profile.id);
    const { adult, thin } = content;
    const mapped = mapProfileOg(profile, facts, { adult, interfaceLanguage });
    // A sub-tab repeats the profile, so only the root is indexed. A federated
    // profile's root is indexed like a local one, self-canonical, unless its
    // origin keeps it out of search engines (`originAllowsIndexing`, inside
    // `policy.indexable`) or it is thin: the same rules the profile sitemap
    // lists it by. An adult account's card is already `noindex,nofollow`, with no
    // first frame.
    // A sub-tab also leaves out its canonical: it is its own `noindex` page, not
    // a copy of the root's.
    const og =
      mapped && !isProfileRoot
        ? { ...withoutIndexing(mapped), omitCanonical: true }
        : mapped && (!policy.indexable || thin)
          ? withoutIndexing(mapped)
          : mapped;
    // An account whose Ethos is below zero: its page's robots says `noindex` (`policy.indexable`),
    // and so does the header.
    if (policy.ethosNegative) noindexForEthos(res);
    // An internal test account: `noindex,follow` in the header too, the page still public.
    if (policy.internal) noindexForInternal(res);
    // The page's first request is this very lookup; hand the app the public
    // answer so its feed and design reads start with the route, not ~one
    // round-trip later. Only reached for a profile Mention publishes.
    await serveShell(
      res,
      og,
      200,
      { profile: { handle, data: profile } },
      ENTITY_PREVIEW_CACHE,
      isProfileRoot && !adult
        ? await profileFrame(profile, facts, {
            indexable: policy.indexable,
            verifiedCrawler: isVerifiedCrawler(req),
            language: pageLanguageOf(interfaceLanguage),
          })
        : null,
    );
  },
);

// Hashtag: `/hashtag/<tag>` on the apex. The tag is normalized the way posts
// store it, so every spelling shares one canonical URL.
router.get(
  namedRoutePattern(/^\/hashtag\/([^/]+)\/?$/, '/hashtag/:tag'),
  webShellRateLimiter,
  async (req: Request, res: Response, next) => {
    if (!isApexHost(req)) {
      next();
      return;
    }
    warmShell(req);
    let raw = '';
    try {
      raw = decodeURIComponent(req.params[0]);
    } catch {
      // A malformed escape names no hashtag.
    }
    const tag = normalizeHashtag(raw);
    if (!tag) {
      await serveShell(
        res,
        noindexPage(
          `${config.web.origin}${req.path}`,
          'Hashtag not found',
          'This hashtag is unavailable on Mention.',
        ),
        404,
      );
      return;
    }
    try {
      const verdict = await hashtagVerdict(tag);
      const list =
        verdict === 'indexed'
          ? await hashtagPostList(tag, { verifiedCrawler: isVerifiedCrawler(req) })
          : undefined;
      await serveShell(
        res,
        mapHashtagOg(tag, verdict),
        200,
        undefined,
        ENTITY_PREVIEW_CACHE,
        list?.posts.length
          ? {
              html: renderPrerenderPage(
                hashtagContent({
                  tag,
                  posts: list.posts,
                  related: list.related,
                  language: pageLanguageOf(requestedInterfaceLanguage(req.query.hl)),
                }),
                { landing: true },
              ),
              lang: dominantLanguage(list.posts),
            }
          : null,
      );
    } catch (error) {
      logger.warn('[webShell] Hashtag page resolution failed', {
        path: req.path,
        ...describeShellFailure(error),
      });
      res.setHeader('Retry-After', '60');
      await serveShell(
        res,
        noindexPage(
          `${config.web.origin}${req.path}`,
          'Mention is temporarily unavailable',
          'Please try again shortly.',
        ),
        503,
      );
    }
  },
);

const SIGN_IN_FOR_POST = 'Sign in to Mention if you have access to this post.';
const UNAVAILABLE_IN_COUNTRY = 'This post is not available in your country.';

/**
 * A page that differs by the reader's country is that reader's own: the edge keeps no copy for
 * another country (the way a film shown in some countries only is `private`).
 */
const TERRITORIAL_PAGE_CACHE = 'private, no-store';

/**
 * What a `geo_restrict` directive says about a page of these posts (the post, and the original it
 * shows when it is a boost or a quote), for this reader's PROVEN country: `hiddenHere` withholds the
 * page, `territorial` says it must not be cached for anyone else.
 */
function pageGeoVerdict(req: Request, post: PostRecord) {
  const ids = [String(post.id), post.boostOf, post.quoteOf].filter((id): id is string =>
    Boolean(id),
  );
  return postGeoVerdict(ids, readerCountry(req.headers['cf-ipcountry']));
}

function unavailablePostPage(path: string, description: string): OgData {
  return noindexPage(`${config.web.origin}${path}`, 'Post unavailable', description);
}

/** Whether a public, published post's page may be shown, and indexed. */
type PostPageVisibility =
  | {
      visible: true;
      indexable: boolean;
      adultAuthor: boolean;
      ethosNegative: boolean;
      internal: boolean;
    }
  | { visible: false; description: string };

/**
 * The current visibility decisions for a public, published post's page: its
 * author, and for a boost the original and ITS author too, whose words the
 * page shows.
 */
async function postPageVisibility(
  post: PostRecord,
  originalRead: Promise<PostRecord | null>,
  policyFor: AuthorPolicyReader,
): Promise<PostPageVisibility> {
  // Independent reads run together; the original row is read once and handed on.
  const [author, original] = await Promise.all([policyFor(post), originalRead]);
  if (!author.visible) return { visible: false, description: SIGN_IN_FOR_POST };
  if (!post.boostOf) {
    return {
      visible: true,
      indexable: author.indexable,
      adultAuthor: author.adult,
      ethosNegative: author.ethosNegative,
      internal: author.internal,
    };
  }

  const originalPolicy =
    original && original.visibility === 'public' && original.status === 'published'
      ? await policyFor(original)
      : undefined;
  if (!originalPolicy?.visible) {
    return { visible: false, description: 'This post is unavailable on Mention.' };
  }
  return {
    visible: true,
    indexable: author.indexable && originalPolicy.indexable,
    adultAuthor: author.adult || originalPolicy.adult,
    ethosNegative: author.ethosNegative || originalPolicy.ethosNegative,
    internal: author.internal || originalPolicy.internal,
  };
}

/**
 * The same builders the ActivityPub connector mints every Note id with
 * (`connectors/activitypub/constants.ts`), built from the same configuration.
 */
const federationUrls = createUrlBuilders(config.federation.domain, config.federation.actorDomain);

/** The author's current handle: the user-summary cache, else Oxy. Null when unknown. */
async function authorHandle(oxyUserId: string): Promise<string | null> {
  const cached = (await mgetUserSummaries([oxyUserId])).get(oxyUserId)?.user?.username;
  if (cached) return cached;
  const [user] = (await lookupOxyUsers([oxyUserId], 'web_shell.post_activitypub')).found;
  return user?.username ?? null;
}

/**
 * The ActivityPub object a post page stands for, or null when there is none to
 * give.
 *
 * - Mention's own post: its Note id, `https://<actor domain>/ap/users/<u>/posts/<id>`,
 *   spelled by the same builder, from the same handle, as every Note Mention
 *   federates (`federateNewPost` passes the owner's username as it is), so the object a
 *   server fetches after the redirect carries exactly the id it was sent to.
 *   Federation ids stay on mention.earth whichever web host was asked.
 * - A copy of a remote post: the remote object it copies (its `id`, never ours).
 * - A repost: the object it reposts.
 *
 * Exactly the posts the HTML page shows: anything the page answers "not found" or
 * "unavailable" for is null here too, so the redirect discloses no author the page
 * would not. The object route then applies the federation gates of its own
 * (fediverse sharing, author eligibility) and answers 404 past them.
 */
async function postActivityPubObject(id: string): Promise<string | null> {
  const post = await getOrLoadPostRecord(id, () => loadPostRecord(id));
  if (post?.visibility !== 'public' || post.status !== 'published') return null;
  const originalId = post.boostOf ? String(post.boostOf) : undefined;
  const original = originalId
    ? getOrLoadPostRecord(originalId, () => loadPostRecord(originalId))
    : Promise.resolve(null);
  const verdict = await postPageVisibility(post, original, requestAuthorPolicies());
  if (!verdict.visible) return null;

  const object = (await original) ?? post;
  if (isFederatedPost(object)) {
    const remote = object.federation?.activityId;
    return remote && /^https:\/\/[^/\s]+\/\S*$/i.test(remote) ? remote : null;
  }
  if (!object.oxyUserId) return null;
  const handle = await authorHandle(String(object.oxyUserId));
  if (!handle) return null;
  return `${federationUrls.actor(handle)}/posts/${encodeURIComponent(String(object.id))}`;
}

// Post: `/p/<id>` (optional trailing slash).
//
// An ActivityPub `Accept` (Mastodon's search, any server dereferencing a pasted
// link) is sent with a 302 to the post's object, the way `/@handle` sends it to
// the actor; browsers and crawlers get the page. Neither answer may be served to
// the other from a cache: both carry `Vary: Accept`, the redirect is `no-store`,
// and the Cloudflare `/p/*` cache rule leaves ActivityPub requests out (runbook 72).
/** What an address naming a post by its id answers ({@link resolvePostAddress}). */
type PostAddress = { kind: 'missing' } | { kind: 'film' } | { kind: 'post'; post: PostRecord };

/**
 * A film's page as a path on the host asked (`/watch/<id>`, then `rest`: `/share.jpg`), the
 * request's query kept: where a permanent redirect to a film's page goes.
 */
function filmPagePath(id: string, req: Request, rest = ''): string {
  const query = req.originalUrl.indexOf('?');
  return `/watch/${encodeURIComponent(id)}${rest}${query >= 0 ? req.originalUrl.slice(query) : ''}`;
}

/**
 * A catalog film's address under its slug (`/watch/<slug>`, `/share.jpg`, `/subtitles/<lang>.vtt`),
 * the only one a link shared before film ids carries: answered once, permanently, with the same
 * address under the film's id, the query kept. False when no published film has that slug (the
 * address is then answered as any `/watch/<id>` naming nothing: a 404).
 */
async function redirectFilmSlug(req: Request, res: Response, slug: string): Promise<boolean> {
  const id = await publishedFilmIdOfSlug(slug);
  if (!id) return false;
  // What follows the slug in the address, as written (`/share.jpg`), goes on after the id.
  const path = req.originalUrl.split('?')[0];
  res.setHeader('Cache-Control', ENTITY_PREVIEW_CACHE);
  res.redirect(301, filmPagePath(id, req, path.slice(`/watch/${slug}`.length)));
  return true;
}

/**
 * A post named by its id in a page's address (`/p/<id>`, `/watch/<id>`, `/clips/<id>`,
 * `/@<handle>/posts/<id>`), read through the record cache every post page shares. A PUBLISHED
 * catalog film's one page is its film page (`/watch/<id>`, its post's id), so any other address
 * of its post sends there permanently, answered here (`film`); a film not published (a draft), like
 * no post at all, is not there and names nothing (`missing`), and neither is a film at its own
 * page that the page did not show (`filmPageAnswered`: its stream is not ready, so redirecting
 * would only loop). Any other post is the address's own (`post`).
 */
async function resolvePostAddress(
  req: Request,
  res: Response,
  id: string,
  options: { filmPageAnswered?: boolean } = {},
): Promise<PostAddress> {
  const post = await getOrLoadPostRecord(id, () => loadPostRecord(id));
  if (!post) return { kind: 'missing' };
  if (!isCatalogPost(post)) return { kind: 'post', post };
  if (options.filmPageAnswered || !(await isPublishedFilmPost(post.id))) {
    return { kind: 'missing' };
  }
  res.setHeader('Cache-Control', ENTITY_PREVIEW_CACHE);
  res.redirect(301, filmPagePath(post.id, req));
  return { kind: 'film' };
}

/** The 404 of an address naming a post that is not there. */
async function servePostNotFound(
  req: Request,
  res: Response,
  title = 'Post not found',
): Promise<void> {
  await serveShell(
    res,
    noindexPage(`${config.web.origin}${req.path}`, title, 'This post is unavailable on Mention.'),
    404,
  );
}

router.get(
  namedRoutePattern(POST_PAGE_RE, '/p/:id'),
  webShellRateLimiter,
  async (req: Request, res: Response) => {
    const id = req.params[0];
    res.setHeader('Vary', 'Accept');
    if (wantsActivityPub(req.headers.accept)) {
      res.setHeader('Cache-Control', 'no-store');
      try {
        const object = await postActivityPubObject(id);
        if (object) res.redirect(302, object);
        else res.status(404).json({ error: 'Not found' });
      } catch (error) {
        logger.warn('[webShell] Post ActivityPub resolution failed', {
          path: req.path,
          ...describeShellFailure(error),
        });
        res.setHeader('Retry-After', '60');
        res.status(503).json({ error: 'Temporarily unavailable' });
      }
      return;
    }
    warmShell(req);
    try {
      // No id-shape guard: `posts.id` is `text`, so an arbitrary path segment
      // matches no row and yields `null`, while an ObjectId test would refuse to
      // render an OG card for any post created since the cutover.
      // Through the record cache `/feed/item/:id` shares, which every write that
      // changes a post's visibility, status, authorship or text invalidates — so
      // the decisions below still read the current row.
      const address = await resolvePostAddress(req, res, id);
      if (address.kind === 'film') return;
      if (address.kind === 'missing') {
        await servePostNotFound(req, res);
        return;
      }
      const post = address.post;

      if (post.visibility !== 'public' || post.status !== 'published') {
        await serveShell(res, unavailablePostPage(req.path, SIGN_IN_FOR_POST));
        return;
      }
      const geo = await pageGeoVerdict(req, post);
      if (geo.hiddenHere) {
        await serveShell(
          res,
          unavailablePostPage(req.path, UNAVAILABLE_IN_COUNTRY),
          200,
          undefined,
          TERRITORIAL_PAGE_CACHE,
        );
        return;
      }

      // A page whose card is not cached asks Oxy for everything below: it takes
      // a token from the post pages' budget first (`postRenderBudget.ts`), so a
      // crawl of distinct posts cannot spend Mention's Oxy allowance. A cached
      // card's stale refresh takes its own, behind the response.
      const coldRender = !(await hasShellCached(postOgCacheKey(id)));
      const verifiedCrawler = isVerifiedCrawler(req);
      if (coldRender && !(await drawPostRender(Date.now(), { verifiedCrawler }))) {
        throw new PostRenderBudgetSpentError();
      }

      // Every visibility decision is this request's own and current, and no
      // card is read from the cache or built before they all allow the page.
      const policyFor = requestAuthorPolicies();
      const originalId = post.boostOf ? String(post.boostOf) : undefined;
      const original = originalId
        ? getOrLoadPostRecord(originalId, () => loadPostRecord(originalId))
        : Promise.resolve(null);
      // Choosing the replies decides nothing about this page and builds nothing,
      // so it runs beside the decisions rather than after them and the card.
      const selectedComments = startCommentSelection(post, policyFor);
      const verdict = await postPageVisibility(post, original, policyFor);
      if (!verdict.visible) {
        await serveShell(res, unavailablePostPage(req.path, verdict.description));
        return;
      }

      const pageComments = startPageComments(String(post.id), selectedComments, verdict);
      const safety = resolvePostOgSafety(post, await original, verdict.adultAuthor);
      // Never serve a previously cached safe body after a sensitivity change.
      // A gated post is re-rendered from the current row on every request.
      const og = safety.requiresWarning
        ? await fetchPostOg(post, safety)
        : await getShellCached(
            postOgCacheKey(id),
            async () => {
              // The cold render took its token above; a refresh takes one here.
              if (!coldRender && !(await drawPostRender(Date.now(), { verifiedCrawler }))) {
                throw new PostRenderBudgetSpentError();
              }
              return fetchPostOg(post, safety);
            },
            { rethrow: true },
          );
      if (!og) {
        await serveShell(
          res,
          noindexPage(
            `${config.web.origin}${req.path}`,
            'Post not found',
            'This post is unavailable on Mention.',
          ),
          404,
        );
        return;
      }
      // One list of replies, and one reply count, for the frame and the JSON-LD.
      // What the origin counted is read only for a post that looks thin without it.
      const thin = isThinRecord(post) && !(await loadOriginReplies([id])).get(id);
      const indexed = verdict.indexable && !thin;
      const read = verdict.indexable
        ? await pageRepliesOf(og, post, policyFor, pageComments)
        : undefined;
      const replies = pageReplies(read?.replies ?? []);
      // A reply whose own page is `noindex` is listed, but not followably.
      for (const item of replies.list) {
        if (read?.unindexed?.has(item.path)) item.indexed = false;
      }
      const page = !indexed
        ? withoutIndexing(og)
        : read
          ? withPageReplies(og, replies, read.eligible, read.incomplete)
          : og;
      // A page whose replies fell short is not kept for long, nor served stale.
      const repliesFellShort =
        indexed &&
        read !== undefined &&
        (read.eligible === undefined || read.incomplete || replies.skipped > 0);
      const frame = page.prerender
        ? {
            html: renderPrerenderPost(
              page.prerender,
              postPath(String(post.id)),
              indexed ? replies.list : [],
              pageLanguageOf(requestedInterfaceLanguage(req.query.hl)),
            ),
          }
        : null;
      // A remote account's post is indexed like a local one, self-canonical,
      // unless its author or their origin keeps it out of search engines
      // (inside `verdict.indexable`) or it is thin — the rules the post
      // sitemaps list by. An author whose Ethos is below zero is kept out the same way,
      // and the header says so too.
      if (verdict.ethosNegative) noindexForEthos(res);
      // An internal test account's post: `noindex,follow` in the header too.
      if (verdict.internal) noindexForInternal(res);
      await serveShell(
        res,
        page,
        200,
        undefined,
        geo.territorial
          ? TERRITORIAL_PAGE_CACHE
          : repliesFellShort
            ? INCOMPLETE_PAGE_CACHE
            : ENTITY_PREVIEW_CACHE,
        frame,
      );
    } catch (error) {
      logger.warn('[webShell] Post page resolution failed', {
        path: req.path,
        ...describeShellFailure(error),
      });
      res.setHeader('Retry-After', '60');
      await serveShell(
        res,
        noindexPage(
          `${config.web.origin}${req.path}`,
          'Mention is temporarily unavailable',
          'Please try again shortly.',
        ),
        503,
      );
    }
  },
);

// A post's video outside the app: its watch and clips pages, its player and
// its oEmbed document (`services/webshell/videoPage.ts`). All four read the post
// through `resolveVideoPost`, so they show a video exactly when its post's page
// would show it, and never one behind a content warning.

/** What a post's video pages may show of it. */
type VideoResolution =
  | { status: 'missing' }
  | { status: 'unavailable'; territorial?: boolean }
  | { status: 'gated' }
  | {
      status: 'ok';
      facts: VideoFacts | null;
      /** The post whose video it is: the original of a boost, else the post. */
      sourceId: string;
      indexed: boolean;
      ethosNegative: boolean;
      internal: boolean;
      territorial: boolean;
    };

/**
 * The post's video, as its pages may show it: by the post page's own visibility
 * and safety decisions, made fresh on every request, and indexed by the post
 * page's own verdict (`postMayBeIndexed`, thin, visibility; never a boost).
 *
 * The facts come from the hydrated post through the card cache (evicted with
 * the post's card), and a cold read takes a token from the post pages' render
 * budget, so a crawl of distinct videos cannot spend Mention's Oxy allowance.
 */
async function resolveVideoPost(id: string, req: Request): Promise<VideoResolution> {
  const post = await getOrLoadPostRecord(id, () => loadPostRecord(id));
  if (!post) return { status: 'missing' };
  if (post.visibility !== 'public' || post.status !== 'published') {
    return { status: 'unavailable' };
  }
  const originalId = post.boostOf ? String(post.boostOf) : undefined;
  const originalRead = originalId
    ? getOrLoadPostRecord(originalId, () => loadPostRecord(originalId))
    : Promise.resolve(null);
  const verdict = await postPageVisibility(post, originalRead, requestAuthorPolicies());
  if (!verdict.visible) return { status: 'unavailable' };
  const geo = await pageGeoVerdict(req, post);
  if (geo.hiddenHere) return { status: 'unavailable', territorial: true };
  if (resolvePostOgSafety(post, await originalRead, verdict.adultAuthor).requiresWarning) {
    return { status: 'gated' };
  }

  const key = videoFactsCacheKey(id);
  const coldRender = !(await hasShellCached(key));
  const verifiedCrawler = isVerifiedCrawler(req);
  if (coldRender && !(await drawPostRender(Date.now(), { verifiedCrawler }))) {
    throw new PostRenderBudgetSpentError();
  }
  const facts = await getShellCached(
    key,
    async () => {
      if (!coldRender && !(await drawPostRender(Date.now(), { verifiedCrawler }))) {
        throw new PostRenderBudgetSpentError();
      }
      const [hydrated] = await postHydrationService.hydratePosts([post], {
        maxDepth: 1,
        tipEligibility: false,
      });
      if (!hydrated?.user) return null;
      // The page confirmed the author is public: a nameless one is a failed lookup, not a card.
      if (!getNormalizedUserHandle(hydrated.user)) throw new Error('post author did not resolve');
      return videoFactsOf(hydrated, String(post.id));
    },
    { rethrow: true },
  );
  const thin = isThinRecord(post) && !(await loadOriginReplies([id])).get(id);
  const indexed =
    verdict.indexable && !post.boostOf && postMayBeIndexed(post, { indexable: true }) && !thin;
  return {
    status: 'ok',
    facts,
    sourceId: originalId ?? String(post.id),
    indexed,
    ethosNegative: verdict.ethosNegative,
    internal: verdict.internal,
    territorial: geo.territorial,
  };
}

const GATED_VIDEO = 'This video is marked sensitive. Open it on Mention to view it.';

// A catalog film's subtitle track (`/watch/<id>/subtitles/<lang>.vtt`): WebVTT served on the web
// origin, so the player's caption track is same-origin. The text is the source's own (its credit and
// license are on the film's page beside the player). Under the film's slug it is sent to its id.
router.get(
  namedRoutePattern(
    /^\/watch\/([a-z0-9-]+)\/subtitles\/([A-Za-z0-9-]{2,16})\.vtt$/,
    '/watch/:id/subtitles/:lang.vtt',
  ),
  webShellRateLimiter,
  async (req: Request, res: Response, next) => {
    if (!isApexHost(req)) {
      next();
      return;
    }
    try {
      res.setHeader('X-Robots-Tag', 'noindex');
      res.setHeader('Access-Control-Allow-Origin', '*');
      if (isFilmSlug(req.params[0]) && (await redirectFilmSlug(req, res, req.params[0]))) return;
      const country = readerCountry(req.headers['cf-ipcountry']);
      const track = isFilmId(req.params[0])
        ? await filmSubtitle(req.params[0], req.params[1], country)
        : null;
      if (!track) {
        res.setHeader('Cache-Control', 'no-store');
        res.status(404).type('text/plain').send('Not found');
        return;
      }
      // A film shown in some countries only is the reader's own text: never kept by the edge for another country.
      res.setHeader(
        'Cache-Control',
        track.countryLimited ? 'private, no-store' : ENTITY_PREVIEW_CACHE,
      );
      res.status(200).type('text/vtt; charset=utf-8').send(track.vtt);
    } catch (error) {
      logger.warn('[webShell] Film subtitles failed', {
        path: req.path,
        ...describeShellFailure(error),
      });
      res.setHeader('Cache-Control', 'no-store');
      res.status(503).type('text/plain').send('Temporarily unavailable');
    }
  },
);

/**
 * A catalog film's page (`/watch/<id>`, `services/webshell/filmPage.ts`): indexed with its
 * `Movie` and `VideoObject` where the reader's country may show it, `noindex` where it may not.
 * A film shown worldwide is the same page everywhere and caches as any entity page; a film with
 * a country list is the reader's own page (`private`), never kept by the edge for another country.
 */
/** A film page's first frame (the landing, never drawn over the app) and its `<noscript>`. */
function filmFrame(detail: Parameters<typeof filmContent>[0], language: PageLanguage): FirstFrame {
  const content = filmContent({ ...detail, language });
  return { html: renderPrerenderPage(content, { landing: true }), noscript: content };
}

async function serveFilmPage(req: Request, res: Response, key: string): Promise<boolean> {
  try {
    // A slug is the address links shared before ids carry: sent permanently to the film's id.
    if (isFilmSlug(key)) return await redirectFilmSlug(req, res, key);
    // Every other address is a post's id, a film's or a video's: only the film's has a page here.
    if (!isFilmId(key)) return false;
    const entry = await publishedFilm(key);
    // A film whose title logo is drawn in several languages is the reader's language's page
    // (`Accept-Language`): its logo, the logo's alt and its synopsis. Every other film is one page.
    const localized = (entry?.film.titleLogos?.length ?? 0) > 1;
    const language = localized ? requestLanguageCandidates(req).accepted[0] : undefined;
    const detail = entry ? toCatalogFilmDetail(entry, language) : null;
    // No film there: the address is answered as any `/watch/<id>` naming no film.
    if (!entry || !detail) return false;
    if (localized) {
      res.vary('Accept-Language');
      res.setHeader('Content-Language', languageBase(language) ?? 'en');
    }
    const country = readerCountry(req.headers['cf-ipcountry']);
    const allowed = filmAllowedIn(entry.film.allowedCountries, country);
    const worldwide = !isCountryLimited(entry.film.allowedCountries);
    // A film whose license allows no derivatives shares its original artwork, at its own type.
    const artworkMayBeAltered = filmArtworkMayBeAltered(entry.film);
    const original = artworkMayBeAltered ? undefined : filmOriginalArtwork(detail);
    const originalArtworkType =
      allowed && original && !detail.sensitiveContent
        ? await originalImageType(original.url)
        : undefined;
    // The counts a signed-out reader is shown: the page is the same for everyone it is cached for.
    const engagement = allowed
      ? await filmEngagement(entry.post, {
          safetyRequester: { accessToken: null },
          catalogReader: { country },
        })
      : undefined;
    await serveShell(
      res,
      mapFilmPageOg(detail, {
        allowed,
        uploadDate: entry.post.createdAt?.toISOString(),
        engagement,
        artworkMayBeAltered,
        ...(originalArtworkType ? { originalArtworkType } : {}),
      }),
      200,
      undefined,
      // The edge keeps one copy per address: a page in the reader's language is theirs alone.
      worldwide && !localized ? ENTITY_PREVIEW_CACHE : 'private, no-store',
      // Where it may be shown, its words for crawlers and readers without JavaScript: the credit line
      // its license asks for, its post's counts, and the rest in a collapsed "About" (`filmContent`).
      allowed
        ? filmFrame(
            { ...detail, engagement },
            pageLanguageOf(requestedInterfaceLanguage(req.query.hl)),
          )
        : null,
    );
    return true;
  } catch (error) {
    logger.warn('[webShell] Film page resolution failed', {
      path: req.path,
      ...describeShellFailure(error),
    });
    res.setHeader('Retry-After', '60');
    await serveShell(
      res,
      noindexPage(
        `${config.web.origin}${req.path}`,
        'Mention is temporarily unavailable',
        'Please try again shortly.',
      ),
      503,
    );
    return true;
  }
}

/**
 * What a Watch page lists, for every reader alike (no country, no age: the page caches as one):
 * the worldwide catalog's titles of its section, or the newest videos or clips of the last sitemap
 * build (`readWatchPageLists`), never a request-time read of posts. All lists the catalog first.
 */
async function watchTabEntries(tab: WatchTab): Promise<WatchListEntry[]> {
  const catalog = buildCatalog(await publishedCatalog(), { country: null }, 'en');
  const titles = (category?: WatchCatalogCategory): WatchListEntry[] => {
    const films = category
      ? ((catalog.sections ?? []).find((section) => section.category === category)?.films ?? [])
      : [
          ...(catalog.featured ? [catalog.featured] : []),
          ...(catalog.sections ?? []).flatMap((section) => section.films),
        ];
    const seen = new Set<string>();
    return films.flatMap((film) => {
      if (seen.has(film.slug)) return [];
      seen.add(film.slug);
      const image = film.cardLandscape?.url ?? film.backdrop?.url ?? film.poster?.url;
      return [
        { url: film.url, name: film.series?.title ?? film.title, ...(image ? { image } : {}) },
      ];
    });
  };
  if (tab === 'films' || tab === 'documentaries' || tab === 'series') return titles(tab);
  const lists = await readWatchPageLists();
  if (tab === 'videos') return lists.videos;
  if (tab === 'clips') return lists.clips;
  return [...titles(), ...lists.videos.slice(0, 10), ...lists.clips.slice(0, 10)];
}

/** A Watch page: its head, and its plain first frame for crawlers and readers without JavaScript. */
async function serveWatchTab(req: Request, res: Response, tab: WatchTab): Promise<void> {
  try {
    if (!wantsDocumentParts(req) && !(await getShell())) {
      res.status(502).set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
      res.type('text/plain').send('Application temporarily unavailable');
      return;
    }
    const entries = await watchTabEntries(tab);
    const content = watchTabContent(
      tab,
      entries,
      pageLanguageOf(requestedInterfaceLanguage(req.query.hl)),
    );
    // The share image's words are the reader's language's: the page revalidates every time
    // (`HOMEPAGE_CACHE`, never kept by the edge), so it may differ by `Accept-Language`.
    const language = watchPageLanguage(requestLanguageCandidates(req).accepted);
    res.vary('Accept-Language');
    res.setHeader('Content-Language', language);
    await serveShell(res, mapWatchTabOg(tab, entries, language), 200, undefined, HOMEPAGE_CACHE, {
      html: renderPrerenderPage(content, { landing: true }),
      noscript: content,
    });
  } catch (error) {
    logger.warn('[webShell] Watch page failed', { path: req.path, ...describeShellFailure(error) });
    res.setHeader('Retry-After', '60');
    await serveShell(
      res,
      noindexPage(
        `${config.web.origin}${req.path}`,
        'Mention is temporarily unavailable',
        'Please try again shortly.',
      ),
      503,
    );
  }
}

// Mention Watch (`/watch`) and its tabs (`/watch/films`…, `watchPages.ts`), ahead of `/watch/<id>`:
// a tab's slug is reserved, never a title's (`RESERVED_WATCH_SLUGS`). A localized alias
// (`/watch/peliculas`) is sent once, permanently, to its tab's one page, its query kept.
router.get('/watch', webShellRateLimiter, async (req: Request, res: Response, next) => {
  if (!isApexHost(req)) {
    next();
    return;
  }
  warmShell(req);
  await serveWatchTab(req, res, 'all');
});

router.get(
  namedRoutePattern(/^\/watch\/([a-z]+)$/, '/watch/:tab'),
  webShellRateLimiter,
  async (req: Request, res: Response, next) => {
    const named = watchTabOfSegment(req.params[0] ?? '');
    if (!isApexHost(req) || !named) {
      next();
      return;
    }
    if (!named.canonical) {
      const query = req.originalUrl.indexOf('?');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.redirect(
        301,
        `/watch/${WATCH_TAB_SLUGS[named.tab]}${query >= 0 ? req.originalUrl.slice(query) : ''}`,
      );
      return;
    }
    warmShell(req);
    await serveWatchTab(req, res, named.tab);
  },
);

/** A video page with nothing of a video to show: `noindex`, no canonical, the brand card. */
function plainVideoPage(path: string, description: string, robots: OgData['robots']): OgData {
  return {
    title: 'Watch on Mention',
    description,
    url: `${config.web.origin}${path}`,
    type: 'website',
    robots,
    omitCanonical: true,
  };
}

/**
 * A share image the edge keeps: the same for every reader (a worldwide title, a public post's
 * video), redrawn at most daily by a browser and weekly by Cloudflare.
 */
const SHARE_IMAGE_PUBLIC_CACHE = 'public, max-age=86400, s-maxage=604800';
/** A title shown only in some countries: the reader's own, never kept by the edge for another country. */
const SHARE_IMAGE_PRIVATE_CACHE = 'private, max-age=3600';

/**
 * What a share image is drawn from (`drawn`), or the original artwork it sends to (`original`: a
 * title whose license allows no derivatives), and how the answer may be cached; `barred`: a title
 * this reader's country may not be shown (the answer is the film API's own, `451`); null when there
 * is none to show.
 */
type ShareImageAnswer =
  | { kind: 'drawn'; key: string; source: ShareImageSource; cache: string }
  | { kind: 'original'; url: string; cache: string }
  | { kind: 'barred' };

/** A catalog title's share image (`filmShareImage`); null when it has none to show. */
function filmShareImageAnswer(
  entry: NonNullable<Awaited<ReturnType<typeof publishedFilm>>>,
  req: Request,
): ShareImageAnswer | null {
  const film = toCatalogFilm(entry);
  const countries = entry.film.allowedCountries;
  // Before any image is chosen, drawn or looked up: the title's artwork (its title logo among it) is
  // never read for a reader outside its countries, or of unknown country.
  if (!filmAllowedIn(countries, readerCountry(req.headers['cf-ipcountry']))) {
    return { kind: 'barred' };
  }
  // An adults-only title's artwork is never shown where anyone may see it.
  if (film.sensitiveContent) return null;
  const cache = isCountryLimited(countries) ? SHARE_IMAGE_PRIVATE_CACHE : SHARE_IMAGE_PUBLIC_CACHE;
  const image = filmShareImage(film, filmArtworkMayBeAltered(entry.film));
  if (!image) return null;
  if (image.kind === 'original') return { kind: 'original', url: image.artwork.url, cache };
  const { artworkUrl, logoUrl } = image.source;
  return {
    kind: 'drawn',
    key: `film:${film.id}:${artworkUrl}:${logoUrl ?? ''}`,
    source: image.source,
    cache,
  };
}

/** The published catalog film a post is, or reposts: its id, else null. */
async function filmIdBehindPost(id: string): Promise<string | null> {
  const post = await getOrLoadPostRecord(id, () => loadPostRecord(id));
  if (!post) return null;
  const originalId = post.boostOf ? String(post.boostOf) : undefined;
  const original = originalId
    ? await getOrLoadPostRecord(originalId, () => loadPostRecord(originalId))
    : null;
  const film = isCatalogPost(post) ? post : original && isCatalogPost(original) ? original : null;
  return film && (await isPublishedFilmPost(String(film.id))) ? String(film.id) : null;
}

async function shareImageSource(
  kind: 'watch' | 'clips',
  id: string,
  req: Request,
): Promise<ShareImageAnswer | null> {
  if (kind === 'watch' && isFilmId(id)) {
    const entry = await publishedFilm(id);
    if (entry) return filmShareImageAnswer(entry, req);
  }
  // A catalog film's post, or a repost of it: the film's own share image, under its license's rule.
  const filmId = await filmIdBehindPost(id);
  if (filmId) {
    const entry = await publishedFilm(filmId);
    return entry ? filmShareImageAnswer(entry, req) : null;
  }
  // A post's video: shown exactly when its pages may show it.
  const video = await resolveVideoPost(id, req);
  if (video.status !== 'ok' || !video.facts) return null;
  return {
    kind: 'drawn',
    key: `post:${video.facts.postId}:${video.facts.poster}`,
    source: { artworkUrl: video.facts.poster },
    cache: video.territorial ? SHARE_IMAGE_PRIVATE_CACHE : SHARE_IMAGE_PUBLIC_CACHE,
  };
}

// Share images: `/watch/<id>/share.jpg` (a catalog title by its id, or a post's wide video) and
// `/clips/<id>/share.jpg` (a post's tall video), the 1200x630 `og:image` of their pages, drawn from
// the artwork (`services/webshell/shareImage.ts`). A title whose license allows no derivatives is never
// drawn: its address sends to its original artwork, the file as published. A catalog title's old
// address, under its slug, is sent to its id first. Nothing that may not be shown is drawn: 404.
router.get(
  namedRoutePattern(/^\/(watch|clips)\/([^/]+)\/share\.jpg$/, '/:kind/:id/share.jpg'),
  webShellRateLimiter,
  async (req: Request, res: Response, next) => {
    if (!isApexHost(req)) {
      next();
      return;
    }
    res.setHeader('X-Robots-Tag', 'noindex');
    try {
      const [kind, id] = [req.params[0] as 'watch' | 'clips', req.params[1]];
      if (kind === 'watch' && isFilmSlug(id) && (await redirectFilmSlug(req, res, id))) {
        return;
      }
      const found = await shareImageSource(kind, id, req);
      if (!found) {
        res.setHeader('Cache-Control', 'no-store');
        res.status(404).type('text/plain').send('Not found');
        return;
      }
      if (found.kind === 'barred') {
        // As the film's API answers a reader outside its countries (`GET /watch/films/:id`), and for
        // the same reader: the answer is theirs alone, never kept for another country.
        res.vary('CF-IPCountry');
        res.setHeader('Cache-Control', 'private, no-store');
        res.status(451).json({ error: 'unavailable_in_country' });
        return;
      }
      if (found.kind === 'original') {
        res.setHeader('Cache-Control', found.cache);
        res.redirect(302, found.url);
        return;
      }
      const image = await renderShareImage(found.key, found.source);
      if (!image.ok) {
        logger.warn('[webShell] Share image not drawn', { path: req.path, reason: image.reason });
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Retry-After', '60');
        res.status(503).type('text/plain').send('Temporarily unavailable');
        return;
      }
      res.setHeader('Cache-Control', found.cache);
      res.status(200).type('image/jpeg').send(image.jpeg);
    } catch (error) {
      logger.warn('[webShell] Share image failed', {
        path: req.path,
        ...describeShellFailure(error),
      });
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Retry-After', '60');
      res.status(503).type('text/plain').send('Temporarily unavailable');
    }
  },
);

// Any other address under a catalog film's slug (`/watch/<slug>/<anything>`) goes to the same one
// under its id, the query kept, as the share image and the subtitles do (their routes are above).
router.get(
  namedRoutePattern(/^\/watch\/([a-z0-9-]+)\/(.+)$/, '/watch/:slug/*rest'),
  webShellRateLimiter,
  async (req: Request, res: Response, next) => {
    const slug = req.params[0];
    if (!isApexHost(req) || !isFilmSlug(slug)) {
      next();
      return;
    }
    try {
      if (await redirectFilmSlug(req, res, slug)) return;
      next();
    } catch (error) {
      next(error);
    }
  },
);

// Watch and Clips: `/watch/<id>` and `/clips/<id>` play a post's video in the app, and `/watch/<id>`
// is a catalog film's page when `<id>` is a film's (its slug is sent to it). A video's canonical
// page is `/clips/<id>` when it is tall and
// `/watch/<id>` otherwise (`canonicalVideoKind`); indexed, either page names it
// as its canonical. Not indexed, a page is `noindex` and names no canonical:
// never both `noindex` and a canonical elsewhere, two signals that disagree.
for (const kind of ['watch', 'clips'] as const) {
  router.get(
    namedRoutePattern(new RegExp(`^/${kind}/([^/]+)$`), `/${kind}/:id`),
    webShellRateLimiter,
    async (req: Request, res: Response, next) => {
      if (!isApexHost(req)) {
        next();
        return;
      }
      warmShell(req);
      const id = req.params[0];
      const path = videoPagePath(kind, id);
      // A catalog film's page: its address is its id (its post's), or its slug, sent to its id.
      if (kind === 'watch' && (await serveFilmPage(req, res, id))) return;
      try {
        // A published catalog film's post plays at its film page only (`/watch/<id>`): a link naming
        // it at `/clips/<id>` (a share of a repost of it) follows. Its own page is answered above.
        const address = await resolvePostAddress(req, res, id, {
          filmPageAnswered: kind === 'watch',
        });
        if (address.kind === 'film') return;
        if (address.kind === 'missing') {
          await servePostNotFound(req, res, 'Video not found');
          return;
        }
        const video = await resolveVideoPost(id, req);
        if (video.status === 'ok' && video.ethosNegative) noindexForEthos(res);
        if (video.status === 'ok' && video.internal) noindexForInternal(res);
        const page =
          video.status === 'ok' && video.facts
            ? mapVideoPageOg(video.facts, kind, { indexed: video.indexed })
            : video.status === 'gated'
              ? plainVideoPage(path, GATED_VIDEO, 'noindex,nofollow')
              : plainVideoPage(path, 'Watch this video on Mention.', 'noindex,follow');
        const territorial =
          (video.status === 'ok' || video.status === 'unavailable') && video.territorial === true;
        await serveShell(
          res,
          page,
          200,
          undefined,
          territorial ? TERRITORIAL_PAGE_CACHE : ENTITY_PREVIEW_CACHE,
        );
      } catch (error) {
        logger.warn('[webShell] Video page resolution failed', {
          path: req.path,
          ...describeShellFailure(error),
        });
        res.setHeader('Retry-After', '60');
        await serveShell(
          res,
          noindexPage(
            `${config.web.origin}${req.path}`,
            'Mention is temporarily unavailable',
            'Please try again shortly.',
          ),
          503,
        );
      }
    },
  );
}

/**
 * The player page is the one document anyone may frame: its own CSP replaces
 * the app's (`frame-ancestors 'none'`), and the legacy `X-Frame-Options: DENY`
 * that states the same to pre-CSP browsers goes.
 */
function allowFraming(res: Response): void {
  res.removeHeader('X-Frame-Options');
  res.setHeader('Content-Security-Policy', EMBED_CSP);
}

// Player: `/embed/<id>`, the video alone with a link to watch it on Mention —
// what the oEmbed document and the `twitter:player` card frame. A video that
// cannot be shown is a sentence and a link, still frameable, so a page that
// embedded it shows that rather than a browser error.
router.get(
  namedRoutePattern(/^\/embed\/([^/]+)\/?$/, '/embed/:id'),
  webShellRateLimiter,
  async (req: Request, res: Response, next) => {
    if (!isApexHost(req)) {
      next();
      return;
    }
    const id = req.params[0];
    allowFraming(res);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('X-Robots-Tag', 'noindex');
    try {
      const video = await resolveVideoPost(id, req);
      if (video.status === 'ok' && video.facts) {
        // Read per render, not with the cached facts: the amount is the paid disclosure.
        const source: DisclosedPost = { id: video.sourceId };
        await discloseBoosts([source]);
        res.setHeader(
          'Cache-Control',
          video.territorial ? TERRITORIAL_PAGE_CACHE : ENTITY_PREVIEW_CACHE,
        );
        res
          .status(200)
          .send(renderEmbedPage(video.facts, source.paidPromotion && source.promotionBalance));
        return;
      }
      res.setHeader('Cache-Control', 'no-store');
      res
        .status(video.status === 'gated' || video.status === 'unavailable' ? 403 : 404)
        .send(
          renderEmbedUnavailable(
            id,
            video.status === 'gated' ? GATED_VIDEO : 'This video is unavailable.',
          ),
        );
    } catch (error) {
      logger.warn('[webShell] Embed page resolution failed', {
        path: req.path,
        ...describeShellFailure(error),
      });
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Retry-After', '60');
      res.status(503).send(renderEmbedUnavailable(id, 'This video cannot be played right now.'));
    }
  },
);

/** A positive integer query value, or undefined. */
function positiveInt(value: unknown): number | undefined {
  const parsed = typeof value === 'string' ? Number.parseInt(value, 10) : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

// oEmbed (https://oembed.com): `GET /oembed?url=<a watch, clips, player or post
// URL>&format=json`, on the web host and the API host alike. A `video` document
// whose `html` frames `/embed/<id>`. 404 for a URL that names no video, 401 for
// one that may not be shown (private, unavailable or behind a warning), 501 for
// any format but JSON.
router.get('/oembed', webShellRateLimiter, async (req: Request, res: Response) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const format = typeof req.query.format === 'string' ? req.query.format : 'json';
  if (format !== 'json') {
    res.setHeader('Cache-Control', 'no-store');
    res.status(501).json({ error: 'Only format=json is supported' });
    return;
  }
  const id = oembedPostId(typeof req.query.url === 'string' ? req.query.url : undefined);
  if (!id) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(404).json({ error: 'Not found' });
    return;
  }
  try {
    const video = await resolveVideoPost(id, req);
    if (video.status === 'ok' && video.facts) {
      res.setHeader(
        'Cache-Control',
        video.territorial ? TERRITORIAL_PAGE_CACHE : ENTITY_PREVIEW_CACHE,
      );
      res.json(
        videoOembed(video.facts, {
          width: positiveInt(req.query.maxwidth),
          height: positiveInt(req.query.maxheight),
        }),
      );
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    if (video.status === 'gated' || video.status === 'unavailable') {
      res.status(401).json({ error: 'Unauthorized' });
    } else {
      res.status(404).json({ error: 'Not found' });
    }
  } catch (error) {
    logger.warn('[webShell] oEmbed resolution failed', {
      url: typeof req.query.url === 'string' ? req.query.url.slice(0, 200) : undefined,
      ...describeShellFailure(error),
    });
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Retry-After', '60');
    res.status(503).json({ error: 'Temporarily unavailable' });
  }
});

/** The answer of a page that failed to resolve: a 503 that asks to come back, never an empty success. */
async function serveUnavailable(req: Request, res: Response): Promise<void> {
  res.setHeader('Retry-After', '60');
  await serveShell(
    res,
    noindexPage(
      `${config.web.origin}${req.path}`,
      'Mention is temporarily unavailable',
      'Please try again shortly.',
    ),
    503,
  );
}

// Starter pack: `/starter-packs/<id>`, a page of its own (`starterPackPage.ts`): its
// title, description, canonical, `CollectionPage` JSON-LD and the accounts it names,
// indexed by its rules; a 404 for an id that names no pack. `/starter-packs/create`
// and a pack's edit form are the app's.
router.get(
  namedRoutePattern(/^\/starter-packs\/([^/]+)\/?$/, '/starter-packs/:id'),
  webShellRateLimiter,
  async (req: Request, res: Response, next) => {
    const id = req.params[0];
    if (!isApexHost(req) || id === 'create') {
      next();
      return;
    }
    warmShell(req);
    try {
      const page = await loadStarterPackPage(id);
      if (!page) {
        await serveShell(
          res,
          noindexPage(
            `${config.web.origin}${req.path}`,
            'Starter pack not found',
            'This starter pack is unavailable on Mention.',
          ),
          404,
        );
        return;
      }
      await serveShell(res, page.og, 200, undefined, ENTITY_PREVIEW_CACHE, {
        ...starterPackFrame(page),
      });
    } catch (error) {
      logger.warn('[webShell] Starter pack page resolution failed', {
        path: req.path,
        ...describeShellFailure(error),
      });
      await serveUnavailable(req, res);
    }
  },
);

// A list (`/lists/<id>`) or an event (`/events/<postId>`) that does not exist is a
// real 404; one that does is the app's own page, `noindex` (`appEntityPages.ts`).
for (const kind of ['lists', 'events'] as const satisfies readonly AppEntityKind[]) {
  router.get(
    namedRoutePattern(new RegExp(`^/${kind}/([^/]+)/?$`), `/${kind}/:id`),
    webShellRateLimiter,
    async (req: Request, res: Response, next) => {
      const id = req.params[0];
      if (!isApexHost(req) || APP_ENTITY_STATIC_SEGMENTS[kind].has(id)) {
        next();
        return;
      }
      warmShell(req);
      try {
        if (await appEntityExists(kind, id)) {
          next();
          return;
        }
        const noun = kind === 'lists' ? 'List' : 'Event';
        await serveShell(
          res,
          noindexPage(
            `${config.web.origin}${req.path}`,
            `${noun} not found`,
            `This ${noun.toLowerCase()} is unavailable on Mention.`,
          ),
          404,
        );
      } catch (error) {
        logger.warn('[webShell] App entity page resolution failed', {
          path: req.path,
          ...describeShellFailure(error),
        });
        await serveUnavailable(req, res);
      }
    },
  );
}

// Job: `/jobs/<slug or id>`. The page carries the job's `JobPosting`
// (`services/webshell/jobPage.ts`); every other `/jobs/…` path is the app's own.
router.get(
  namedRoutePattern(/^\/jobs\/([^/]+)\/?$/, '/jobs/:idOrSlug'),
  webShellRateLimiter,
  async (req: Request, res: Response, next) => {
    if (!isApexHost(req)) {
      next();
      return;
    }
    warmShell(req);
    try {
      const og = await loadJobPageOg(req.params[0]);
      if (!og) {
        next();
        return;
      }
      await serveShell(res, og);
    } catch (error) {
      logger.warn('[webShell] Job page resolution failed', {
        path: req.path,
        ...describeShellFailure(error),
      });
      res.setHeader('Retry-After', '60');
      await serveShell(
        res,
        noindexPage(
          `${config.web.origin}${req.path}`,
          'Mention is temporarily unavailable',
          'Please try again shortly.',
        ),
        503,
      );
    }
  },
);

export default router;
