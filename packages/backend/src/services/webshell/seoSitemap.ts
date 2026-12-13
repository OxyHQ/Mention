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
 * ## Two cadences
 *
 * Mention's own pages are a few thousand rows and are rebuilt when the catalog is
 * older than {@link SITEMAP_REFRESH_MS}. The pages of remote accounts, and the
 * hashtags (counted over every post), need a walk of the whole `posts` table —
 * millions of URLs — and are rebuilt when older than
 * {@link REMOTE_SITEMAP_REFRESH_MS}, in short keyset statements that hold no
 * transaction open between them.
 *
 * A child sitemap that is not in the catalog is 410, never a build; an empty
 * cache (a fresh deployment, a flushed Redis) is 503 with a Retry-After until
 * the leader's first build lands.
 */

import { and, asc, eq, gt, isNotNull, isNull, max, not, or, sql } from 'drizzle-orm';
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
import { postOriginEngagement } from '../../db/schema/engagement';
import { posts } from '../../db/schema/posts';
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
import {
  INDEXNOW_BASELINE_KEY,
  type ListedUrls,
  changedUrls,
  parseUrlSet,
  submitToIndexNow,
} from './indexNow';
import { canonicalProfilePath, cutAtWord, isFederatedProfile } from './webShellRenderer';
import { embedUrl, videoPagePath } from './videoPage';
import { filmPageUrl, publishedCatalog, toCatalogFilmDetail } from '../watch/filmCatalog';
import { type CatalogFilmDetail, CLIPS_MIN_HEIGHT_TO_WIDTH } from '@mention/shared-types';
import { toReaderText } from '@mention/shared-types/textEntities';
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
import { loadPostTexts } from './postSearchText';
import { storedAccount } from './recentPostSample';

/** Safely below Google's 50,000-URL and 50 MB limits. */
export const SITEMAP_URL_LIMIT = 40_000;
/**
 * A child sitemap's name is `<kind>-<bucket>-<page>.xml`, and the bucket says
 * whose pages it lists: Mention's own, or remote accounts'. Posts add the period
 * they were published in (`posts-<bucket>-<period>-<page>.xml`, {@link postPeriod}),
 * so a period's child sitemaps change only when one of its own posts does, and a
 * new day's posts are a new child, never a shift of every later page (the
 * 2026-12-11 audit: 147 shards renumbered on every build).
 */
