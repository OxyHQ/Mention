/**
 * The SEO sitemaps: `/sitemap.xml` and its children — static pages, profiles,
 * communities (retired with `/c/*`, now empty), posts, hashtags and Mention's own videos
 * (`/sitemaps/videos.xml`, Google's video extension, listing watch pages).
 *
 * ## Built off the request path (#1160)
 *
 * Each child sitemap used to be built on demand by its own query, and every one
 * of those queries read the whole eligible half of `posts` to keep one bucket in
 * 64: in Performance Insights the profile query cost ~30 s and the post query
 * ~18 s per call. Entries went stale after six hours on each task separately, so
 * a crawler walking the index rebuilt up to 128 of them per window per task —
 * ~50 profile builds an hour, 70% of Mention's database load, each holding a
 * request-pool connection for half a minute.
 *
 * Now {@link buildAllSitemaps} writes every child sitemap to Redis, followed by
 * the catalog. It runs as its own scheduled one-shot task
 * (`scripts/buildSitemaps.ts`), never on a task serving requests. Requests only
 * READ that cache: no crawler, however many URLs it asks for, can make this
 * service query the database for a sitemap.
 *
 * ## Whose pages are listed
 *
 * Mention's own: the profiles, posts, videos and starter packs of accounts that
 * live here. A remote account's pages stay indexable and are reached by links;
 * of them only a bounded few thousand are listed, in one child sitemap
 * (`remote-00-0.xml`, {@link buildRemoteSitemaps}): the accounts with the most
 * followers among those with public, substantial posts, and their best posts,
 * through every check a remote page's own robots reads. Never the millions the
 * index once listed. Hashtag pages are Mention's, and count every indexable post,
 * a remote one included. An account whose Ethos is below zero is not listed, nor
 * are its posts, videos or starter packs: they are listed through the profile
 * sitemap's author set (`ethosStanding.ts`). Nor is an internal test account
 * (`internalAccounts.ts`): the same author set leaves it out of every sitemap, and
 * IndexNow never hears of it.
 *
 * ## Which hashtags
 *
 * A hashtag is listed once {@link SITEMAP_HASHTAG_MIN_POSTS} eligible posts of the last
 * {@link SITEMAP_HASHTAG_WINDOW_DAYS} days carry it, from at least
 * {@link SITEMAP_HASHTAG_MIN_AUTHORS} different accounts, plus the
 * {@link SITEMAP_CORE_HASHTAGS} whatever their count (`selectSitemapHashtags`); the tags the
 * homepage links are ranked over those that qualify, so each one is listed. A page left out keeps being served, and keeps its robots.
 *
 * ## Two cadences
 *
 * Mention's own pages are a few thousand rows and are rebuilt when the catalog is
 * older than {@link SITEMAP_REFRESH_MS}. The hashtags need a walk of the whole
 * `posts` table and are rebuilt when older than
 * {@link HASHTAG_SITEMAP_REFRESH_MS}, in short keyset statements that hold no
 * transaction open between them.
 *
 * A child sitemap that is not in the catalog is 410, never a build; an empty
 * cache (a fresh deployment, a flushed Redis) is 503 with a Retry-After until
 * the leader's first build lands.
 */

import {
  type Column,
  type SQL,
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  max,
  not,
  or,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { qualified } from '@oxy.so/db';
import { normalizeUserIdentity, type User } from '@oxy.so/core';
import { promisify } from 'node:util';
import { gzip, gunzip } from 'node:zlib';
import { getDb, getPostgresClient } from '../../db/postgres';
import {
  type FederatedVisibilityOptOuts,
  federatedSearchOptOutExists,
  findFederatedVisibilityOptOuts,
} from '../../db/federation/actorRepository';
import { federatedActorFields, federatedActors } from '../../db/schema/federation';
import { posts } from '../../db/schema/posts';
import { postGeoRestrictions } from '../../db/schema/moderationDirectives';
import { starterPackMembers, starterPacks } from '../../db/schema/lists';
import { STARTER_PACK_MIN_INDEXED_MEMBERS } from './starterPackPage';
import { userSettings } from '../../db/schema/userProfile';
import { discoverySafeSql } from '../../mtn/feed/feedSafety';
import { config } from '../../config';
import { createCache } from '../../utils/cache';
import { getServiceOxyClient } from '../../utils/oxyHelpers';
import { resolveMediaRef } from '../../utils/mediaResolver';
import { normalizeHashtag } from '../../utils/textProcessing';
import { logger } from '../../utils/logger';
import { indexNowPostUrl, isIndexNowEnabled, queueIndexNow } from './indexNow';
import { canonicalProfilePath, cutAtWord, isFederatedProfile } from './webShellRenderer';
import { embedUrl, videoPagePath } from './videoPage';
import { isCountryLimited } from '../watch/filmAvailability';
import {
  type CatalogEntry,
  filmPageUrl,
  publishedCatalog,
  toCatalogFilmDetail,
} from '../watch/filmCatalog';
import { type CatalogFilmDetail, CLIPS_MIN_HEIGHT_TO_WIDTH } from '@mention/shared-types';
import { toReaderText } from '@mention/shared-types/textEntities';
import { HOME_PAGE_VARIANTS, isMentionOrigin } from '@mention/shared-types/seo';
import { isAdultHashtag } from '../moderation/contentClassification/adultLexicon';
import {
  RECENT_POST_SAMPLE,
  isAdultAccount,
  isAdultAccountShare,
  isAdultHashtagShare,
  isAdultPost,
  isThinRemotePost,
  isThinRemoteProfile,
  replyCount,
  searchPostOfRow,
  type SearchPostRow,
} from './indexability';
import { loadOriginReplies, loadPostTexts } from './postSearchText';
import { readRemoteSitemapSeeds, type RemoteSitemapSeeds } from './remoteSitemapSeeds';
import { storedAccount } from './recentPostSample';
import { hasNegativeEthos, negativeEthosAmong } from '../accounts/ethosStanding';
import { isInternalTestHandle } from './internalAccounts';

/** Safely below Google's 50,000-URL and 50 MB limits. */
export const SITEMAP_URL_LIMIT = 40_000;
/**
 * A child sitemap's name is `<kind>-<bucket>-<page>.xml`. The bucket is always
 * `00`, Mention's own pages: `01` listed remote accounts', and its names answer
 * 410 like any other retired child. Posts add the month they were published in
 * (`posts-00-<month>-<page>.xml`, {@link postPeriod}), so a month's child
 * sitemaps change only when one of its own posts does, never by a shift of every
 * later page (the 2026-12-11 audit: 147 shards renumbered on every build).
 */
export const NATIVE_SITEMAP_BUCKET = 0;
const DAY_MS = 24 * 60 * 60 * 1000;
/** A hashtag is listed once this many eligible posts of the window carry it... */
export const SITEMAP_HASHTAG_MIN_POSTS = 5;
/** ...from at least this many different accounts... */
export const SITEMAP_HASHTAG_MIN_AUTHORS = 3;
/** ...published within this many days. */
export const SITEMAP_HASHTAG_WINDOW_DAYS = 180;
const SITEMAP_HASHTAG_WINDOW_MS = SITEMAP_HASHTAG_WINDOW_DAYS * DAY_MS;
/**
 * The topics Mention is about, listed whatever the count while their page is
 * indexable (`normalizeHashtag` spelling).
 */
export const SITEMAP_CORE_HASHTAGS: readonly string[] = [
  'fediverse',
  'activitypub',
  'bluesky',
  'mastodon',
];
/** The hashtags explore and the homepage link, and the window their authors are counted in. */
const TOP_HASHTAG_COUNT = 20;
const TOP_HASHTAG_WINDOW_MS = 7 * DAY_MS;
/** The pages listed whatever the database holds. */
const STATIC_SITEMAP_PATH = '/sitemaps/static.xml';
/** Mention's own videos, one child sitemap (Google reads 50,000 videos in one). */
export const VIDEO_SITEMAP_PATH = '/sitemaps/videos.xml';
export const STATIC_PAGES = [
  '/explore',
  // Mention Watch and its tabs (`watchPages.ts`), each its own indexed page.
  '/watch',
  '/watch/films',
  '/watch/documentaries',
  '/watch/series',
  '/watch/videos',
  '/watch/clips',
] as const;
/** Google reads at most 1,000 images per URL; a post has a handful. */
const SITEMAP_IMAGES_PER_URL = 20;
const OXY_BULK_BATCH_SIZE = 100;
const OXY_BULK_CONCURRENCY = 2;
/**
 * Unchanged from the on-demand builder, deliberately: every child sitemap keeps
 * the key and the value shape it had, so the entries already in Redis keep
 * serving across the deploy that introduces the job, until its first build
 * replaces them.
 */
const SITEMAP_CACHE_PREFIX = 'seo:sitemap:v5:';
const CATALOG_KEY = `${SITEMAP_CACHE_PREFIX}catalog`;
/**
 * Bumped when what may be listed changes: a catalog built under another one is
 * due at once, hashtags included, while it keeps serving until then.
 */
export const SITEMAP_POLICY = 16;
/** How old the catalog may get before the leader rebuilds Mention's own pages. */
export const SITEMAP_REFRESH_MS = 6 * 60 * 60 * 1000;
/** How old the hashtags may get before every post is walked again. */
export const HASHTAG_SITEMAP_REFRESH_MS = 24 * 60 * 60 * 1000;
/**
 * Kept for days, so a run of failed builds (Oxy down, a deploy storm) keeps
 * serving the last good sitemaps rather than 503s.
 */
const SITEMAP_TTL_SECONDS = 7 * 24 * 60 * 60;
/** Rows fetched per round trip while streaming Mention's own post sitemap. */
const POST_STREAM_BATCH = 5_000;
/** Posts per keyset statement of the walk over every post. */
export const POST_WALK_BATCH = 20_000;
/** Actor rows per keyset statement while reading the remote authors hashtags count. */
export const REMOTE_AUTHOR_PAGE_SIZE = 5_000;

/**
 * `staleAfterMs` is set only to keep the stored `{ value, cachedAt }` envelope,
 * which is the shape the entries already in Redis have; nothing here uses
 * `getOrCompute`, so it decides nothing else.
 */
const sitemapCache = createCache({
  name: 'seoSitemapCache',
  ttlSeconds: SITEMAP_TTL_SECONDS,
  staleAfterMs: SITEMAP_REFRESH_MS,
});
/** What IndexNow was told of the static pages: kept a year, not the sitemaps' week. */
const indexNowState = createCache({ name: 'seoIndexNowState', ttlSeconds: 400 * 24 * 60 * 60 });
const INDEXNOW_STATIC_KEY = 'seo:indexnow:v2:static';
/**
 * The static pages' copy: bump it when one of them changes, so the next build
 * tells IndexNow. A page added to the list, or a film changed, needs no bump.
 */
const STATIC_PAGES_REVISION = '2026-12-14.2';
const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

interface CompressedXml {
  encoding: 'gzip-base64-v1';
  data: string;
}

export interface SitemapShard {
  bucket: number;
  page: number;
  /** The month its posts were published in (`2026-12`); none for the other kinds. */
  period?: string;
}

export const SITEMAP_KINDS = [
  'profiles',
  'communities',
  'posts',
  'hashtags',
  'starter-packs',
  'remote',
] as const;
export type SitemapKind = (typeof SITEMAP_KINDS)[number];

interface SitemapUrl {
  loc: string;
  lastModified?: Date | string;
  /** State `lastModified` as a date alone: a third of the stored bytes. */
  dayPrecision?: boolean;
  /** Absolute image URLs on the page (Google's image sitemap extension). */
  images?: string[];
}

/** A child sitemap as the catalog lists it. */
export interface SitemapCatalogShard extends SitemapShard {
  /** The newest `lastmod` among its URLs: the index's `<lastmod>` for it. */
  lastmod?: string;
}

export interface SitemapCatalog {
  profiles: SitemapCatalogShard[];
  posts: SitemapCatalogShard[];
  /** Absent, like `hashtags`, on a catalog an earlier release wrote. */
  communities?: SitemapCatalogShard[];
  hashtags?: SitemapCatalogShard[];
  /** Mention's own starter packs (`starterPackPage.ts`); absent on an earlier release's catalog. */
  'starter-packs'?: SitemapCatalogShard[];
  /** The bounded remote shard ({@link buildRemoteSitemaps}); absent on an earlier release's catalog. */
  remote?: SitemapCatalogShard[];
  /** The video sitemap, when the build listed any video; absent on an earlier release's catalog. */
  videos?: { lastmod?: string };
  /** The hashtags the most accounts posted under lately, for the homepage. */
  topHashtags?: string[];
  /**
   * When the build that wrote this catalog finished. Absent on a catalog left
   * by the on-demand builder, which the job therefore treats as due.
   */
  builtAt?: string;
  /** When the hashtags were last counted. */
  hashtagsBuiltAt?: string;
  /** The {@link SITEMAP_POLICY} it was built under. */
  policy?: number;
}

/**
 * What an account's privacy choices allow its public pages: a local account's
 * Mention settings, and a federated account's own opt-outs at its origin
 * (`findFederatedVisibilityOptOuts`). One policy for both, so every reader —
 * the web shell's robots, its post replies, the sitemaps — decides the same way.
 */
export interface MentionProfileSeoPolicy {
  /**
   * The profile renders for anyone, signed out included. False for a private
   * profile and for a federated account that hides from signed-out readers.
   */
  visible: boolean;
  /**
   * Search engines may index it. False when the account opted out
   * (`privacy.searchEngineIndexing`, or its origin's `discoverable` /
   * `indexable`), whenever it is not `visible`, and while its Ethos is below
   * zero (`ethosNegative`).
   */
  indexable: boolean;
  /**
   * The account's Ethos is below zero (`ethosStanding.ts`): its pages are served
   * `noindex` with an `X-Robots-Tag` header, and the sitemaps leave it out. Always
   * false while Ethos scoring is off, and for a federated account, which has none.
   */
  ethosNegative: boolean;
  /**
   * One of Mention's internal test accounts (`internalAccounts.ts`): `indexable` is false, its
   * pages are served `noindex,follow` with an `X-Robots-Tag` header, and no sitemap or IndexNow
   * submission lists it. Decided by the handle alone, so only where the caller names it.
   */
  internal: boolean;
}

/**
 * An account's publishing policy, read fresh. An account with no settings row
 * has never changed a default, and one with no federated actor row has no
 * origin to opt out at: public and indexable.
 */
export async function mentionProfileSeoPolicy(
  oxyUserId: string | undefined,
  options: { federated?: boolean; handle?: string | null } = {},
): Promise<MentionProfileSeoPolicy> {
  const internal = isInternalTestHandle(options.handle);
  if (!oxyUserId) {
    return {
      visible: true,
      indexable: !options.federated && !internal,
      ethosNegative: false,
      internal,
    };
  }
  const [[settings], federated, ethosNegative] = await Promise.all([
    getDb()
      .select({
        visibility: userSettings.privacyProfileVisibility,
        searchEngineIndexing: userSettings.privacySearchEngineIndexing,
      })
      .from(userSettings)
      .where(eq(userSettings.oxyUserId, oxyUserId))
      .limit(1),
    findFederatedVisibilityOptOuts([oxyUserId]).then((optOuts) => optOuts.get(oxyUserId)),
    // Ethos is an Oxy account's; a federated account has none to read.
    options.federated ? false : hasNegativeEthos(oxyUserId),
  ]);
  const visible = (!settings || settings.visibility === 'public') && !federated?.requiresSignIn;
  return {
    visible,
    indexable:
      visible &&
      (!settings || settings.searchEngineIndexing) &&
      originAllowsIndexing(Boolean(options.federated), federated) &&
      !ethosNegative &&
      !internal,
    ethosNegative,
    internal,
  };
}

/**
 * Whether an account's origin lets search engines index its Mention page — the
 * ONE rule the profile page's robots and the profile sitemap share.
 *
 * A local account has no origin to opt out at. A federated account needs an
 * actor row Mention holds (without one, nothing says what the origin allows),
 * and none of its rows may opt out (`federatedSearchOptOutSql`: hidden from
 * signed-out readers, not `discoverable`, `indexable: false`, or an
 * ActivityPub actor Mention has not read since it records `indexable`).
 */
export function originAllowsIndexing(
  federated: boolean,
  optOuts: FederatedVisibilityOptOuts | undefined,
): boolean {
  if (!optOuts) return !federated;
  return !optOuts.requiresSignIn && !optOuts.searchOptOut;
}

/**
 * Whether any post Mention would list in its sitemap carries this hashtag —
 * the difference between a hashtag page worth indexing and an empty one. Not
 * whether the tag or its posts are adult: `indexability.ts` answers that.
 * `tag` is already normalized (`normalizeHashtag`), the form posts store.
 */
export async function hashtagHasListablePosts(tag: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ id: posts.id })
    .from(posts)
    .leftJoin(userSettings, eq(userSettings.oxyUserId, posts.oxyUserId))
    .where(and(indexablePost(), sql`${posts.hashtags} @> array[${tag}]::text[]`))
    .limit(1);
  return Boolean(row);
}