export const NATIVE_SITEMAP_BUCKET = 0;
export const REMOTE_SITEMAP_BUCKET = 1;
/** A hashtag is listed once this many indexable posts carry it. */
export const SITEMAP_HASHTAG_MIN_POSTS = 5;
/** The hashtags explore and the homepage link, and the window their authors are counted in. */
const TOP_HASHTAG_COUNT = 20;
const TOP_HASHTAG_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** The pages listed whatever the database holds. */
const STATIC_SITEMAP_PATH = '/sitemaps/static.xml';
/** Mention's own videos, one child sitemap (Google reads 50,000 videos in one). */
export const VIDEO_SITEMAP_PATH = '/sitemaps/videos.xml';
const STATIC_PAGES = [
  '/',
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
 * due at once, remote pages included, while it keeps serving until then.
 */
export const SITEMAP_POLICY = 11;
/** How old the catalog may get before the leader rebuilds Mention's own pages. */
export const SITEMAP_REFRESH_MS = 6 * 60 * 60 * 1000;
/** How old the remote pages and the hashtags may get before they are read again. */
export const REMOTE_SITEMAP_REFRESH_MS = 24 * 60 * 60 * 1000;
/**
 * Kept for days, so a run of failed builds (Oxy down, a deploy storm) keeps
 * serving the last good sitemaps rather than 503s.
 */
const SITEMAP_TTL_SECONDS = 7 * 24 * 60 * 60;
/** Rows fetched per round trip while streaming Mention's own post sitemap. */
const POST_STREAM_BATCH = 5_000;
/** Posts per keyset statement of the walk over every post. */
export const POST_WALK_BATCH = 20_000;
/** Actor rows per keyset statement while listing remote profiles. */
export const REMOTE_PROFILE_PAGE_SIZE = 5_000;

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
/**
 * IndexNow's one piece of state, the baseline marker: kept for a year rather
 * than the sitemaps' week, so it does not lapse and resubmit every URL.
 */
const indexNowState = createCache({ name: 'seoIndexNowState', ttlSeconds: 400 * 24 * 60 * 60 });
const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

interface CompressedXml {
  encoding: 'gzip-base64-v1';
  data: string;
}

export interface SitemapShard {
  bucket: number;
  page: number;
  /** The period its posts were stored in (`2026-12` or `2026-12-06`); none for the other kinds. */
  period?: string;
}

export const SITEMAP_KINDS = [
  'profiles',
  'communities',
  'posts',
  'hashtags',
  'starter-packs',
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
  /** The video sitemap, when the build listed any video; absent on an earlier release's catalog. */
  videos?: { lastmod?: string };
  /** The hashtags the most accounts posted under lately, for the homepage. */
  topHashtags?: string[];
  /**
   * When the build that wrote this catalog finished. Absent on a catalog left
   * by the on-demand builder, which the job therefore treats as due.
   */
  builtAt?: string;
  /** When the remote pages and hashtags were last read. */
  remoteBuiltAt?: string;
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
   * `indexable`), and whenever it is not `visible`.
   */
  indexable: boolean;
}

/**
 * An account's publishing policy, read fresh. An account with no settings row
 * has never changed a default, and one with no federated actor row has no
 * origin to opt out at: public and indexable.
 */