/**
 * A post whose AUTHOR may be listed: public and published, by an author who has not opted out of
 * discovery. A profile is listed because of this alone: a content warning gates one post's page,
 * never the profile, so an author whose every post has a warning still has an indexable profile.
 */
function publicSeoAuthorPost(): ReturnType<typeof and> {
  return and(
    eq(posts.visibility, 'public'),
    eq(posts.status, 'published'),
    discoverySafeSql(),
    isNotNull(posts.oxyUserId),
    or(
      isNull(userSettings.privacyProfileVisibility),
      eq(userSettings.privacyProfileVisibility, 'public'),
    ),
    // An author who opted out of search engines lists neither their posts nor,
    // since profiles are derived from these posts, their profile.
    or(
      isNull(userSettings.privacySearchEngineIndexing),
      eq(userSettings.privacySearchEngineIndexing, true),
    ),
    // The same choice made at a federated author's origin.
    not(federatedSearchOptOutExists(posts.oxyUserId)),
  );
}

/**
 * Mention's OWN post: neither an activity id nor an actor URI, the boundary
 * nodeinfo counts by (`posts_local_kind_idx` is partial on exactly this, with
 * public and published, so the sitemap reads walk that index). A local post's
 * own content warning also lives on the federation columns.
 */
function localPost(): ReturnType<typeof and> {
  return and(isNull(posts.federationActorUri), isNull(posts.federationActivityId));
}

/**
 * An author who is one of Mention's OWN accounts: one with no actor row.
 * `federated_actors` is where this database records that an account lives on
 * another server, whatever its handle looks like.
 */
function localAuthor(): SQL {
  return sql`not exists (select 1 from ${federatedActors}
    where ${qualified(federatedActors.oxyUserId)} = ${qualified(posts.oxyUserId)})`;
}

/** No content warning: a post behind one is served `noindex,nofollow` and not listed. */
function noContentWarning(): ReturnType<typeof or> {
  return or(isNull(posts.federationSpoilerText), sql`trim(${posts.federationSpoilerText}) = ''`);
}

/**
 * No `geo_restrict` directive in force on the post. Its page differs by the reader's country, so
 * nothing shared (a sitemap, a page's reply list, a prerendered list, IndexNow) may carry it.
 */
function noGeoRestriction(): SQL {
  return sql`not exists (select 1 from ${postGeoRestrictions}
    where ${qualified(postGeoRestrictions.postId)} = ${qualified(posts.id)}
      and ${qualified(postGeoRestrictions.liftedAt)} is null)`;
}

/**
 * A post that may be listed: an author's post (above) that is not behind a content warning and not
 * restricted in any country.
 */
function publicSeoPost(): ReturnType<typeof and> {
  return and(publicSeoAuthorPost(), noContentWarning(), noGeoRestriction());
}

/**
 * A post whose own page is indexed, over `posts` left-joined to
 * `userSettings`: {@link publicSeoPost}, not a boost (its page repeats the
 * original and is `noindex`), and — for a remote account's post — an actor row
 * that says what the origin allows ({@link originAllowsIndexing}).
 */
export function indexablePost(): ReturnType<typeof and> {
  return and(
    publicSeoPost(),
    isNull(posts.repostOf),
    or(
      localPost(),
      sql`exists (select 1 from ${federatedActors}
        where ${qualified(federatedActors.oxyUserId)} = ${qualified(posts.oxyUserId)})`,
    ),
  );
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function isoDate(value: Date | string | undefined): string | undefined {
  if (!value) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

export function renderUrlSet(urls: SitemapUrl[]): string {
  if (urls.length > SITEMAP_URL_LIMIT) throw new Error('Sitemap URL limit exceeded');
  const withImages = urls.some((url) => url.images?.length);
  const entries = urls
    .map(({ loc, lastModified, dayPrecision, images }) => {
      const iso = isoDate(lastModified);
      const lastmod = dayPrecision ? iso?.slice(0, 10) : iso;
      const imageTags = (images ?? [])
        .slice(0, SITEMAP_IMAGES_PER_URL)
        .map((image) => `<image:image><image:loc>${xmlEscape(image)}</image:loc></image:image>`)
        .join('');
      return `<url><loc>${xmlEscape(loc)}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}${imageTags}</url>`;
    })
    .join('');
  const namespaces =
    'xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"' +
    (withImages ? ' xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"' : '');
  return `<?xml version="1.0" encoding="UTF-8"?><urlset ${namespaces}>${entries}</urlset>`;
}

/** The newest `lastmod` among some URLs, as the index states it for their child sitemap. */
function newestLastmod(urls: readonly SitemapUrl[]): string | undefined {
  let newest: string | undefined;
  for (const url of urls) {
    const lastmod = isoDate(url.lastModified);
    if (lastmod && (!newest || lastmod > newest)) newest = lastmod;
  }
  return newest;
}

export function shardPath(kind: SitemapKind, shard: SitemapShard): string {
  const bucket = shard.bucket.toString(16).padStart(2, '0');
  return `/sitemaps/${kind}-${bucket}${shard.period ? `-${shard.period}` : ''}-${shard.page}.xml`;
}

/** A period as a child sitemap's name writes it: a month, or a day (remote posts', retired: 410). */
export const SITEMAP_PERIOD = /^\d{4}-\d{2}(?:-\d{2})?$/;

/**
 * The period a post's child sitemap is named by: the UTC month it was published
 * (`created_at`), or none for a post with no valid date.
 */
export function postPeriod(
  publishedAt: Date | string | number | null | undefined,
): string | undefined {
  if (publishedAt === null || publishedAt === undefined || publishedAt === '') return undefined;
  const at = new Date(publishedAt);
  if (Number.isNaN(at.getTime()) || at.getTime() <= 0) return undefined;
  return at.toISOString().slice(0, 7);
}

/** `posts` in the order their child sitemaps are written: by period, then by id. */
function byPeriodThenId<T extends { id: string }>(
  posts: T[],
  periodOf: (post: T) => string | undefined,
): T[] {
  const keyed = posts.map((post) => ({ post, period: periodOf(post) ?? '' }));
  keyed.sort((a, b) =>
    a.period === b.period ? (a.post.id < b.post.id ? -1 : 1) : a.period < b.period ? -1 : 1,
  );
  return keyed.map(({ post }) => post);
}

export function renderSitemapIndex(catalog: SitemapCatalog): string {
  const entries: { path: string; lastmod?: string }[] = [
    { path: STATIC_SITEMAP_PATH },
    ...SITEMAP_KINDS.flatMap((kind) =>
      (catalog[kind] ?? []).map((shard) => ({
        path: shardPath(kind, shard),
        lastmod: shard.lastmod,
      })),
    ),
    ...(catalog.videos ? [{ path: VIDEO_SITEMAP_PATH, lastmod: catalog.videos.lastmod }] : []),
  ];
  if (entries.length > 50_000) throw new Error('Sitemap index limit exceeded');
  const body = entries
    .map(({ path, lastmod: newest }) => {
      const lastmod = isoDate(newest);
      return `<sitemap><loc>${xmlEscape(`${config.web.origin}${path}`)}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}</sitemap>`;
    })
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${body}</sitemapindex>`;
}

/** One watch page in the video sitemap: its video, as Google's video extension states one. */
export interface SitemapVideo {
  loc: string;
  lastModified?: Date | string;
  title: string;
  description: string;
  thumbnail: string;
  content: string;
  /** The embeddable player; a catalog film has none (its page is its player). */
  player?: string;
  durationSec?: number;
  publishedAt?: Date | string;
  /** Whether SafeSearch may show it; absent: Google's default (yes). */
  familyFriendly?: boolean;
}

/** What an author wrote, as XML text: escaped, without the characters XML 1.0 forbids. */
function xmlText(value: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: these are exactly the characters removed.
  return xmlEscape(value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, ''));
}

/** Google's limits on a video's title and description. */
const VIDEO_TITLE_LENGTH = 100;
const VIDEO_DESCRIPTION_LENGTH = 2048;

export function renderVideoUrlSet(videos: readonly SitemapVideo[]): string {
  if (videos.length > SITEMAP_URL_LIMIT) throw new Error('Sitemap URL limit exceeded');
  const entries = videos
    .map((video) => {
      const lastmod = isoDate(video.lastModified);
      const published = isoDate(video.publishedAt);
      const duration =
        video.durationSec && video.durationSec > 0
          ? Math.min(28_800, Math.max(1, Math.round(video.durationSec)))
          : undefined;
      return (
        `<url><loc>${xmlEscape(video.loc)}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}` +
        '<video:video>' +
        `<video:thumbnail_loc>${xmlEscape(video.thumbnail)}</video:thumbnail_loc>` +
        `<video:title>${xmlText(video.title)}</video:title>` +
        `<video:description>${xmlText(video.description)}</video:description>` +
        `<video:content_loc>${xmlEscape(video.content)}</video:content_loc>` +
        (video.player ? `<video:player_loc>${xmlEscape(video.player)}</video:player_loc>` : '') +
        (duration ? `<video:duration>${duration}</video:duration>` : '') +
        (published ? `<video:publication_date>${published}</video:publication_date>` : '') +
        (video.familyFriendly === undefined
          ? ''
          : `<video:family_friendly>${video.familyFriendly ? 'yes' : 'no'}</video:family_friendly>`) +
        '</video:video></url>'
      );
    })
    .join('');
  return (
    '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" ' +
    `xmlns:video="http://www.google.com/schemas/sitemap-video/1.1">${entries}</urlset>`
  );
}

const VIDEO_SITEMAP_KEY = `${SITEMAP_CACHE_PREFIX}videos`;
const WATCH_LISTS_KEY = `${SITEMAP_CACHE_PREFIX}watch-lists`;

/** One video a Watch page lists: its page, its words and its picture. */
export interface WatchPageVideo {
  url: string;
  name: string;
  image: string;
}

/** What Watch's Videos and Clips pages list: the newest of the video sitemap's wide videos and clips. */
export interface WatchPageLists {
  videos: WatchPageVideo[];
  clips: WatchPageVideo[];
}

/** How many videos each list keeps. */
const WATCH_LIST_LENGTH = 30;

/**
 * The newest wide videos and clips of the videos the sitemap lists (`videos` in id order, so
 * time order): the same vetting (listable authors, indexable, never adult), read again by no page.
 */
export function watchPageListsOf(videos: readonly SitemapVideo[]): WatchPageLists {
  const newest = [...videos].reverse();
  const pick = (segment: string): WatchPageVideo[] =>
    newest
      .filter((video) => new URL(video.loc).pathname.startsWith(`/${segment}/`))
      .slice(0, WATCH_LIST_LENGTH)
      .map((video) => ({ url: video.loc, name: video.title, image: video.thumbnail }));
  return { videos: pick('watch'), clips: pick('clips') };
}

async function writeWatchPageLists(videos: readonly SitemapVideo[]): Promise<void> {
  await sitemapCache.set(WATCH_LISTS_KEY, watchPageListsOf(videos));
}

/** Watch's lists from the last sitemap build; empty before one. Never a request-time read of posts. */
export async function readWatchPageLists(): Promise<WatchPageLists> {
  return (await sitemapCache.get<WatchPageLists>(WATCH_LISTS_KEY)) ?? { videos: [], clips: [] };
}

/**
 * The video sitemap, from the cache. `absent` when the last build listed no
 * video (the route answers 410, like a retired shard).
 */
export async function videoSitemap(): Promise<SitemapShardLookup> {
  const catalog = await readSitemapCatalog();
  if (!catalog) throw new SitemapNotReadyError();
  if (!catalog.videos) return { status: 'absent' };
  const cached = await sitemapCache.get<CompressedXml>(VIDEO_SITEMAP_KEY);
  if (!cached) throw new SitemapNotReadyError();
  if (cached.encoding !== 'gzip-base64-v1') {
    throw new Error('Sitemap cache entry has an unexpected encoding');
  }
  const xml = (await gunzipAsync(Buffer.from(cached.data, 'base64'))).toString('utf8');
  return { status: 'ok', xml, builtAt: catalog.builtAt };
}

/**
 * The child sitemap of the pages that exist whatever the posts hold: home, explore, Watch and its tabs, and each catalog
 * film's page (`/watch/<id>`) that is published and shown everywhere (a film limited to some
 * countries is in no sitemap: the document is the same for every reader).
 */
export async function staticSitemap(): Promise<string> {
  return renderUrlSet(await staticSitemapUrls());
}

/** The page of each film shown worldwide, as the static sitemap lists them: a film shown in some countries only is in no sitemap. */
export function filmSitemapUrls(entries: readonly CatalogEntry[]): SitemapUrl[] {
  return entries
    .filter((entry) => !isCountryLimited(entry.film.allowedCountries))
    .map((entry) => ({ loc: filmPageUrl(entry.film.postId), lastModified: entry.film.updatedAt }));
}

async function staticSitemapUrls(): Promise<SitemapUrl[]> {
  const films = filmSitemapUrls(await publishedCatalog());
  // The homepage in each language it is served in; another deployment's is one page.
  const home = isMentionOrigin(config.web.origin)
    ? HOME_PAGE_VARIANTS.map((variant) => variant.path)
    : ['/'];
  return [
    ...[...home, ...STATIC_PAGES].map((path) => ({ loc: `${config.web.origin}${path}` })),
    ...films,
  ];
}

/**
 * Queue for IndexNow the static pages that are new or changed since it was last
 * told. Never throws and never fails the build. Returns how many were queued.
 */
async function queueChangedStaticPages(): Promise<number | undefined> {
  if (!isIndexNowEnabled()) return undefined;
  try {
    const current: Record<string, string> = {};
    for (const url of await staticSitemapUrls()) {
      current[url.loc] = isoDate(url.lastModified) ?? STATIC_PAGES_REVISION;
    }
    const told = await indexNowState.get<Record<string, string>>(INDEXNOW_STATIC_KEY);
    const changed = Object.keys(current).filter((url) => told?.[url] !== current[url]);
    if (changed.length === 0 || !(await queueIndexNow(changed))) return 0;
    await indexNowState.set(INDEXNOW_STATIC_KEY, current);
    return changed.length;
  } catch (error) {
    logger.warn('[seoSitemap] could not queue the static pages for IndexNow', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
    return undefined;
  }
}

/** A connection or an open transaction: what a read before a delete runs on. */
type Executor = Pick<ReturnType<typeof getDb>, 'select'>;

/**
 * Of these posts, Mention's own whose page a sitemap may list by what the post
 * itself is and says. Whether its author is listed is {@link listedProfiles}.
 */
async function listedPostRows(
  ids: readonly string[],
  executor: Executor,
): Promise<{ id: string; oxyUserId: string | null }[]> {
  if (ids.length === 0) return [];
  const rows = await executor
    .select({
      id: posts.id,
      oxyUserId: posts.oxyUserId,
      hashtags: posts.hashtags,
      classificationSensitive: posts.classificationSensitive,
      metadataIsSensitive: posts.metadataIsSensitive,
      federationSensitive: posts.federationSensitive,
      federationSpoilerText: posts.federationSpoilerText,
      contentTitle: posts.contentTitle,
      contentArticleTitle: posts.contentArticleTitle,
    })
    .from(posts)
    .leftJoin(userSettings, eq(userSettings.oxyUserId, posts.oxyUserId))
    .where(and(inArray(posts.id, [...ids]), indexablePost(), localPost(), localAuthor()));
  const texts = await loadPostTexts(
    rows.map((row) => row.id),
    executor,
  );
  return rows.filter((row) => !isAdultPost(searchPostOfRow(row, texts.get(row.id))));
}

/**
 * Of these accounts, those a profile sitemap lists, with their profile URL:
 * a listed post, local on Oxy's word too, not adult, not below zero in Ethos
 * and not an internal test account.
 */
async function listedProfiles(oxyUserIds: readonly string[]): Promise<Map<string, string>> {
  const posted: string[] = [];
  for (const oxyUserId of new Set(oxyUserIds)) {
    const [row] = await getDb()
      .select({ id: posts.id })
      .from(posts)
      .leftJoin(userSettings, eq(userSettings.oxyUserId, posts.oxyUserId))
      .where(and(eq(posts.oxyUserId, oxyUserId), publicSeoAuthorPost(), localPost(), localAuthor()))
      .limit(1);
    if (row) posted.push(oxyUserId);
  }
  const listed = new Map<string, string>();
  const users = await bulkUsers(posted);
  const negative = await negativeEthosAmong(users.map((user) => user.id));
  for (const user of users) {
    if (
      !user.username ||
      isFederatedProfile(user) ||
      negative.has(user.id) ||
      isInternalTestHandle(user.username) ||
      (await isAdultSitemapAccount(user))
    ) {
      continue;
    }
    listed.set(user.id, `${config.web.origin}${canonicalProfilePath(user)}`);
  }
  return listed;
}

/** The URLs, for IndexNow, of those of these posts whose pages are listed. */
export async function listedPostUrls(ids: readonly string[]): Promise<string[]> {
  const rows = await listedPostRows(ids, getDb());
  const authors = await listedProfiles(
    rows.flatMap((row) => (row.oxyUserId ? [row.oxyUserId] : [])),
  );
  return rows
    .filter((row) => row.oxyUserId && authors.has(row.oxyUserId))
    .map((row) => indexNowPostUrl(row.id));
}

/** The profile URLs, for IndexNow, of those of these accounts that are listed. */
export async function listedProfileUrls(oxyUserIds: readonly string[]): Promise<string[]> {
  return [...(await listedProfiles(oxyUserIds)).values()];
}

/**
 * The page URLs of posts about to be deleted, read while the rows are still
 * there; by the post alone, since an erased author can no longer be asked
 * about. Empty where IndexNow is off.
 */
export async function removedPostUrls(
  ids: readonly string[],
  executor: Executor = getDb(),
): Promise<string[]> {
  if (!isIndexNowEnabled()) return [];
  const rows = await listedPostRows(ids, executor);
  // An internal account's page is in no submission, its removal included. Decided by the
  // handle, which only Oxy knows: an author Oxy no longer returns (erased) is not one.
  const internal = await internalAuthorsAmong(rows.flatMap((row) => row.oxyUserId ?? []));
  return rows
    .filter((row) => !row.oxyUserId || !internal.has(row.oxyUserId))
    .map((row) => indexNowPostUrl(row.id));
}

/**
 * Which of these accounts are internal test accounts (`internalAccounts.ts`). When Oxy cannot be
 * asked, every one counts as internal: a removal notice IndexNow does not get is recrawled
 * anyway, while an internal account's URL in a submission is the one thing this must not do.
 */
async function internalAuthorsAmong(oxyUserIds: readonly string[]): Promise<Set<string>> {
  if (oxyUserIds.length === 0) return new Set();
  try {
    const users = await bulkUsers([...oxyUserIds]);
    return new Set(
      users.filter((user) => isInternalTestHandle(user.username)).map((user) => user.id),
    );
  } catch (error) {
    logger.warn('[seoSitemap] could not tell internal accounts from the rest for IndexNow', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
    return new Set(oxyUserIds);
  }
}

/**
 * {@link listedProfileUrls} of an account about to lose its content. Never
 * throws: a deletion does not wait on IndexNow. Empty where it is off.
 */
export async function removedProfileUrls(oxyUserId: string): Promise<string[]> {
  if (!isIndexNowEnabled()) return [];
  try {
    return await listedProfileUrls([oxyUserId]);
  } catch (error) {
    logger.warn('[seoSitemap] could not read a removed profile for IndexNow', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
    return [];
  }
}

function shardKey(kind: SitemapKind, shard: SitemapShard): string {
  const period = shard.period ? `${shard.period}:` : '';
  return `${SITEMAP_CACHE_PREFIX}${kind}:${shard.bucket}:${period}${shard.page}`;
}

/**
 * Resolve users through Oxy's bulk endpoint in bounded batches. Deliberately NOT
 * `getUsersByIds`: that SDK method logs and swallows a failed chunk, which here
 * meant a 429 storm produced silently truncated sitemaps AND kept firing every
 * remaining batch into the exhausted budget. The first failed batch stops the
 * whole resolution and fails the build.
 *
 * Oxy's bulk endpoint applies the same archived/restricted discoverability
 * predicate as its public username route and returns only the public DTO, so a
 * user it omits is one that must not be listed.
 */
export async function bulkUsers(ids: string[]): Promise<User[]> {
  const unique = Array.from(new Set(ids));
  const batches = Array.from(
    { length: Math.ceil(unique.length / OXY_BULK_BATCH_SIZE) },
    (_, index) => unique.slice(index * OXY_BULK_BATCH_SIZE, (index + 1) * OXY_BULK_BATCH_SIZE),
  );
  const resolved: User[][] = Array.from({ length: batches.length });
  let nextBatch = 0;
  let failed = false;
  const workers = Array.from(
    { length: Math.min(OXY_BULK_CONCURRENCY, batches.length) },
    async () => {
      while (!failed && nextBatch < batches.length) {
        const index = nextBatch++;
        try {
          const users = await getServiceOxyClient().serviceRequest<User[]>(
            'POST',
            '/users/by-ids',
            { ids: batches[index] },
          );
          resolved[index] = Array.isArray(users)
            ? users.map((user) => normalizeUserIdentity(user))
            : [];
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    },
  );
  await Promise.all(workers);
  return resolved.flat();
}

// ---------------------------------------------------------------------------
// Serving: cache reads only
// ---------------------------------------------------------------------------

/** No build has landed in this cache yet; answer 503 and let the crawler retry. */
export class SitemapNotReadyError extends Error {
  constructor() {
    super('No sitemap has been built yet');
    this.name = 'SitemapNotReadyError';
  }
}

export type SitemapShardLookup =
  { status: 'ok'; xml: string; builtAt?: string } | { status: 'absent' };

export async function readSitemapCatalog(): Promise<SitemapCatalog | undefined> {
  return sitemapCache.get<SitemapCatalog>(CATALOG_KEY);
}

/** The root index, from the cached catalog. */
export async function sitemapIndex(): Promise<{ xml: string; builtAt?: string }> {
  const catalog = await readSitemapCatalog();
  if (!catalog) throw new SitemapNotReadyError();
  return { xml: renderSitemapIndex(catalog), builtAt: catalog.builtAt };
}

function inCatalog(catalog: SitemapCatalog, kind: SitemapKind, shard: SitemapShard): boolean {
  return (catalog[kind] ?? []).some(
    (entry) =>
      entry.bucket === shard.bucket &&
      entry.page === shard.page &&
      (entry.period ?? undefined) === (shard.period ?? undefined),
  );
}

/**
 * One child sitemap, from the cache. A shard the catalog does not list is
 * `absent`: retired (an earlier build's bucket or page) or never one. The route
 * answers it 410, cheaply, never with a query.
 */
export async function sitemapShard(
  kind: SitemapKind,
  shard: SitemapShard,
): Promise<SitemapShardLookup> {
  const catalog = await readSitemapCatalog();
  if (!catalog) throw new SitemapNotReadyError();
  if (!inCatalog(catalog, kind, shard)) return { status: 'absent' };
  const cached = await sitemapCache.get<CompressedXml>(shardKey(kind, shard));
  if (!cached) throw new SitemapNotReadyError();
  if (cached.encoding !== 'gzip-base64-v1') {
    throw new Error('Sitemap cache entry has an unexpected encoding');
  }
  const xml = (await gunzipAsync(Buffer.from(cached.data, 'base64'))).toString('utf8');
  return { status: 'ok', xml, builtAt: catalog.builtAt };
}

// ---------------------------------------------------------------------------
// Building: the leader's job
// ---------------------------------------------------------------------------

/** One child sitemap's XML, compressed as the cache stores it. */
async function compressShard(urls: SitemapUrl[]): Promise<CompressedXml> {
  return {
    encoding: 'gzip-base64-v1',
    data: (await gzipAsync(renderUrlSet(urls))).toString('base64'),
  };
}

/**
 * One sitemap's pages as they fill: each is compressed and written as soon as it
 * holds {@link SITEMAP_URL_LIMIT} URLs, so no more than one page of URLs is held,
 * however many there are.
 *
 * A URL added with a period (a post's, {@link postPeriod}) goes to that period's
 * pages, numbered from 0 per period: a page holds one period's URLs, and a new
 * period starts a page. URLs come in id order, so a period's run is one run (a
 * period met again, the legacy ids after the UUIDs, continues its numbering).
 */
function sitemapWriter(kind: SitemapKind, bucket: number) {
  const shards: SitemapCatalogShard[] = [];
  const pages = new Map<string, number>();
  let urls: SitemapUrl[] = [];
  let current: string | undefined;
  const flush = async (): Promise<void> => {
    if (urls.length === 0) return;
    const page = pages.get(current ?? '') ?? 0;
    pages.set(current ?? '', page + 1);
    const shard: SitemapShard = current ? { bucket, page, period: current } : { bucket, page };
    await sitemapCache.set(shardKey(kind, shard), await compressShard(urls));
    const lastmod = newestLastmod(urls);
    shards.push(lastmod ? { ...shard, lastmod } : shard);
    urls = [];
  };
  return {
    async add(url: SitemapUrl, period?: string): Promise<void> {
      if (period !== current) {
        await flush();
        current = period;
      }
      urls.push(url);
      if (urls.length === SITEMAP_URL_LIMIT) await flush();
    },
    async finish(): Promise<SitemapCatalogShard[]> {
      await flush();
      return shards;
    },
  };
}

interface ProfileRow {
  oxyUserId: string | null;
  lastModified: Date | string | null;
}

/**
 * Mention's own profiles, from ONE grouped read of the eligible LOCAL posts
 * resolved through Oxy. Every profile, a publication (a former channel) included,
 * lives at `/@<handle>` and is listed here; the `communities` list that held the
 * retired `/c/<handle>` pages stays empty, so its old shards answer gone. Returns the pages written and the local authors
 * Oxy resolved as publicly listable and who are not adult accounts, which is
 * exactly the author set the local post sitemap may list.
 */
/** What an account's Oxy profile says about itself. */
function profileSaysAdult(user: User): boolean {
  return isAdultAccount({
    name: user.name?.displayName,
    bio: user.bio || user.description,
    links: user.links,
    handles: [user.username],
  });
}

/** The same verdict the account's pages give. */
async function isAdultSitemapAccount(user: User): Promise<boolean> {
  return profileSaysAdult(user) || (await storedAccount(user.id)).adult;
}

async function buildProfileSitemaps(): Promise<{
  profiles: SitemapCatalogShard[];
  communities: SitemapCatalogShard[];
  listable: Set<string>;
  authors: number;
}> {
  const rows: ProfileRow[] = await getDb()
    // A profile page shows its newest posts, so it changed when one was published.
    .select({ oxyUserId: posts.oxyUserId, lastModified: max(posts.createdAt) })
    .from(posts)
    .leftJoin(userSettings, eq(userSettings.oxyUserId, posts.oxyUserId))
    .where(and(publicSeoAuthorPost(), localPost(), localAuthor()))
    .groupBy(posts.oxyUserId)
    .orderBy(asc(posts.oxyUserId));

  const ids = rows.flatMap((row) => (row.oxyUserId ? [row.oxyUserId] : []));
  const users = await bulkUsers(ids);
  if (ids.length > 0 && users.length === 0) {
    throw new Error('Oxy returned no users for a non-empty author set');
  }
  // Oxy's own word on where the account lives, beside the query's. An internal test account
  // (`internalAccounts.ts`) is left out here, so it is in no author set below: no post, video,
  // starter pack or hashtag count of it is listed either.
  const userById = new Map(
    users
      .filter(
        (user) =>
          user.username && !isFederatedProfile(user) && !isInternalTestHandle(user.username),
      )
      .map((user) => [user.id, user]),
  );

  // One read for every author, off the request path. An account below zero in Ethos is
  // not listed, so neither are its posts, videos or starter packs: each is listed by
  // this set. Nobody is below zero while Ethos scoring is off (`ethosStanding.ts`).
  const negative = await negativeEthosAmong(userById.keys());

  const profiles = sitemapWriter('profiles', NATIVE_SITEMAP_BUCKET);
  const listable = new Set<string>();
  for (const row of rows) {
    const user = row.oxyUserId ? userById.get(row.oxyUserId) : undefined;
    if (!user || !row.oxyUserId) continue;
    if (negative.has(row.oxyUserId) || (await isAdultSitemapAccount(user))) continue;
    listable.add(row.oxyUserId);
    await profiles.add({
      loc: `${config.web.origin}${canonicalProfilePath(user)}`,
      lastModified: newestLastmod([
        { loc: '', lastModified: user.updatedAt ?? undefined },
        { loc: '', lastModified: row.lastModified ?? undefined },
      ]),
    });
  }
  return {
    profiles: await profiles.finish(),
    communities: [],
    listable,
    authors: ids.length,
  };
}

interface PostStreamRow {
  id: string;
  oxy_user_id: string | null;
  /** When the page's content last changed: its creation, or its last edit. */
  modified_at: Date | string | null;
  /** When the post was published. */
  created_at: Date | string | null;
  /** The post's image media ids, in order (withheld ones excluded). */
  image_refs: string[] | null;
  /**
   * The video the post's canonical video page plays (withheld ones excluded):
   * its first one that is not tall (`wide`, the watch page), else its first tall
   * one (the reel); null when it has none.
   */
  video: { ref: string; duration: number | null; wide: boolean } | null;
  hashtags: string[] | null;
  content_title: string | null;
  content_article_title: string | null;
}

/**
 * When a post's page last changed. `updated_at` moves on every like and counter
 * write (and a 2026-10-20 backfill stamped most rows), so it is not that; Google
 * ignores a sitemap's lastmod once it proves inaccurate.
 */
function postModifiedAt() {
  return sql<string>`case when ${posts.isEdited} then ${posts.updatedAt} else ${posts.createdAt} end`.as(
    'modified_at',
  );
}

/** A post's image media as absolute URLs, the way its page renders them. */
function sitemapImageUrls(refs: readonly string[] | null): string[] | undefined {
  const urls = (refs ?? [])
    .map((ref) => resolveMediaRef(ref).url)
    .filter((url) => /^https?:\/\//i.test(url));
  return urls.length ? urls : undefined;
}

/** A post's page. */
function postLoc(id: string): string {
  return `${config.web.origin}/p/${encodeURIComponent(id)}`;
}

/**
 * Mention's own post sitemap, from ONE streamed read in id order.
 *
 * The cache is written only after the read's transaction has ended: writing
 * inside the cursor callback held the connection, its snapshot and its sorted
 * result open across rounds of Redis I/O, which the database counts as
 * `ClientRead` time on a connection nobody else can use. Mention's own posts are
 * few enough to hold their URLs until then.
 */
async function buildPostSitemaps(
  listable: Set<string>,
): Promise<{ pages: SitemapCatalogShard[]; rows: number; videos?: { lastmod?: string } }> {
  const query = getDb()
    .select({
      id: posts.id,
      oxyUserId: posts.oxyUserId,
      modifiedAt: postModifiedAt(),
      createdAt: posts.createdAt,
      imageRefs: sql<
        string[] | null
      >`(select array_agg(pm.media_id order by pm.position) from post_media pm where pm.post_id = ${posts.id} and pm.type = 'image' and pm.withheld is null)`.as(
        'image_refs',
      ),
      video: sql<{
        ref: string;
        duration: number | null;
        wide: boolean;
      } | null>`(select json_build_object('ref', pm.media_id, 'duration', pm.duration_sec, 'wide', ${WIDE_VIDEO}) from post_media pm where pm.post_id = ${posts.id} and pm.type = 'video' and pm.withheld is null order by ${WIDE_VIDEO} desc, pm.position limit 1)`.as(
        'video',
      ),
      hashtags: posts.hashtags,
      contentTitle: posts.contentTitle,
      contentArticleTitle: posts.contentArticleTitle,
    })
    .from(posts)
    .leftJoin(userSettings, eq(userSettings.oxyUserId, posts.oxyUserId))
    // A boost's page repeats its original and is `noindex`; the original is
    // the URL to list.
    .where(and(publicSeoPost(), localPost(), localAuthor(), isNull(posts.repostOf)))
    .orderBy(asc(posts.id))
    .toSQL();

  const candidates: PostStreamRow[] = [];
  let rows = 0;
  const consume = (batch: PostStreamRow[]): void => {
    for (const row of batch) {
      rows += 1;
      if (row.oxy_user_id && listable.has(row.oxy_user_id)) candidates.push(row);
    }
  };

  await getPostgresClient().begin('read only', async (tx) => {
    // A cursor tells the planner only the first rows matter (`cursor_tuple_fraction`
    // defaults to 0.1), which prices an ordered index walk over a sort. Every row
    // is read here, so plan for all of them.
    await tx.unsafe('set local cursor_tuple_fraction = 1');
    // postgres.js (3.4.x) awaits the callback for every FULL batch, but calls it
    // WITHOUT awaiting for the final partial one (`CommandComplete` in its
    // connection.js). The consumer is synchronous, so every row is in `urls` by
    // the time the cursor resolves.
    await tx
      .unsafe<PostStreamRow[]>(query.sql, query.params as never[])
      .cursor(POST_STREAM_BATCH, consume);
  });

  const writer = sitemapWriter('posts', NATIVE_SITEMAP_BUCKET);
  const videos: SitemapVideo[] = [];
  // Written month by month (`postPeriod`), each month's posts in id order.
  const ordered = byPeriodThenId(candidates, (row) => postPeriod(row.created_at));
  for (let start = 0; start < ordered.length; start += POST_STREAM_BATCH) {
    const batch = ordered.slice(start, start + POST_STREAM_BATCH);
    const texts = await loadPostTexts(batch.map((row) => row.id));
    for (const row of batch) {
      // The flags are the query's; what the post says is read here.
      const post = searchPostOfRow(
        {
          hashtags: row.hashtags,
          contentTitle: row.content_title,
          contentArticleTitle: row.content_article_title,
        },
        texts.get(row.id),
      );
      if (isAdultPost(post)) continue;
      const images = sitemapImageUrls(row.image_refs);
      await writer.add(
        {
          loc: postLoc(row.id),
          lastModified: row.modified_at ?? undefined,
          ...(images ? { images } : {}),
        },
        postPeriod(row.created_at),
      );
      const video = row.video
        ? sitemapVideo(row, texts.get(row.id)?.bodies[0] ?? undefined)
        : undefined;
      if (video) videos.push(video);
    }
  }
  // The newest wide videos and clips, as Watch's Videos and Clips pages list them.
  await writeWatchPageLists(videos);
  // Mention Watch's catalog films (docs/film-catalog.md), each at its one page, newest last so
  // the cap never drops them.
  videos.push(...(await catalogSitemapVideos()));
  return { pages: await writer.finish(), rows, videos: await writeVideoSitemap(videos) };
}

/** The narrowest thumbnail Google is given for a film: its large-thumbnail size. */
const FILM_THUMBNAIL_MIN_WIDTH = 1280;

/**
 * The image a film's sitemap entry shows: its landscape card or backdrop at full size, the first
 * at least {@link FILM_THUMBNAIL_MIN_WIDTH} wide (their stored width; an unknown width does not
 * qualify), else the first present, else the poster or the feature's own frame. Always the
 * original file, never a card rendition.
 */
export function filmSitemapThumbnail(film: CatalogFilmDetail): string | undefined {
  const landscape = [film.cardLandscape, film.backdrop];
  const large = landscape.find((image) => (image?.width ?? 0) >= FILM_THUMBNAIL_MIN_WIDTH);
  return (large ?? landscape.find(Boolean) ?? film.poster)?.url ?? film.video.posterUrl;
}

/**
 * The catalog's published films as the video sitemap lists them: the page `/watch/<id>`, its
 * thumbnail ({@link filmSitemapThumbnail}), the HLS stream as the content, whether it is
 * family friendly from its age rating and content (an adults-only or graphic film is not). No
 * `player_loc`: a film has no embeddable player, and Google refuses one equal to the page.
 *
 * Only the films shown worldwide. A sitemap is one document for every reader and names the
 * stream, the thumbnail and the words of each title, so a film shown in some countries only is
 * left out of it entirely (as of `staticSitemap`): Google's `restriction` would only ask the
 * crawler not to show it, after the file had already been named to everyone.
 */
export async function catalogSitemapVideos(): Promise<SitemapVideo[]> {
  return sitemapVideosOf(await publishedCatalog());
}

/** {@link catalogSitemapVideos} of the films given. */
export function sitemapVideosOf(entries: readonly CatalogEntry[]): SitemapVideo[] {
  return entries.flatMap((entry): SitemapVideo[] => {
    if (isCountryLimited(entry.film.allowedCountries)) return [];
    const film = toCatalogFilmDetail(entry, 'en');
    const thumbnail = film ? filmSitemapThumbnail(film) : undefined;
    if (!film || !thumbnail || !/^https?:\/\//i.test(film.video.url)) return [];
    return [
      {
        loc: film.url,
        lastModified: entry.film.updatedAt,
        title: cutAtWord(film.title, VIDEO_TITLE_LENGTH),
        description: cutAtWord(film.synopsis, VIDEO_DESCRIPTION_LENGTH),
        thumbnail,
        content: film.video.url,
        durationSec: film.video.durationSec ?? film.runtimeMinutes * 60,
        publishedAt: entry.post.createdAt,
        familyFriendly: !film.sensitiveContent && film.ageRating !== '18',
      },
    ];
  });
}

/**
 * Mention's own starter packs whose page is indexed (`starterPackPage.ts`): a
 * local pack (one mirrored from another network is that network's page) naming at
 * least {@link STARTER_PACK_MIN_INDEXED_MEMBERS} accounts, whose owner is a
 * listable local author (`listable`: public on Mention and Oxy, not opted out, not
 * adult). The page also counts only the members Oxy still resolves, so a pack this
 * lists can still read thin there; a pack whose owner never posted is left out
 * here and indexed there. One grouped read; packs are few.
 */
async function buildStarterPackSitemaps(listable: Set<string>): Promise<SitemapCatalogShard[]> {
  const rows = await getDb()
    .select({
      id: starterPacks.id,
      owner: starterPacks.ownerOxyUserId,
      updatedAt: starterPacks.updatedAt,
    })
    .from(starterPacks)
    .innerJoin(starterPackMembers, eq(starterPackMembers.packId, starterPacks.id))
    .where(isNull(starterPacks.sourceNetwork))
    .groupBy(starterPacks.id)
    .having(sql`count(*) >= ${STARTER_PACK_MIN_INDEXED_MEMBERS}`)
    .orderBy(asc(starterPacks.id));
  const writer = sitemapWriter('starter-packs', NATIVE_SITEMAP_BUCKET);
  for (const row of rows) {
    if (!listable.has(row.owner)) continue;
    await writer.add({
      loc: `${config.web.origin}/starter-packs/${encodeURIComponent(row.id)}`,
      lastModified: row.updatedAt ?? undefined,
    });
  }
  return writer.finish();
}

/**
 * A video the watch page plays, as it picks one (`isClipsVideo`, negated): less
 * than {@link CLIPS_MIN_HEIGHT_TO_WIDTH} as tall as it is wide by its stored
 * ratio or size, or labelled landscape or square when neither is known. A
 * tall-only post's video is listed at its reel (`canonicalVideoKind`).
 */
const WIDE_VIDEO = sql.raw(
  `(case when pm.aspect_ratio > 0 then 1.0 / pm.aspect_ratio < ${CLIPS_MIN_HEIGHT_TO_WIDTH} when pm.width > 0 and pm.height > 0 then pm.height::float8 / pm.width < ${CLIPS_MIN_HEIGHT_TO_WIDTH} else coalesce(pm.orientation in ('landscape', 'square'), false) end)`,
);

/** A post's video as the video sitemap lists it, or nothing when it has no playable file. */
function sitemapVideo(row: PostStreamRow, body: string | undefined): SitemapVideo | undefined {
  if (!row.video) return undefined;
  const media = resolveMediaRef(row.video.ref);
  const thumbnail = media.posterUrl || media.thumbUrl;
  if (!/^https?:\/\//i.test(media.url) || !thumbnail) return undefined;
  const brand = config.deployment?.branding.name ?? 'Mention';
  const text = toReaderText(body ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return {
    loc: `${config.web.origin}${videoPagePath(row.video.wide ? 'watch' : 'clips', row.id)}`,
    lastModified: row.modified_at ?? undefined,
    title: text ? cutAtWord(text, VIDEO_TITLE_LENGTH) : `Video on ${brand}`,
    description: text ? cutAtWord(text, VIDEO_DESCRIPTION_LENGTH) : `A video on ${brand}.`,
    thumbnail,
    content: media.url,
    player: embedUrl(row.id),
    ...(row.video.duration ? { durationSec: row.video.duration } : {}),
    ...(row.created_at ? { publishedAt: row.created_at } : {}),
  };
}

/**
 * Write the video sitemap: the newest {@link SITEMAP_URL_LIMIT} videos (rows
 * arrive in id order, and ids are time-ordered). Undefined when there are none.
 */
async function writeVideoSitemap(
  videos: SitemapVideo[],
): Promise<{ lastmod?: string } | undefined> {
  if (videos.length === 0) return undefined;
  const listed = videos.slice(-SITEMAP_URL_LIMIT);
  await sitemapCache.set(VIDEO_SITEMAP_KEY, {
    encoding: 'gzip-base64-v1',
    data: (await gzipAsync(renderVideoUrlSet(listed))).toString('base64'),
  } satisfies CompressedXml);
  const lastmod = newestLastmod(listed);
  return lastmod ? { lastmod } : {};
}

/** A remote account's Oxy handle as `federated_actors.network_acct` caches it: `user@host`. */
const REMOTE_HANDLE_RE = /^[^@\s/]+@[^@\s/]+$/;

/** One remote actor whose account's pages are indexable. */
interface RemoteAuthorRow {
  /** The actor row's id: the keyset cursor. */
  id: string;
  oxyUserId: string;
  /** Oxy's handle for the account (`network_acct`). */
  handle: string | null;
  /** The actor's preferred username, bio, and its profile fields' values joined. */
  username: string;
  bio: string | null;
  fields: string | null;
}

/**
 * Whether an actor row belongs to an account whose pages may be indexed: linked to an
 * Oxy account, not gone, no origin row opting out of search engines and no Mention
 * setting hiding it. The rule a remote page's robots read
 * ({@link originAllowsIndexing}'s SQL half), over an aliased `federated_actors`: the
 * opt-out test is a subquery over that table, correlated on this row's account.
 */
function indexableRemoteActor(actor: { oxyUserId: Column; suspended: Column }): SQL | undefined {
  return and(
    isNotNull(actor.oxyUserId),
    eq(actor.suspended, false),
    not(federatedSearchOptOutExists(actor.oxyUserId)),
    sql`not exists (select 1 from ${userSettings}
      where ${userSettings.oxyUserId} = ${actor.oxyUserId}
        and (${userSettings.privacyProfileVisibility} <> 'public'
          or ${userSettings.privacySearchEngineIndexing} = false))`,
  );
}

/**
 * One keyset page of the remote accounts whose pages may be indexed, after
 * `afterId` in id order. A row comes back for every actor in the page that is
 * linked to an Oxy account, not gone, and whose account no origin row opts out
 * of search engines ({@link originAllowsIndexing}'s SQL half,
 * `federatedSearchOptOutExists`) and no Mention setting hides — the rule their
 * pages' robots read.
 */
async function readRemoteAuthorPage(afterId: string | null): Promise<RemoteAuthorRow[]> {
  const actor = alias(federatedActors, 'listed_actor');
  // `qualified()`: drizzle prints the columns of a single-table select's fields
  // WITHOUT their table, which in a correlated subquery binds them to the inner one.
  const fields = sql<
    string | null
  >`(select string_agg(${qualified(federatedActorFields.value)}, ' ')
    from ${federatedActorFields}
    where ${qualified(federatedActorFields.actorId)} = ${qualified(actor.id)})`;
  return getDb()
    .select({
      id: actor.id,
      oxyUserId: sql<string>`${actor.oxyUserId}`,
      handle: actor.networkAcct,
      username: actor.username,
      bio: actor.summary,
      fields,
    })
    .from(actor)
    .where(and(afterId === null ? undefined : gt(actor.id, afterId), indexableRemoteActor(actor)))
    .orderBy(asc(actor.id))
    .limit(REMOTE_AUTHOR_PAGE_SIZE);
}

/** A remote account whose posts' hashtags may count. */
interface RemoteAuthor {
  oxyUserId: string;
  /** Its handle, bio or profile fields say it is adult: nothing of it counts. */
  saysAdult: boolean;
}

/**
 * Every remote account with indexable pages, read page by page. One account may
 * have several actor rows (two transports of one person); what any of its rows
 * says counts.
 */
async function readRemoteAuthors(): Promise<Map<string, RemoteAuthor>> {
  const authors = new Map<string, RemoteAuthor>();
  let afterId: string | null = null;
  for (;;) {
    const page: RemoteAuthorRow[] = await readRemoteAuthorPage(afterId);
    for (const row of page) {
      if (!row.handle || !REMOTE_HANDLE_RE.test(row.handle)) continue;
      const saysAdult = isAdultAccount({
        bio: row.bio,
        links: [row.fields],
        handles: [row.handle, row.username],
      });
      const held = authors.get(row.oxyUserId);
      if (held) held.saysAdult ||= saysAdult;
      else authors.set(row.oxyUserId, { oxyUserId: row.oxyUserId, saysAdult });
    }
    if (page.length < REMOTE_AUTHOR_PAGE_SIZE) break;
    afterId = page[page.length - 1].id;
  }
  return authors;
}

// ---------------------------------------------------------------------------
// The bounded remote shard
// ---------------------------------------------------------------------------

/**
 * How many URLs the remote shard lists, at most, profiles and posts together. A few
 * thousand: the accounts and posts that carry the most search value, never the
 * millions of remote pages the index listed until 2026-12-13. The walk reads only what
 * it lists, so the bound is also the build's cost.
 */
export const REMOTE_SITEMAP_URL_CAP = 6_000;
/** Of those, at most this many are profiles; the rest are their posts. */
export const REMOTE_SITEMAP_MAX_PROFILES = 2_000;
/** A profile brings at most this many of its best posts. */
export const REMOTE_SITEMAP_POSTS_PER_PROFILE = 3;
/** A ranked account needs this many indexable posts of its own here: one post is not a body of work. */
export const REMOTE_SITEMAP_MIN_POSTS = 3;
/** A ranked account needs this many followers at its origin (the count its origin reports). */
export const REMOTE_SITEMAP_MIN_FOLLOWERS = 25;
/** How many of an account's best posts are read to find {@link REMOTE_SITEMAP_POSTS_PER_PROFILE} that pass. */
const REMOTE_POST_POOL = 8;
/** Accounts, and ids, per statement. */
const REMOTE_ID_BATCH = 500;
/** Authors whose posts are read before the words of those posts are. */
const REMOTE_POST_AUTHOR_BATCH = 25;
/** The accounts read for each profile slot: some fail a check. */
const REMOTE_CANDIDATES_PER_PROFILE = 3;

/** How much the remote shard lists; the caps above, a parameter only so a test can make them small. */
export interface RemoteSitemapLimits {
  urlCap: number;
  maxProfiles: number;
  postsPerProfile: number;
}

export const REMOTE_SITEMAP_LIMITS: RemoteSitemapLimits = {
  urlCap: REMOTE_SITEMAP_URL_CAP,
  maxProfiles: REMOTE_SITEMAP_MAX_PROFILES,
  postsPerProfile: REMOTE_SITEMAP_POSTS_PER_PROFILE,
};

/** A remote account a listing may name, and why it is asked about. */
interface RemoteCandidate {
  oxyUserId: string;
  /** Named by the seed list: asked about before any other, and exempt from the follower and post floors only. */
  seeded: boolean;
}

/** `user@host` in SQL, the form Oxy's handle for a remote account takes. */
const REMOTE_HANDLE_SQL = '^[^@[:space:]/]+@[^@[:space:]/]+$';

function chunksOf<T>(items: readonly T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  );
}

/**
 * The remote accounts with the most followers whose pages may be indexed
 * ({@link indexableRemoteActor}), best first: one row per account, the higher of its
 * actor rows' counts. Followers are the origin's own count, the only measure of an
 * account's reach Mention holds that no one here can inflate.
 */
async function readRankedRemoteAccounts(limit: number): Promise<string[]> {
  const actor = alias(federatedActors, 'listed_actor');
  const rows = await getDb()
    .select({
      oxyUserId: sql<string>`${actor.oxyUserId}`,
      followers: sql<number>`max(${actor.followersCount})`,
    })
    .from(actor)
    .where(
      and(
        indexableRemoteActor(actor),
        gte(actor.followersCount, REMOTE_SITEMAP_MIN_FOLLOWERS),
        sql`${actor.networkAcct} ~ ${REMOTE_HANDLE_SQL}`,
      ),
    )
    .groupBy(actor.oxyUserId)
    .orderBy(desc(sql`max(${actor.followersCount})`), asc(actor.oxyUserId))
    .limit(limit);
  return rows.map((row) => row.oxyUserId);
}

/** The accounts whose pages may be indexed among those the seed list names, by handle or by post. */
async function readSeededRemoteAccounts(seeds: RemoteSitemapSeeds): Promise<string[]> {
  const actor = alias(federatedActors, 'listed_actor');
  const found = new Set<string>();
  const read = async (where: SQL): Promise<void> => {
    const rows = await getDb()
      .select({ oxyUserId: sql<string>`${actor.oxyUserId}` })
      .from(actor)
      .where(and(indexableRemoteActor(actor), where));
    for (const row of rows) found.add(row.oxyUserId);
  };
  for (const handles of chunksOf(seeds.handles, REMOTE_ID_BATCH)) {
    await read(inArray(sql<string>`lower(${actor.networkAcct})`, handles));
  }
  for (const ids of chunksOf(seeds.postIds, REMOTE_ID_BATCH)) {
    const authors = await getDb()
      .select({ oxyUserId: posts.oxyUserId })
      .from(posts)
      .where(and(inArray(posts.id, ids), isNotNull(posts.oxyUserId)));
    const owners = [...new Set(authors.flatMap((row) => (row.oxyUserId ? [row.oxyUserId] : [])))];
    if (owners.length > 0) await read(inArray(actor.oxyUserId, owners));
  }
  return [...found];
}

/** What an account's indexable posts say about it. */
interface RemotePostStats {
  count: number;
  /** When its newest indexable post's page last changed. */
  lastModified: string | null;
}

/** How many indexable posts each of these accounts has, and when the newest changed. */
async function readRemotePostStats(ids: readonly string[]): Promise<Map<string, RemotePostStats>> {
  const stats = new Map<string, RemotePostStats>();
  for (const batch of chunksOf(ids, REMOTE_ID_BATCH)) {
    const rows = await getDb()
      .select({
        oxyUserId: posts.oxyUserId,
        count: sql<number>`count(*)::int`,
        lastModified: sql<
          string | null
        >`max(case when ${posts.isEdited} then ${posts.updatedAt} else ${posts.createdAt} end)`,
      })
      .from(posts)
      .leftJoin(userSettings, eq(userSettings.oxyUserId, posts.oxyUserId))
      .where(and(inArray(posts.oxyUserId, batch), indexablePost()))
      .groupBy(posts.oxyUserId);
    for (const row of rows) {
      if (row.oxyUserId)
        stats.set(row.oxyUserId, { count: row.count, lastModified: row.lastModified });
    }
  }
  return stats;
}

/**
 * Whether a remote account's page is one to list, by what the page's own robots
 * read (`profileContent` in `routes/webShell.routes.ts`): not adult by what it or
 * its origin says or what it posted lately, and not thin (a bio, or a few posts).
 */
async function remoteAccountIsWorthListing(user: User): Promise<boolean> {
  if (profileSaysAdult(user)) return false;
  const stored = await storedAccount(user.id);
  return (
    !stored.adult && !isThinRemoteProfile(user.bio || user.description || stored.bio, stored.posts)
  );
}

/** A remote account that may be listed: its Oxy profile, and what its page is built from. */
interface ListableRemoteAccount {
  user: User;
  seeded: boolean;
  stats: RemotePostStats;
}

/**
 * The accounts among `candidates`, in their order, that a listing may name, up to
 * `limit`. Every one passes every check a remote page's robots read and the local
 * sitemap applies: an actor row that lets search engines index it and no setting
 * hides (already in the candidates), Oxy's public gate (an archived or restricted
 * account is not returned), a remote profile (Oxy's word as well as the actor
 * row's), not adult, not thin, and an Ethos of zero or more. An account that is
 * not seeded also needs {@link REMOTE_SITEMAP_MIN_POSTS} indexable posts.
 */
async function listableRemoteAccounts(
  candidates: readonly RemoteCandidate[],
  limit: number,
): Promise<ListableRemoteAccount[]> {
  const ids = candidates.map((candidate) => candidate.oxyUserId);
  const stats = await readRemotePostStats(ids);
  const withPosts = candidates.filter(({ oxyUserId, seeded }) => {
    const count = stats.get(oxyUserId)?.count ?? 0;
    return seeded ? count > 0 : count >= REMOTE_SITEMAP_MIN_POSTS;
  });
  const users = await bulkUsers(withPosts.map((candidate) => candidate.oxyUserId));
  if (withPosts.length > 0 && users.length === 0) {
    throw new Error('Oxy returned no users for a non-empty remote author set');
  }
  const userById = new Map(users.map((user) => [user.id, user]));

  const chosen: ListableRemoteAccount[] = [];
  for (const { oxyUserId, seeded } of withPosts) {
    if (chosen.length >= limit) break;
    const user = userById.get(oxyUserId);
    const accountStats = stats.get(oxyUserId);
    if (!user?.username || !accountStats || !isFederatedProfile(user)) continue;
    if (!(await remoteAccountIsWorthListing(user))) continue;
    chosen.push({ user, seeded, stats: accountStats });
  }
  // One read for the whole set, off the request path: an account below zero in Ethos
  // is not listed. Nobody is while scoring is off, and a federated account has none
  // to read (`mentionProfileSeoPolicy`), so this is the guard, not the rule.
  const negative = await negativeEthosAmong(chosen.map(({ user }) => user.id));
  return chosen.filter(({ user }) => !negative.has(user.id));
}

/** A post the remote shard may list, beside the words and reply count its page judges thinness by. */
interface RemotePostRow extends SearchPostRow {
  id: string;
  oxyUserId: string | null;
  modifiedAt: string;
  commentsCount: number;
}

/** The posts a page could list, best first, of one author: indexable ones, most engaged then newest. */
async function readRemotePostsOf(oxyUserId: string, limit: number): Promise<RemotePostRow[]> {
  return getDb()
    .select({
      id: posts.id,
      oxyUserId: posts.oxyUserId,
      modifiedAt: postModifiedAt(),
      commentsCount: posts.statsCommentsCount,
      hashtags: posts.hashtags,
      classificationSensitive: posts.classificationSensitive,
      metadataIsSensitive: posts.metadataIsSensitive,
      federationSensitive: posts.federationSensitive,
      federationSpoilerText: posts.federationSpoilerText,
      contentTitle: posts.contentTitle,
      contentArticleTitle: posts.contentArticleTitle,
    })
    .from(posts)
    .leftJoin(userSettings, eq(userSettings.oxyUserId, posts.oxyUserId))
    .where(and(eq(posts.oxyUserId, oxyUserId), indexablePost()))
    .orderBy(
      desc(
        sql`${posts.statsLikesCount} + ${posts.statsRepostsCount} + ${posts.statsCommentsCount}`,
      ),
      desc(posts.createdAt),
      asc(posts.id),
    )
    .limit(limit);
}

/** The named posts that are indexable, with the same row shape. */
async function readSeededRemotePosts(ids: readonly string[]): Promise<RemotePostRow[]> {
  const rows: RemotePostRow[] = [];
  for (const batch of chunksOf(ids, REMOTE_ID_BATCH)) {
    rows.push(
      ...(await getDb()
        .select({
          id: posts.id,
          oxyUserId: posts.oxyUserId,
          modifiedAt: postModifiedAt(),
          commentsCount: posts.statsCommentsCount,
          hashtags: posts.hashtags,
          classificationSensitive: posts.classificationSensitive,
          metadataIsSensitive: posts.metadataIsSensitive,
          federationSensitive: posts.federationSensitive,
          federationSpoilerText: posts.federationSpoilerText,
          contentTitle: posts.contentTitle,
          contentArticleTitle: posts.contentArticleTitle,
        })
        .from(posts)
        .leftJoin(userSettings, eq(userSettings.oxyUserId, posts.oxyUserId))
        .where(and(inArray(posts.id, batch), indexablePost()))),
    );
  }
  return rows;
}

/**
 * The rows among these whose own page is worth listing by what it says: not adult
 * or sensitive and not thin (no media, no replies, a few words), the verdicts the
 * post page's robots give.
 */
async function worthListingPosts(rows: readonly RemotePostRow[]): Promise<RemotePostRow[]> {
  const ids = rows.map((row) => row.id);
  const [texts, originReplies] = await Promise.all([loadPostTexts(ids), loadOriginReplies(ids)]);
  return rows.filter((row) => {
    const post = searchPostOfRow(row, texts.get(row.id));
    return (
      !isAdultPost(post) &&
      !isThinRemotePost(post, replyCount(row.commentsCount, originReplies.get(row.id)))
    );
  });
}

export interface RemoteSitemapBuild {
  pages: SitemapCatalogShard[];
  profiles: number;
  posts: number;
}

/**
 * The remote shard: a bounded list of the remote profiles and posts that carry the
 * most search value, built offline with the rest of the sitemaps and never on a
 * request.
 *
 * Who is considered: the accounts the seed list names (`remoteSitemapSeeds.ts`),
 * then three times as many remote accounts as there are slots, those with the most
 * followers at their origin. Which are listed: those that pass every check
 * ({@link listableRemoteAccounts}), seeded or not, the first
 * {@link REMOTE_SITEMAP_MAX_PROFILES} of them. Their posts follow: the seed list's
 * own posts, then each listed account's {@link REMOTE_SITEMAP_POSTS_PER_PROFILE} most
 * engaged (likes, boosts, replies) that are indexable and neither adult, sensitive
 * nor thin, in the accounts' order, until {@link REMOTE_SITEMAP_URL_CAP} URLs
 * are named. A post is listed only with a listed author, so no check is skipped by
 * naming the post. URLs are canonical (`/@user@host`, `/p/<id>`), each with the
 * time its page last changed, never Oxy's or the row's `updated_at`, which every
 * like and every refresh moves.
 */
export async function buildRemoteSitemaps(
  seeds: RemoteSitemapSeeds = { handles: [], postIds: [] },
  limits: RemoteSitemapLimits = REMOTE_SITEMAP_LIMITS,
): Promise<RemoteSitemapBuild> {
  const seeded = await readSeededRemoteAccounts(seeds);
  const seededSet = new Set(seeded);
  const ranked = (
    await readRankedRemoteAccounts(limits.maxProfiles * REMOTE_CANDIDATES_PER_PROFILE)
  ).filter((id) => !seededSet.has(id));
  const accounts = await listableRemoteAccounts(
    [
      ...seeded.map((oxyUserId) => ({ oxyUserId, seeded: true })),
      ...ranked.map((oxyUserId) => ({ oxyUserId, seeded: false })),
    ],
    Math.min(limits.maxProfiles, limits.urlCap),
  );

  const writer = sitemapWriter('remote', NATIVE_SITEMAP_BUCKET);
  const listedAuthors = new Set(accounts.map(({ user }) => user.id));
  let listed = 0;
  for (const { user, stats } of accounts) {
    await writer.add({
      loc: `${config.web.origin}${canonicalProfilePath(user)}`,
      lastModified: stats.lastModified ?? undefined,
    });
    listed += 1;
  }

  const listedPosts = new Set<string>();
  const addPost = async (row: RemotePostRow): Promise<void> => {
    if (listed >= limits.urlCap || listedPosts.has(row.id)) return;
    if (!row.oxyUserId || !listedAuthors.has(row.oxyUserId)) return;
    listedPosts.add(row.id);
    listed += 1;
    await writer.add({ loc: postLoc(row.id), lastModified: row.modifiedAt });
  };
  // The seed list's own posts first: they were asked for by name.
  for (const row of await worthListingPosts(await readSeededRemotePosts(seeds.postIds))) {
    await addPost(row);
  }
  for (const authors of chunksOf(accounts, REMOTE_POST_AUTHOR_BATCH)) {
    if (listed >= limits.urlCap) break;
    const best: RemotePostRow[][] = [];
    for (const { user } of authors) best.push(await readRemotePostsOf(user.id, REMOTE_POST_POOL));
    const worthy = new Set((await worthListingPosts(best.flat())).map((row) => row.id));
    for (const rows of best) {
      for (const row of rows
        .filter((candidate) => worthy.has(candidate.id))
        .slice(0, limits.postsPerProfile)) {
        await addPost(row);
      }
    }
  }
  return { pages: await writer.finish(), profiles: accounts.length, posts: listedPosts.size };
}

/**
 * The newest {@link RECENT_POST_SAMPLE} posts of a hashtag or an account, in one
 * number each — `createdAt * 2`, plus 1 when adult — since the walk holds
 * millions of them.
 */
type RecentSample = number[];

function addToSample(sample: RecentSample, createdAt: number, adult: boolean): void {
  const entry = createdAt * 2 + Number(adult);
  if (sample.length < RECENT_POST_SAMPLE) {
    sample.push(entry);
    return;
  }
  let oldest = 0;
  for (let index = 1; index < sample.length; index += 1) {
    if (sample[index] < sample[oldest]) oldest = index;
  }
  if (entry > sample[oldest]) sample[oldest] = entry;
}

/** How many of a sample's posts are adult. */
function adultIn(sample: RecentSample): number {
  return sample.filter((entry) => entry % 2 === 1).length;
}

/** What the walk learns about one hashtag. */
export interface HashtagTally {
  /** The indexable posts carrying it. */
  posts: number;
  /** Those published within {@link SITEMAP_HASHTAG_WINDOW_DAYS} days. */
  windowPosts: number;
  /**
   * The accounts of those posts, at most {@link SITEMAP_HASHTAG_MIN_AUTHORS} of them: all the
   * listing needs is whether there are enough, and every tag the walk meets holds one.
   */
  windowAuthors?: string[];
  lastModified: string;
  /** The accounts that used it lately: what ranks the homepage's list. */
  recentAuthors?: Set<string>;
  /** Its newest posts, indexable or not. */
  recent: RecentSample;
}

/** One `posts` row as the walk reads it. */
interface WalkRow extends SearchPostRow {
  id: string;
  oxyUserId: string | null;
  local: boolean;
  createdAt: Date | string;
  modifiedAt: string;
}

/** A remote post's hashtags, held until the walk has seen enough of its author. */
interface HeldTags {
  author: string;
  modified: number;
  created: number;
  tags: readonly string[];
}

/**
 * Walk every public post once, by primary key, in short statements: count every
 * indexable post's hashtags, and sample each hashtag's and remote account's
 * newest posts for how many are adult.
 *
 * Who counts was decided per ACCOUNT (`remoteAuthors`, `listableLocal`), so a
 * row is only tested for what is its own: public, published, not a boost, not
 * sensitive, warned or adult (`isAdultPost`). One thing about a remote account
 * is only known once the walk is over — whether it is mostly adult — so its
 * tags are held (numbers, no words) and counted afterwards, without that set of
 * authors.
 */
async function walkHashtags(
  remoteAuthors: ReadonlyMap<string, RemoteAuthor>,
  listableLocal: ReadonlySet<string>,
  now: number,
): Promise<Map<string, HashtagTally>> {
  const hashtags = new Map<string, HashtagTally>();
  const authors = new Map<string, RecentSample>();
  const held: HeldTags[] = [];
  let afterId: string | null = null;
  const isListable = (row: WalkRow): boolean => {
    if (!row.oxyUserId) return false;
    if (row.local) return listableLocal.has(row.oxyUserId);
    return remoteAuthors.get(row.oxyUserId)?.saysAdult === false;
  };
  const countTags = (
    tags: readonly string[],
    author: string,
    modified: number,
    created: number,
  ): void => {
    const lastModified = new Date(modified).toISOString();
    const inWindow = now - created < SITEMAP_HASHTAG_WINDOW_MS;
    for (const tag of tags) {
      const tally = hashtags.get(tag);
      if (!tally) continue;
      tally.posts += 1;
      if (inWindow) {
        tally.windowPosts += 1;
        tally.windowAuthors ??= [];
        if (
          tally.windowAuthors.length < SITEMAP_HASHTAG_MIN_AUTHORS &&
          !tally.windowAuthors.includes(author)
        ) {
          tally.windowAuthors.push(author);
        }
      }
      if (lastModified > tally.lastModified) tally.lastModified = lastModified;
      if (now - modified < TOP_HASHTAG_WINDOW_MS) {
        tally.recentAuthors ??= new Set();
        tally.recentAuthors.add(author);
      }
    }
  };
  for (;;) {
    const page: WalkRow[] = await getDb()
      .select({
        id: posts.id,
        oxyUserId: posts.oxyUserId,
        local: sql<boolean>`${posts.federationActorUri} is null and ${posts.federationActivityId} is null`,
        createdAt: posts.createdAt,
        modifiedAt: postModifiedAt(),
        hashtags: posts.hashtags,
        classificationSensitive: posts.classificationSensitive,
        metadataIsSensitive: posts.metadataIsSensitive,
        federationSensitive: posts.federationSensitive,
        federationSpoilerText: posts.federationSpoilerText,
        contentTitle: posts.contentTitle,
        contentArticleTitle: posts.contentArticleTitle,
      })
      .from(posts)
      .where(
        and(
          afterId === null ? undefined : gt(posts.id, afterId),
          eq(posts.visibility, 'public'),
          eq(posts.status, 'published'),
          isNull(posts.repostOf),
        ),
      )
      .orderBy(asc(posts.id))
      .limit(POST_WALK_BATCH);

    // The words are read only where the row has not already settled the answer
    // and the answer is used: a listable author's post, or a tagged one.
    const texts = await loadPostTexts(
      page
        .filter(
          (row) =>
            (isListable(row) || Boolean(row.hashtags?.length)) &&
            !isAdultPost(searchPostOfRow(row)),
        )
        .map((row) => row.id),
    );

    for (const row of page) {
      const listable = isListable(row);
      if (!listable && !row.hashtags?.length) continue;
      const post = searchPostOfRow(row, texts.get(row.id));
      const adult = isAdultPost(post);
      const createdAt = new Date(row.createdAt).getTime();
      const modified = Date.parse(isoDate(row.modifiedAt) ?? '') || createdAt;
      // Only the spelling the hashtag page is served at.
      const tags = [...new Set(row.hashtags ?? [])].filter((tag) => normalizeHashtag(tag) === tag);
      for (const tag of tags) {
        let tally = hashtags.get(tag);
        if (!tally) {
          tally = { posts: 0, windowPosts: 0, lastModified: '', recent: [] };
          hashtags.set(tag, tally);
        }
        addToSample(tally.recent, createdAt, adult);
      }
      if (!listable) continue;
      if (row.local) {
        if (!adult) countTags(tags, row.oxyUserId as string, modified, createdAt);
        continue;
      }
      // The map's own string, so a million held posts share their authors'.
      const author = remoteAuthors.get(row.oxyUserId as string)?.oxyUserId as string;
      let sample = authors.get(author);
      if (!sample) authors.set(author, (sample = []));
      addToSample(sample, createdAt, adult);
      if (!adult && tags.length) held.push({ author, modified, created: createdAt, tags });
    }
    if (page.length < POST_WALK_BATCH) break;
    afterId = page[page.length - 1].id;
  }
  const adultAuthors = new Set(
    [...authors]
      .filter(([, sample]) => isAdultAccountShare(adultIn(sample), sample.length))
      .map(([author]) => author),
  );
  for (const post of held) {
    if (!adultAuthors.has(post.author)) {
      countTags(post.tags, post.author, post.modified, post.created);
    }
  }
  return hashtags;
}

/**
 * Whether a hashtag's eligible posts of the window are enough to list it: at least
 * {@link SITEMAP_HASHTAG_MIN_POSTS} of them, from at least {@link SITEMAP_HASHTAG_MIN_AUTHORS}
 * different accounts. A tag a single account (or two) keeps posting is not a topic.
 */
export function hashtagQualifiesForSitemap(
  tally: Pick<HashtagTally, 'windowPosts' | 'windowAuthors'>,
): boolean {
  return (
    tally.windowPosts >= SITEMAP_HASHTAG_MIN_POSTS &&
    (tally.windowAuthors?.length ?? 0) >= SITEMAP_HASHTAG_MIN_AUTHORS
  );
}

/**
 * The hashtags the sitemap lists, in name order, and the ones the homepage and Explore link
 * (most accounts first). A tag is listed when it {@link hashtagQualifiesForSitemap}, and the
 * {@link SITEMAP_CORE_HASHTAGS} are kept whatever the count while their page is indexable (a
 * listable post carries it, it is not adult). The linked tags are ranked over the listed ones
 * that qualify, so a page a link leads to is always in the sitemap. A tag left out is still
 * served, and keeps its robots: this decides the sitemap only.
 */
export function selectSitemapHashtags(hashtags: ReadonlyMap<string, HashtagTally>): {
  listed: [string, HashtagTally][];
  top: string[];
} {
  const indexable = [...hashtags].filter(
    ([tag, tally]) =>
      !isAdultHashtag(tag) && !isAdultHashtagShare(adultIn(tally.recent), tally.recent.length),
  );
  const qualifying = indexable.filter(([, tally]) => hashtagQualifiesForSitemap(tally));
  // By how many accounts, not how many posts: one prolific bot is one account.
  const top = [...qualifying]
    .sort(
      ([, a], [, b]) =>
        (b.recentAuthors?.size ?? 0) - (a.recentAuthors?.size ?? 0) || b.posts - a.posts,
    )
    .slice(0, TOP_HASHTAG_COUNT)
    .map(([tag]) => tag);
  const core = new Set(SITEMAP_CORE_HASHTAGS);
  const listed = indexable
    .filter(
      ([tag, tally]) => hashtagQualifiesForSitemap(tally) || (core.has(tag) && tally.posts > 0),
    )
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return { listed, top };
}

/** The hashtag sitemap, and the tags the homepage links. */
async function buildHashtagSitemaps(
  hashtags: ReadonlyMap<string, HashtagTally>,
): Promise<{ pages: SitemapCatalogShard[]; top: string[]; listed: number }> {
  const { listed, top } = selectSitemapHashtags(hashtags);
  const writer = sitemapWriter('hashtags', NATIVE_SITEMAP_BUCKET);
  for (const [tag, tally] of listed) {
    await writer.add({
      loc: `${config.web.origin}/hashtag/${encodeURIComponent(tag)}`,
      lastModified: tally.lastModified,
      dayPrecision: true,
    });
  }
  return { pages: await writer.finish(), top, listed: listed.length };
}

export interface SitemapBuildReport {
  profilePages: number;
  communityPages: number;
  postPages: number;
  authors: number;
  postRows: number;
  durationMs: number;
  /** Present when this build counted the hashtags too. */
  hashtags?: { pages: number; listed: number };
  /** What the remote shard lists ({@link buildRemoteSitemaps}). */
  remote: { profiles: number; posts: number };
  /** Static pages queued for IndexNow, where it is on (`indexNow.ts`). */
  indexNowQueued?: number;
}

/** Whether a build stamped `builtAt` is missing or older than `maxAgeMs`. */
function isStale(builtAt: string | undefined, maxAgeMs: number, now: number): boolean {
  const at = builtAt ? Date.parse(builtAt) : Number.NaN;
  return !Number.isFinite(at) || now - at >= maxAgeMs;
}

/**
 * Build and publish the sitemaps. A catalog is written LAST, after every child
 * it names; a build that fails part-way leaves the previous one serving.
 *
 * Mention's own pages are built first and published at once, carrying the
 * hashtags of the previous catalog. The hashtags are then counted when they are
 * due, and published with a second write of the catalog, so a failure of that
 * long walk never holds back Mention's own.
 */
export async function buildAllSitemaps(now: number = Date.now()): Promise<SitemapBuildReport> {
  const startedAt = Date.now();
  const published = await readSitemapCatalog();
  const profiles = await buildProfileSitemaps();
  const postSitemaps = await buildPostSitemaps(profiles.listable);
  const starterPackPages = await buildStarterPackSitemaps(profiles.listable);
  const hashtagsBuiltAt =
    published?.policy === SITEMAP_POLICY ? published.hashtagsBuiltAt : undefined;
  let catalog: SitemapCatalog = {
    profiles: profiles.profiles,
    communities: profiles.communities,
    posts: postSitemaps.pages,
    hashtags: published?.hashtags ?? [],
    'starter-packs': starterPackPages,
    // The last build's remote shard serves until this one's is built, below.
    remote: published?.remote ?? [],
    ...(postSitemaps.videos ? { videos: postSitemaps.videos } : {}),
    topHashtags: published?.topHashtags ?? [],
    builtAt: new Date(now).toISOString(),
    ...(hashtagsBuiltAt ? { hashtagsBuiltAt } : {}),
    policy: SITEMAP_POLICY,
  };
  await sitemapCache.set(CATALOG_KEY, catalog);
  const indexNowQueued = await queueChangedStaticPages();

  // The remote shard is a few thousand URLs and its own write, so a failure of its
  // reads never holds back Mention's own pages above.
  const remote = await buildRemoteSitemaps(await readRemoteSitemapSeeds());
  catalog = { ...catalog, remote: remote.pages };
  await sitemapCache.set(CATALOG_KEY, catalog);

  let hashtags: SitemapBuildReport['hashtags'];
  if (isStale(hashtagsBuiltAt, HASHTAG_SITEMAP_REFRESH_MS, now)) {
    const counted = await walkHashtags(await readRemoteAuthors(), profiles.listable, now);
    const tags = await buildHashtagSitemaps(counted);
    catalog = {
      ...catalog,
      hashtags: tags.pages,
      topHashtags: tags.top,
      hashtagsBuiltAt: new Date(now).toISOString(),
    };
    await sitemapCache.set(CATALOG_KEY, catalog);
    hashtags = { pages: tags.pages.length, listed: tags.listed };
  }
  return {
    profilePages: profiles.profiles.length,
    communityPages: profiles.communities.length,
    postPages: postSitemaps.pages.length,
    authors: profiles.authors,
    postRows: postSitemaps.rows,
    durationMs: Date.now() - startedAt,
    remote: { profiles: remote.profiles, posts: remote.posts },
    ...(hashtags ? { hashtags } : {}),
    ...(indexNowQueued === undefined ? {} : { indexNowQueued }),
  };
}

/** The hashtags the homepage links, from the last build; none before one. */
export async function topSitemapHashtags(): Promise<string[]> {
  const tags = (await readSitemapCatalog())?.topHashtags ?? [];
  return tags.filter((tag) => !isAdultHashtag(tag));
}

/** Whether the cached sitemaps are missing or due for either refresh. */
export async function sitemapsAreDue(now: number = Date.now()): Promise<boolean> {
  const catalog = await readSitemapCatalog();
  return (
    catalog?.policy !== SITEMAP_POLICY ||
    isStale(catalog.builtAt, SITEMAP_REFRESH_MS, now) ||
    isStale(catalog.hashtagsBuiltAt, HASHTAG_SITEMAP_REFRESH_MS, now)
  );
}

/** Build and publish the sitemaps if {@link sitemapsAreDue}; null when they were fresh. */
export async function buildSitemapsIfDue(
  now: number = Date.now(),
): Promise<SitemapBuildReport | null> {
  if (!(await sitemapsAreDue(now))) return null;
  return buildAllSitemaps(now);
}