export async function mentionProfileSeoPolicy(
  oxyUserId: string | undefined,
  options: { federated?: boolean } = {},
): Promise<MentionProfileSeoPolicy> {
  if (!oxyUserId) return { visible: true, indexable: !options.federated };
  const [[settings], federated] = await Promise.all([
    getDb()
      .select({
        visibility: userSettings.privacyProfileVisibility,
        searchEngineIndexing: userSettings.privacySearchEngineIndexing,
      })
      .from(userSettings)
      .where(eq(userSettings.oxyUserId, oxyUserId))
      .limit(1),
    findFederatedVisibilityOptOuts([oxyUserId]).then((optOuts) => optOuts.get(oxyUserId)),
  ]);
  const visible = (!settings || settings.visibility === 'public') && !federated?.requiresSignIn;
  return {
    visible,
    indexable:
      visible &&
      (!settings || settings.searchEngineIndexing) &&
      originAllowsIndexing(Boolean(options.federated), federated),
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

/** No content warning: a post behind one is served `noindex,nofollow` and not listed. */
function noContentWarning(): ReturnType<typeof or> {
  return or(isNull(posts.federationSpoilerText), sql`trim(${posts.federationSpoilerText}) = ''`);
}

/** A post that may be listed: an author's post (above) that is not behind a content warning. */
function publicSeoPost(): ReturnType<typeof and> {
  return and(publicSeoAuthorPost(), noContentWarning());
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

/** A period as a child sitemap's name writes it: a month or a day. */
export const SITEMAP_PERIOD = /^\d{4}-\d{2}(?:-\d{2})?$/;

/**
 * The period a post's child sitemap is named by: the UTC month or day it was
 * published (`created_at`), or none for a post with no valid date.
 */
export function postPeriod(
  publishedAt: Date | string | number | null | undefined,
  granularity: 'month' | 'day',
): string | undefined {
  if (publishedAt === null || publishedAt === undefined || publishedAt === '') return undefined;
  const at = new Date(publishedAt);
  if (Number.isNaN(at.getTime()) || at.getTime() <= 0) return undefined;
  const day = at.toISOString().slice(0, 10);
  return granularity === 'day' ? day : day.slice(0, 7);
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
  /** The only countries it may be shown in (ISO 3166-1 alpha-2); absent: everywhere. */
  allowedCountries?: readonly string[];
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
        (video.allowedCountries
          ? `<video:restriction relationship="allow">${xmlEscape(video.allowedCountries.join(' '))}</video:restriction>`
          : '') +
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
 * film's page (`/watch/<slug>`) that is published and shown everywhere (the file is the same for
 * every country; a film limited to some is in the video sitemap with its countries).
 */
export async function staticSitemap(): Promise<string> {
  const films = (await publishedCatalog())
    .filter((entry) => entry.film.allowedCountries === null)
    .map((entry) => ({ loc: filmPageUrl(entry.film.slug), lastModified: entry.film.updatedAt }));
  return renderUrlSet([
    ...STATIC_PAGES.map((path) => ({ loc: `${config.web.origin}${path}` })),
    ...films,
  ]);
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
  | { status: 'ok'; xml: string; builtAt?: string }
  | { status: 'absent' };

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
 * however many there are. `listed` collects each URL and its `<lastmod>` (what
 * IndexNow compares), for the sitemaps it is told about.
 *
 * A URL added with a period (a post's, {@link postPeriod}) goes to that period's
 * pages, numbered from 0 per period: a page holds one period's URLs, and a new
 * period starts a page. URLs come in id order, so a period's run is one run (a
 * period met again, the legacy ids after the UUIDs, continues its numbering).
 */
function sitemapWriter(
  kind: SitemapKind,
  bucket: number,
  listed?: Map<string, string | undefined>,
) {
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
      listed?.set(url.loc, isoDate(url.lastModified));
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
async function buildProfileSitemaps(listed: Map<string, string | undefined>): Promise<{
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
    .where(and(publicSeoAuthorPost(), localPost()))
    .groupBy(posts.oxyUserId)
    .orderBy(asc(posts.oxyUserId));

  const ids = rows.flatMap((row) => (row.oxyUserId ? [row.oxyUserId] : []));
  const users = await bulkUsers(ids);
  if (ids.length > 0 && users.length === 0) {
    throw new Error('Oxy returned no users for a non-empty author set');
  }
  // Defensive: a local post's author is a local account. A remote profile is
  // listed from its actor row, never from here.
  const userById = new Map(
    users
      .filter((user) => user.username && !isFederatedProfile(user))
      .map((user) => [user.id, user]),
  );

  const profiles = sitemapWriter('profiles', NATIVE_SITEMAP_BUCKET, listed);
  const listable = new Set<string>();
  for (const row of rows) {
    const user = row.oxyUserId ? userById.get(row.oxyUserId) : undefined;
    if (!user || !row.oxyUserId) continue;
    // The same verdict the profile page's robots give.
    // The same verdict the account's pages give.
    const adult =
      isAdultAccount({
        name: user.name?.displayName,
        bio: user.bio || user.description,
        links: user.links,
        handles: [user.username],
      }) || (await storedAccount(row.oxyUserId)).adult;
    if (adult) continue;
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
  listed: Map<string, string | undefined>,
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
    .where(and(publicSeoPost(), localPost(), isNull(posts.repostOf)))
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

  const writer = sitemapWriter('posts', NATIVE_SITEMAP_BUCKET, listed);
  const videos: SitemapVideo[] = [];
  // Written month by month (`postPeriod`), each month's posts in id order.
  const ordered = byPeriodThenId(candidates, (row) => postPeriod(row.created_at, 'month'));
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
        postPeriod(row.created_at, 'month'),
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
 * The catalog's published films as the video sitemap lists them: the page `/watch/<slug>`, its
 * thumbnail ({@link filmSitemapThumbnail}), the stored feature as the content, whether it is
 * family friendly from its age rating and content (an adults-only or graphic film is not), and, for a film shown only in
 * some countries, Google's `restriction` naming them. No `player_loc`: a film has no embeddable
 * player, and Google refuses one equal to the page.
 */
export async function catalogSitemapVideos(): Promise<SitemapVideo[]> {
  const entries = await publishedCatalog();
  return entries.flatMap((entry): SitemapVideo[] => {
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
        ...(entry.film.allowedCountries ? { allowedCountries: entry.film.allowedCountries } : {}),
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
async function buildStarterPackSitemaps(
  listable: Set<string>,
  listed: Map<string, string | undefined>,
): Promise<SitemapCatalogShard[]> {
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
  const writer = sitemapWriter('starter-packs', NATIVE_SITEMAP_BUCKET, listed);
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

/** One remote profile the sitemap may list. */
export interface RemoteProfileRow {
  /** The actor row's id: the keyset cursor. */
  id: string;
  oxyUserId: string;
  /** Oxy's handle for the account (`network_acct`), the one its page lives at. */
  handle: string | null;
  /** Its newest eligible stored post, or null when it has none. */
  lastModified: Date | string | null;
  /** The actor's preferred username, bio, and its profile fields' values joined. */
  username: string;
  bio: string | null;
  fields: string | null;
}

/**
 * One keyset page of the remote accounts whose profiles may be listed, after
 * `afterId` in id order. A row comes back for every actor in the page that is
 * linked to an Oxy account, not gone, and whose account no origin row opts out
 * of search engines ({@link originAllowsIndexing}'s SQL half,
 * `federatedSearchOptOutExists`) and no Mention setting hides — the rule the
 * profile page's robots read. Its `lastModified` is null when the account has no
 * eligible stored post, and the caller lists only those that have one.
 *
 * Read from `federated_actors` rather than grouped out of `posts`: one bounded
 * statement per page (the primary key range, plus per actor one probe of
 * `posts_owner_chrono_idx` newest-first and one of `federated_actors_oxy_user_id_idx`).
 * No Oxy call: the handle is the one Oxy gave this source (`network_acct`), and a
 * remote account is never a channel, so the URL is `/@<handle>`.
 */
export async function readRemoteProfilePage(
  afterId: string | null,
  limit: number = REMOTE_PROFILE_PAGE_SIZE,
): Promise<RemoteProfileRow[]> {
  // Aliased: the opt-out test is a subquery over `federated_actors` itself,
  // correlated on this row's account.
  const actor = alias(federatedActors, 'listed_actor');
  // `qualified()`: drizzle prints the columns of a single-table select's fields
  // WITHOUT their table, which in this correlated subquery made
  // `oxy_user_id = oxy_user_id` true for every post. `discoverySafeSql`'s
  // columns are only on `posts`, the innermost scope.
  const newestPost = sql<Date | string | null>`(select ${qualified(posts.createdAt)} from ${posts}
    where ${qualified(posts.oxyUserId)} = ${qualified(actor.oxyUserId)}
      and ${qualified(posts.visibility)} = 'public' and ${qualified(posts.status)} = 'published'
      and ${discoverySafeSql()}
    order by ${qualified(posts.createdAt)} desc nulls last limit 1)`;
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
      lastModified: newestPost,
      username: actor.username,
      bio: actor.summary,
      fields,
    })
    .from(actor)
    .where(
      and(
        afterId === null ? undefined : gt(actor.id, afterId),
        isNotNull(actor.oxyUserId),
        eq(actor.suspended, false),
        not(federatedSearchOptOutExists(actor.oxyUserId)),
        sql`not exists (select 1 from ${userSettings}
          where ${userSettings.oxyUserId} = ${actor.oxyUserId}
            and (${userSettings.privacyProfileVisibility} <> 'public'
              or ${userSettings.privacySearchEngineIndexing} = false))`,
      ),
    )
    .orderBy(asc(actor.id))
    .limit(limit);
}

/** A remote profile that may be listed, before its recent posts are sampled. */
interface RemoteProfile {
  oxyUserId: string;
  handle: string;
  lastModified: Date | string;
  /** Its handle, bio or profile fields say it is adult: neither it nor its posts are listed. */
  saysAdult: boolean;
  bio: string;
}

/**
 * Every remote account with a listable page, read page by page. One account may
 * have several actor rows (two transports of one person); it is listed once,
 * and what any of its rows says counts. Keyed by account: the authors whose
 * posts the remote post sitemap may list, unless adult.
 */
async function readRemoteProfiles(): Promise<Map<string, RemoteProfile>> {
  const profiles = new Map<string, RemoteProfile>();
  let afterId: string | null = null;
  for (;;) {
    const page: RemoteProfileRow[] = await readRemoteProfilePage(afterId);
    for (const row of page) {
      if (!row.lastModified || !row.handle || !REMOTE_HANDLE_RE.test(row.handle)) continue;
      const saysAdult = isAdultAccount({
        bio: row.bio,
        links: [row.fields],
        handles: [row.handle, row.username],
      });
      const held = profiles.get(row.oxyUserId);
      if (held) {
        held.saysAdult ||= saysAdult;
        held.bio ||= row.bio?.trim() ?? '';
        continue;
      }
      profiles.set(row.oxyUserId, {
        oxyUserId: row.oxyUserId,
        handle: row.handle,
        lastModified: row.lastModified,
        saysAdult,
        bio: row.bio?.trim() ?? '',
      });
    }
    if (page.length < REMOTE_PROFILE_PAGE_SIZE) break;
    afterId = page[page.length - 1].id;
  }
  return profiles;
}

/** The remote profile sitemap, once the walk has sampled each account's posts. */
async function buildRemoteProfileSitemaps(
  profiles: ReadonlyMap<string, RemoteProfile>,
  samples: ReadonlyMap<string, RecentSample>,
): Promise<SitemapCatalogShard[]> {
  const writer = sitemapWriter('profiles', REMOTE_SITEMAP_BUCKET);
  for (const profile of profiles.values()) {
    // The sample holds up to its limit, past what either rule asks about.
    const posted = samples.get(profile.oxyUserId) ?? [];
    if (
      profile.saysAdult ||
      isAdultAccountShare(adultIn(posted), posted.length) ||
      isThinRemoteProfile(profile.bio, posted.length)
    ) {
      continue;
    }
    await writer.add({
      loc: `${config.web.origin}${canonicalProfilePath({ username: profile.handle })}`,
      lastModified: profile.lastModified,
      dayPrecision: true,
    });
  }
  return writer.finish();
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
interface HashtagTally {
  /** The indexable posts carrying it. */
  posts: number;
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
  /** Mention's own reply counter. */
  replies: number;
  /** The total the post's origin reported, when it did. */
  originReplies: number | null;
  createdAt: Date | string;
  modifiedAt: string;
}

/** A remote post held until the walk has seen enough of its author. */
interface HeldPost {
  /** Null for a thin one: its hashtags still count, its page is not listed. */
  id: string | null;
  author: string;
  modified: number;
  /** When it was published (ms): the day its child sitemap is named by. */
  created: number;
  tags: readonly string[];
}

/**
 * Walk every public post once, by primary key, in short statements: list the
 * remote ones, count every indexable post's hashtags, and sample each hashtag's
 * and remote account's newest posts for how many are adult.
 *
 * Who may be listed was decided per ACCOUNT (`listableRemote`, `listableLocal`),
 * so a row is only tested for what is its own: public, published, not a boost,
 * not sensitive, warned or adult (`isAdultPost`), and a remote one not thin
 * (`isThinRemotePost`). One thing about a remote account is only known once the
 * walk is over — whether it is mostly adult — so its posts are held (ids and
 * numbers, no words) and listed afterwards, in the same id order, without that
 * set of authors.
 */
async function walkPosts(
  listableRemote: ReadonlyMap<string, RemoteProfile>,
  listableLocal: ReadonlySet<string>,
  now: number,
): Promise<{
  pages: SitemapCatalogShard[];
  hashtags: Map<string, HashtagTally>;
  authors: Map<string, RecentSample>;
  posts: number;
}> {
  const writer = sitemapWriter('posts', REMOTE_SITEMAP_BUCKET);
  const hashtags = new Map<string, HashtagTally>();
  const authors = new Map<string, RecentSample>();
  const held: HeldPost[] = [];
  let listedPosts = 0;
  let afterId: string | null = null;
  const isListable = (row: WalkRow): boolean => {
    if (!row.oxyUserId) return false;
    if (row.local) return listableLocal.has(row.oxyUserId);
    return listableRemote.get(row.oxyUserId)?.saysAdult === false;
  };
  const countTags = (tags: readonly string[], author: string, modified: number): void => {
    const lastModified = new Date(modified).toISOString();
    for (const tag of tags) {
      const tally = hashtags.get(tag);
      if (!tally) continue;
      tally.posts += 1;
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
        replies: posts.statsCommentsCount,
        originReplies: postOriginEngagement.replies,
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
      .leftJoin(postOriginEngagement, eq(postOriginEngagement.postId, posts.id))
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
        if (!tally) hashtags.set(tag, (tally = { posts: 0, lastModified: '', recent: [] }));
        addToSample(tally.recent, createdAt, adult);
      }
      if (!listable) continue;
      if (row.local) {
        if (!adult) countTags(tags, row.oxyUserId as string, modified);
        continue;
      }
      // The map's own string, so a million held posts share their authors'.
      const author = listableRemote.get(row.oxyUserId as string)?.oxyUserId as string;
      let sample = authors.get(author);
      if (!sample) authors.set(author, (sample = []));
      addToSample(sample, createdAt, adult);
      if (adult) continue;
      const id = isThinRemotePost(post, replyCount(row.replies, row.originReplies)) ? null : row.id;
      if (id || tags.length) held.push({ id, author, modified, created: createdAt, tags });
    }
    if (page.length < POST_WALK_BATCH) break;
    afterId = page[page.length - 1].id;
  }
  const adultAuthors = new Set(
    [...authors]
      .filter(([, sample]) => isAdultAccountShare(adultIn(sample), sample.length))
      .map(([author]) => author),
  );
  const listedHeld: HeldPost[] = [];
  for (const post of held) {
    if (adultAuthors.has(post.author)) continue;
    countTags(post.tags, post.author, post.modified);
    if (post.id) listedHeld.push(post);
  }
  // Written day by day (`postPeriod`, the day each was published), each day's posts in id order.
  const day = (post: HeldPost) => Math.floor(post.created / 86_400_000);
  listedHeld.sort((a, b) =>
    day(a) === day(b) ? ((a.id as string) < (b.id as string) ? -1 : 1) : day(a) - day(b),
  );
  for (const post of listedHeld) {
    listedPosts += 1;
    await writer.add(
      {
        loc: postLoc(post.id as string),
        lastModified: new Date(post.modified),
        dayPrecision: true,
      },
      postPeriod(post.created, 'day'),
    );
  }
  return { pages: await writer.finish(), hashtags, authors, posts: listedPosts };
}

/** The hashtag sitemap, and the tags the homepage links. */
async function buildHashtagSitemaps(
  hashtags: ReadonlyMap<string, HashtagTally>,
): Promise<{ pages: SitemapCatalogShard[]; top: string[]; listed: number }> {
  const eligible = [...hashtags]
    .filter(
      ([tag, tally]) =>
        tally.posts >= SITEMAP_HASHTAG_MIN_POSTS &&
        !isAdultHashtag(tag) &&
        !isAdultHashtagShare(adultIn(tally.recent), tally.recent.length),
    )
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const writer = sitemapWriter('hashtags', NATIVE_SITEMAP_BUCKET);
  for (const [tag, tally] of eligible) {
    await writer.add({
      loc: `${config.web.origin}/hashtag/${encodeURIComponent(tag)}`,
      lastModified: tally.lastModified,
      dayPrecision: true,
    });
  }
  // By how many accounts, not how many posts: one prolific bot is one account.
  const top = [...eligible]
    .sort(
      ([, a], [, b]) =>
        (b.recentAuthors?.size ?? 0) - (a.recentAuthors?.size ?? 0) || b.posts - a.posts,
    )
    .slice(0, TOP_HASHTAG_COUNT)
    .map(([tag]) => tag);
  return { pages: await writer.finish(), top, listed: eligible.length };
}

export interface SitemapBuildReport {
  profilePages: number;
  communityPages: number;
  postPages: number;
  authors: number;
  postRows: number;
  durationMs: number;
  /** Present when this build read the remote pages and hashtags too. */
  remote?: { profilePages: number; postPages: number; posts: number; hashtags: number };
  /** What IndexNow was sent, when a key is configured (`indexNow.ts`). */
  indexNow?: IndexNowBuildReport;
}

export interface IndexNowBuildReport {
  /** URLs new or changed since the sitemaps this build replaced (all of them on the baseline). */
  changed: number;
  baseline: boolean;
  submitted: number;
  failed: number;
  batches: number;
  statuses: number[];
}

/**
 * Every URL the published sitemaps of Mention's OWN pages list, with its
 * `<lastmod>`: what this build replaces, and what IndexNow compares it with.
 * Empty before the first build. IndexNow is told about Mention's own pages only:
 * the remote ones are millions.
 */
export async function readListedUrls(): Promise<Map<string, string | undefined>> {
  const listed = new Map<string, string | undefined>();
  const catalog = await readSitemapCatalog();
  if (!catalog) return listed;
  for (const kind of ['profiles', 'communities', 'posts', 'starter-packs'] as const) {
    for (const shard of catalog[kind] ?? []) {
      if (shard.bucket !== NATIVE_SITEMAP_BUCKET) continue;
      const lookup = await sitemapShard(kind, shard);
      if (lookup.status === 'ok') parseUrlSet(lookup.xml, listed);
    }
  }
  return listed;
}

/**
 * Submit what changed to IndexNow. Never throws and never fails the build: the
 * catalog is already written, and a failure is only logged.
 */
async function submitChangedUrls(
  key: string,
  previous: ListedUrls,
  current: ListedUrls,
): Promise<IndexNowBuildReport | undefined> {
  try {
    const baseline = !(await indexNowState.get<boolean>(INDEXNOW_BASELINE_KEY));
    const urls = baseline ? [...current.keys()] : changedUrls(previous, current);
    const result = await submitToIndexNow(urls, { key, origin: config.web.origin });
    if (baseline && result.failed === 0 && urls.length > 0) {
      await indexNowState.set(INDEXNOW_BASELINE_KEY, true);
    }
    return { changed: urls.length, baseline, ...result };
  } catch (error) {
    logger.warn('[seoSitemap] IndexNow submission failed', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
    return undefined;
  }
}

const remoteShards = (shards: readonly SitemapCatalogShard[] | undefined) =>
  (shards ?? []).filter((shard) => shard.bucket === REMOTE_SITEMAP_BUCKET);

/** Whether a build stamped `builtAt` is missing or older than `maxAgeMs`. */
function isStale(builtAt: string | undefined, maxAgeMs: number, now: number): boolean {
  const at = builtAt ? Date.parse(builtAt) : Number.NaN;
  return !Number.isFinite(at) || now - at >= maxAgeMs;
}

/**
 * Build and publish the sitemaps. A catalog is written LAST, after every child
 * it names; a build that fails part-way leaves the previous one serving.
 *
 * Mention's own pages are built first and published at once, carrying the remote
 * pages of the previous catalog. The remote pages and hashtags are then read
 * when they are due, and published with a second write of the catalog, so a
 * failure of that long walk never holds back Mention's own.
 */
export async function buildAllSitemaps(now: number = Date.now()): Promise<SitemapBuildReport> {
  const startedAt = Date.now();
  const indexNowKey = config.indexNow.key;
  const published = await readSitemapCatalog();
  // Read BEFORE the build overwrites the shards: what changed is measured
  // against the sitemaps the engines last saw. A failed read skips IndexNow
  // for this build rather than submitting everything as new.
  const previous = indexNowKey
    ? await readListedUrls().catch((error: unknown) => {
        logger.warn('[seoSitemap] could not read the published sitemaps for IndexNow', {
          reason: error instanceof Error ? error.message : 'unknown',
        });
        return undefined;
      })
    : undefined;
  const listed = new Map<string, string | undefined>();
  const profiles = await buildProfileSitemaps(listed);
  const postSitemaps = await buildPostSitemaps(profiles.listable, listed);
  const starterPackPages = await buildStarterPackSitemaps(profiles.listable, listed);
  const remoteBuiltAt = published?.policy === SITEMAP_POLICY ? published.remoteBuiltAt : undefined;
  let catalog: SitemapCatalog = {
    profiles: [...profiles.profiles, ...remoteShards(published?.profiles)],
    communities: profiles.communities,
    posts: [...postSitemaps.pages, ...remoteShards(published?.posts)],
    hashtags: published?.hashtags ?? [],
    'starter-packs': starterPackPages,
    ...(postSitemaps.videos ? { videos: postSitemaps.videos } : {}),
    topHashtags: published?.topHashtags ?? [],
    builtAt: new Date(now).toISOString(),
    ...(remoteBuiltAt ? { remoteBuiltAt } : {}),
    policy: SITEMAP_POLICY,
  };
  await sitemapCache.set(CATALOG_KEY, catalog);
  const indexNow =
    indexNowKey && previous ? await submitChangedUrls(indexNowKey, previous, listed) : undefined;

  let remote: SitemapBuildReport['remote'];
  if (isStale(remoteBuiltAt, REMOTE_SITEMAP_REFRESH_MS, now)) {
    const remoteProfiles = await readRemoteProfiles();
    const walk = await walkPosts(remoteProfiles, profiles.listable, now);
    const remoteProfilePages = await buildRemoteProfileSitemaps(remoteProfiles, walk.authors);
    const tags = await buildHashtagSitemaps(walk.hashtags);
    catalog = {
      ...catalog,
      profiles: [...profiles.profiles, ...remoteProfilePages],
      posts: [...postSitemaps.pages, ...walk.pages],
      hashtags: tags.pages,
      topHashtags: tags.top,
      remoteBuiltAt: new Date(now).toISOString(),
    };
    await sitemapCache.set(CATALOG_KEY, catalog);
    remote = {
      profilePages: remoteProfilePages.length,
      postPages: walk.pages.length,
      posts: walk.posts,
      hashtags: tags.listed,
    };
  }
  return {
    profilePages: profiles.profiles.length,
    communityPages: profiles.communities.length,
    postPages: postSitemaps.pages.length,
    authors: profiles.authors,
    postRows: postSitemaps.rows,
    durationMs: Date.now() - startedAt,
    ...(remote ? { remote } : {}),
    ...(indexNow ? { indexNow } : {}),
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
    isStale(catalog.remoteBuiltAt, REMOTE_SITEMAP_REFRESH_MS, now)
  );
}

/** Build and publish the sitemaps if {@link sitemapsAreDue}; null when they were fresh. */
export async function buildSitemapsIfDue(
  now: number = Date.now(),
): Promise<SitemapBuildReport | null> {
  if (!(await sitemapsAreDue(now))) return null;
  return buildAllSitemaps(now);
}
