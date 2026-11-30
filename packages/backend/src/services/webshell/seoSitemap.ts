/**
 * The SEO sitemaps: `/sitemap.xml` and its 64 stable profile and post buckets.
 *
 * ## Built in one pass, off the request path (#1160)
 *
 * Each child sitemap used to be built on demand by its own query, and every one
 * of those queries read the whole eligible half of `posts` to keep one bucket in
 * 64: in Performance Insights the profile query cost ~30 s and the post query
 * ~18 s per call. Entries went stale after six hours on each task separately, so
 * a crawler walking the index rebuilt up to 128 of them per window per task —
 * ~50 profile builds an hour, 70% of Mention's database load, each holding a
 * request-pool connection for half a minute.
 *
 * Now {@link buildAllSitemaps} produces every child sitemap at once, from ONE
 * grouped read for the profiles and ONE streamed, bucket-ordered read for the
 * posts, and writes them to Redis followed by the catalog. It runs as its own
 * scheduled one-shot task (`scripts/buildSitemaps.ts`), never on a task serving
 * requests, when the catalog is older than {@link SITEMAP_REFRESH_MS}.
 * Requests only READ that cache: no crawler, however
 * many URLs it asks for, can make this service query the database for a sitemap.
 *
 * A child sitemap that is not in the catalog is 404, never a build; an empty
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
import { federatedActors } from '../../db/schema/federation';
import { posts } from '../../db/schema/posts';
import { userSettings } from '../../db/schema/userProfile';
import { discoverySafeSql } from '../../mtn/feed/feedSafety';
import { config } from '../../config';
import { createCache } from '../../utils/cache';
import { getServiceOxyClient } from '../../utils/oxyHelpers';
import { resolveMediaRef } from '../../utils/mediaResolver';
import { logger } from '../../utils/logger';
import {
  INDEXNOW_BASELINE_KEY,
  type ListedUrls,
  changedUrls,
  parseUrlSet,
  submitToIndexNow,
} from './indexNow';
import { canonicalProfilePath, isFederatedProfile } from './webShellRenderer';

/** Safely below Google's 50,000-URL and 50 MB limits. */
export const SITEMAP_URL_LIMIT = 40_000;
/**
 * One bucket. The post sitemaps list only Mention's OWN posts (a few thousand),
 * and 64 hash buckets spread that over 64 child sitemaps of ~50 URLs; the
 * remote profiles (a few hundred thousand) page through the one bucket at
 * {@link SITEMAP_URL_LIMIT} a page. Within a bucket rows are in id order, and
 * post ids are UUIDv7 (time-ordered), so a new post lands on the LAST page and
 * the earlier pages stay as they were — the stability the buckets were for.
 */
export const SITEMAP_BUCKET_COUNT = 1;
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
/** How old the catalog may get before the leader rebuilds everything. */
export const SITEMAP_REFRESH_MS = 6 * 60 * 60 * 1000;
/**
 * Kept for days, so a run of failed builds (Oxy down, a deploy storm) keeps
 * serving the last good sitemaps rather than 503s.
 */
const SITEMAP_TTL_SECONDS = 7 * 24 * 60 * 60;
/** Rows fetched per round trip while streaming the post sitemaps. */
const POST_STREAM_BATCH = 5_000;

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
}

export type SitemapKind = 'profiles' | 'posts';

interface SitemapUrl {
  loc: string;
  lastModified?: Date | string;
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
  /**
   * When the build that wrote this catalog finished. Absent on a catalog left
   * by the on-demand builder, which the job therefore treats as due.
   */
  builtAt?: string;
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
 * actor row Mention holds (without one, nothing says the origin consented, and
 * Mastodon reads silence as "no"), and none of its rows may opt out
 * (`federatedSearchOptOutSql`: hidden from signed-out readers, not
 * `discoverable`, or an ActivityPub actor that did not state `indexable: true`).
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
 * the difference between a hashtag page worth indexing and an empty one.
 * `tag` is already normalized (`normalizeHashtag`), the form posts store.
 */
export async function hashtagHasListablePosts(tag: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ id: posts.id })
    .from(posts)
    .leftJoin(userSettings, eq(userSettings.oxyUserId, posts.oxyUserId))
    .where(and(publicSeoPost(), sql`${posts.hashtags} @> array[${tag}]::text[]`))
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
 * public and published, so the sitemap reads walk that index).
 *
 * The post sitemaps list only these. A federated post is a copy of a page on
 * another server, served `noindex,follow` with its origin's page as canonical
 * (the web shell); ~10M of them would spend the crawl budget on other servers'
 * content. Remote PROFILES are listed, from their actor rows
 * ({@link readRemoteProfilePage}), never from a grouped read of their posts.
 */
function localPost(): ReturnType<typeof and> {
  return and(isNull(posts.federationActorUri), isNull(posts.federationActivityId));
}

/** A post that may be listed: an author's post (above) that is not behind a content warning. */
function publicSeoPost(): ReturnType<typeof and> {
  return and(
    publicSeoAuthorPost(),
    // A post behind a content warning is served `noindex,nofollow` (the page
    // gates it, see `requiresContentWarning`), so it is not listed here.
    or(isNull(posts.federationSpoilerText), sql`trim(${posts.federationSpoilerText}) = ''`),
  );
}

/** The ONE definition of which bucket a post or profile lives in. */
function stableBucket(value: typeof posts.id | typeof posts.oxyUserId) {
  return sql<number>`mod(('x' || substr(md5(${value}), 1, 8))::bit(32)::bigint, ${sql.raw(String(SITEMAP_BUCKET_COUNT))})::int`;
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
    .map(({ loc, lastModified, images }) => {
      const lastmod = isoDate(lastModified);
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
  return `/sitemaps/${kind}-${bucket}-${shard.page}.xml`;
}

export function renderSitemapIndex(catalog: SitemapCatalog): string {
  const entries = [
    ...catalog.profiles.map((shard) => ({ path: shardPath('profiles', shard), shard })),
    ...catalog.posts.map((shard) => ({ path: shardPath('posts', shard), shard })),
  ];
  if (entries.length > 50_000) throw new Error('Sitemap index limit exceeded');
  const body = entries
    .map(({ path, shard }) => {
      const lastmod = isoDate(shard.lastmod);
      return `<sitemap><loc>${xmlEscape(`${config.web.origin}${path}`)}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}</sitemap>`;
    })
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${body}</sitemapindex>`;
}

function shardKey(kind: SitemapKind, shard: SitemapShard): string {
  return `${SITEMAP_CACHE_PREFIX}${kind}:${shard.bucket}:${shard.page}`;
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
  return catalog[kind].some((entry) => entry.bucket === shard.bucket && entry.page === shard.page);
}

/**
 * One child sitemap, from the cache. A shard the catalog does not list is
 * `absent` — a crawler probing bucket/page numbers gets a cheap 404, never a
 * query.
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

interface CompressedPage {
  xml: CompressedXml;
  lastmod?: string;
}

interface CompressedBucket {
  bucket: number;
  /** One compressed child sitemap per page of the bucket, in page order. */
  pages: CompressedPage[];
}

/**
 * Render and compress one bucket's URLs as as many pages as it needs, noting
 * each URL and its `<lastmod>` in `listed` (what IndexNow compares).
 */
async function compressBucket(
  bucket: number,
  urls: SitemapUrl[],
  listed: Map<string, string | undefined>,
): Promise<CompressedBucket> {
  for (const url of urls) listed.set(url.loc, isoDate(url.lastModified));
  const pages: CompressedPage[] = [];
  for (let page = 0; page * SITEMAP_URL_LIMIT < urls.length; page += 1) {
    const slice = urls.slice(page * SITEMAP_URL_LIMIT, (page + 1) * SITEMAP_URL_LIMIT);
    pages.push({ xml: await compressShard(slice), lastmod: newestLastmod(slice) });
  }
  return { bucket, pages };
}

/** Write compressed buckets to the cache; returns the shards written. */
async function writeBuckets(
  kind: SitemapKind,
  buckets: readonly CompressedBucket[],
): Promise<SitemapCatalogShard[]> {
  const shards: SitemapCatalogShard[] = [];
  for (const { bucket, pages } of buckets) {
    for (const [page, { xml, lastmod }] of pages.entries()) {
      const shard = { bucket, page };
      await sitemapCache.set(shardKey(kind, shard), xml);
      shards.push(lastmod ? { ...shard, lastmod } : shard);
    }
  }
  return shards;
}

/** Actor rows read per statement while listing remote profiles. */
export const REMOTE_PROFILE_PAGE_SIZE = 5_000;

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
 * `posts_owner_chrono_idx` newest-first and one of `federated_actors_oxy_user_id_idx`),
 * never one read of every eligible post. No Oxy call: the handle is the one Oxy
 * gave this source (`network_acct`), and a remote account is never a channel, so
 * the URL is `/@<handle>` (`canonicalProfilePath`).
 */
export async function readRemoteProfilePage(
  afterId: string | null,
  limit: number = REMOTE_PROFILE_PAGE_SIZE,
): Promise<RemoteProfileRow[]> {
  return remoteProfilePageQuery(getDb(), afterId, limit);
}

/** The statement {@link readRemoteProfilePage} runs, on any query builder (EXPLAIN reads it too). */
export function remoteProfilePageQuery(
  db: Pick<ReturnType<typeof getDb>, 'select'>,
  afterId: string | null,
  limit: number,
) {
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
    order by ${qualified(posts.createdAt)} desc limit 1)`;
  return db
    .select({
      id: actor.id,
      oxyUserId: sql<string>`${actor.oxyUserId}`,
      handle: actor.networkAcct,
      lastModified: newestPost,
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

/**
 * Every listable remote profile's URL, read page by page. One account may have
 * several actor rows (two transports of one person); it is listed once.
 */
async function remoteProfileUrls(): Promise<{ urls: SitemapUrl[]; actors: number }> {
  const urls: SitemapUrl[] = [];
  const seen = new Set<string>();
  let afterId: string | null = null;
  let actors = 0;
  for (;;) {
    const page = await readRemoteProfilePage(afterId);
    actors += page.length;
    for (const row of page) {
      if (!row.lastModified || !row.handle || !REMOTE_HANDLE_RE.test(row.handle)) continue;
      if (seen.has(row.oxyUserId)) continue;
      seen.add(row.oxyUserId);
      urls.push({
        loc: `${config.web.origin}${canonicalProfilePath({ username: row.handle, isFederated: true })}`,
        lastModified: row.lastModified,
      });
    }
    if (page.length < REMOTE_PROFILE_PAGE_SIZE) break;
    afterId = page[page.length - 1].id;
  }
  return { urls, actors };
}

interface ProfileRow {
  bucket: number;
  oxyUserId: string | null;
  lastModified: Date | string | null;
}

/**
 * Every profile sitemap: Mention's own profiles, from ONE grouped read of the
 * eligible LOCAL posts resolved through Oxy, then the remote ones, read page by
 * page from `federated_actors` ({@link remoteProfileUrls}). Returns the pages
 * written and the local authors Oxy resolved as publicly listable, which is
 * exactly the author set the post sitemaps may list (they list local posts only).
 */
async function buildProfileSitemaps(listed: Map<string, string | undefined>): Promise<{
  pages: SitemapCatalogShard[];
  listable: Set<string>;
  authors: number;
  remoteProfiles: number;
}> {
  const bucket = stableBucket(posts.oxyUserId);
  const rows: ProfileRow[] = await getDb()
    // A profile page shows its newest posts, so it changed when one was published.
    .select({ bucket, oxyUserId: posts.oxyUserId, lastModified: max(posts.createdAt) })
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
  // Defensive: a local post's author is a local account. A federated profile
  // is listed from its actor row below, never from here.
  const userById = new Map(
    users
      .filter((user) => user.username && !isFederatedProfile(user))
      .map((user) => [user.id, user]),
  );

  const urlsByBucket = new Map<number, SitemapUrl[]>();
  for (const row of rows) {
    const user = row.oxyUserId ? userById.get(row.oxyUserId) : undefined;
    if (!user) continue;
    const urls = urlsByBucket.get(row.bucket) ?? [];
    urls.push({
      loc: `${config.web.origin}${canonicalProfilePath(user)}`,
      lastModified: newestLastmod([
        { loc: '', lastModified: user.updatedAt ?? undefined },
        { loc: '', lastModified: row.lastModified ?? undefined },
      ]),
    });
    urlsByBucket.set(row.bucket, urls);
  }

  // Remote profiles follow Mention's own in the one bucket, in actor id order,
  // so a newly known account lands on the last page.
  const remote = await remoteProfileUrls();
  if (remote.urls.length > 0) {
    urlsByBucket.set(0, [...(urlsByBucket.get(0) ?? []), ...remote.urls]);
  }

  const buckets: CompressedBucket[] = [];
  for (const bucketId of [...urlsByBucket.keys()].sort((a, b) => a - b)) {
    buckets.push(await compressBucket(bucketId, urlsByBucket.get(bucketId) ?? [], listed));
  }
  const pages = await writeBuckets('profiles', buckets);
  return {
    pages,
    listable: new Set(userById.keys()),
    authors: ids.length,
    remoteProfiles: remote.urls.length,
  };
}

interface PostStreamRow {
  bucket: number;
  id: string;
  oxy_user_id: string | null;
  /** When the page's content last changed: its creation, or its last edit. */
  modified_at: Date | string | null;
  /** The post's image media ids, in order (withheld ones excluded). */
  image_refs: string[] | null;
}

/** A post's image media as absolute URLs, the way its page renders them. */
function sitemapImageUrls(refs: readonly string[] | null): string[] | undefined {
  const urls = (refs ?? [])
    .map((ref) => resolveMediaRef(ref).url)
    .filter((url) => /^https?:\/\//i.test(url));
  return urls.length ? urls : undefined;
}

/**
 * Every post sitemap, from ONE read streamed in bucket order: at most one
 * bucket's URLs are held in memory at a time, never the ~1.4M eligible rows.
 *
 * A finished bucket is compressed inside the cursor callback and kept, and the
 * cache is written only after the read's transaction has ended. Writing inside
 * the callback held the connection, its snapshot and its sorted result open
 * across 64 rounds of Redis I/O, which the database counts as `ClientRead` time
 * on a connection nobody else can use. What is kept is the compressed XML, a few
 * hundred KB a bucket.
 */
async function buildPostSitemaps(
  listable: Set<string>,
  listed: Map<string, string | undefined>,
): Promise<{ pages: SitemapCatalogShard[]; rows: number }> {
  const bucket = stableBucket(posts.id);
  const query = getDb()
    .select({
      bucket: sql<number>`${bucket}`.as('bucket'),
      id: posts.id,
      oxyUserId: posts.oxyUserId,
      // `updated_at` moves on every like and counter write (and a 2026-10-20
      // backfill stamped most rows), so it is not when the page changed. Google
      // ignores a sitemap's lastmod once it proves inaccurate.
      modifiedAt:
        sql<string>`case when ${posts.isEdited} then ${posts.updatedAt} else ${posts.createdAt} end`.as(
          'modified_at',
        ),
      imageRefs: sql<
        string[] | null
      >`(select array_agg(pm.media_id order by pm.position) from post_media pm where pm.post_id = ${posts.id} and pm.type = 'image' and pm.withheld is null)`.as(
        'image_refs',
      ),
    })
    .from(posts)
    .leftJoin(userSettings, eq(userSettings.oxyUserId, posts.oxyUserId))
    // A boost's page repeats its original and is `noindex`; the original is
    // the URL to list. A federated post is a copy and is `noindex` too.
    .where(and(publicSeoPost(), localPost(), isNull(posts.repostOf)))
    .orderBy(asc(bucket), asc(posts.id))
    .toSQL();

  const buckets: CompressedBucket[] = [];
  let currentBucket: number | null = null;
  let urls: SitemapUrl[] = [];
  let rows = 0;

  const flush = async (): Promise<void> => {
    if (currentBucket !== null && urls.length > 0) {
      buckets.push(await compressBucket(currentBucket, urls, listed));
    }
    urls = [];
  };

  const consume = async (batch: PostStreamRow[]): Promise<void> => {
    for (const row of batch) {
      rows += 1;
      if (row.bucket !== currentBucket) {
        await flush();
        currentBucket = row.bucket;
      }
      if (row.oxy_user_id && listable.has(row.oxy_user_id)) {
        const images = sitemapImageUrls(row.image_refs);
        urls.push({
          loc: `${config.web.origin}/p/${encodeURIComponent(row.id)}`,
          lastModified: row.modified_at ?? undefined,
          ...(images ? { images } : {}),
        });
      }
    }
  };

  await getPostgresClient().begin('read only', async (tx) => {
    // A cursor tells the planner only the first rows matter (`cursor_tuple_fraction`
    // defaults to 0.1), which prices an ordered index walk over a sort — and on
    // this table that walk fetches ~1.4M heap rows in hash order, i.e. at random.
    // Every row is read here, so plan for all of them: measured in production
    // (2026-09-25) the scan-and-sort plan is 11.2 s for the whole set.
    await tx.unsafe('set local cursor_tuple_fraction = 1');
    // postgres.js (3.4.x) awaits the callback for every FULL batch, but calls it
    // WITHOUT awaiting for the final partial one (`CommandComplete` in its
    // connection.js), so the cursor resolves while that batch is still being
    // consumed. Chaining the batches here, and awaiting the chain, is what
    // makes "the stream is done" true before the last bucket is flushed.
    let chain: Promise<void> = Promise.resolve();
    await tx
      .unsafe<PostStreamRow[]>(query.sql, query.params as never[])
      .cursor(POST_STREAM_BATCH, (batch) => {
        chain = chain.then(() => consume(batch));
        // Handled here so the final, unawaited batch cannot surface as an
        // unhandled rejection; `await chain` below still throws it.
        chain.catch(() => undefined);
        return chain;
      });
    await chain;
  });
  await flush();
  return { pages: await writeBuckets('posts', buckets), rows };
}

export interface SitemapBuildReport {
  profilePages: number;
  postPages: number;
  authors: number;
  /** Remote profiles listed (one per account). */
  remoteProfiles: number;
  postRows: number;
  durationMs: number;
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
 * Every URL the published sitemaps list, with its `<lastmod>`: what this build
 * replaces, and what IndexNow compares it with. Empty before the first build.
 */
export async function readListedUrls(): Promise<Map<string, string | undefined>> {
  const listed = new Map<string, string | undefined>();
  const catalog = await readSitemapCatalog();
  if (!catalog) return listed;
  for (const kind of ['profiles', 'posts'] as const) {
    for (const shard of catalog[kind]) {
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

/**
 * Build and publish every sitemap. The catalog is written LAST, so the index
 * never names a child sitemap this build has not written; a build that fails
 * part-way leaves the previous catalog and its children serving.
 */
export async function buildAllSitemaps(): Promise<SitemapBuildReport> {
  const startedAt = Date.now();
  const indexNowKey = config.indexNow.key;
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
  const catalog: SitemapCatalog = {
    profiles: profiles.pages,
    posts: postSitemaps.pages,
    builtAt: new Date().toISOString(),
  };
  await sitemapCache.set(CATALOG_KEY, catalog);
  const indexNow =
    indexNowKey && previous ? await submitChangedUrls(indexNowKey, previous, listed) : undefined;
  return {
    profilePages: profiles.pages.length,
    postPages: postSitemaps.pages.length,
    authors: profiles.authors,
    remoteProfiles: profiles.remoteProfiles,
    postRows: postSitemaps.rows,
    durationMs: Date.now() - startedAt,
    ...(indexNow ? { indexNow } : {}),
  };
}

/** Whether the cached sitemaps are missing or older than {@link SITEMAP_REFRESH_MS}. */
export async function sitemapsAreDue(now: number = Date.now()): Promise<boolean> {
  const catalog = await readSitemapCatalog();
  if (!catalog?.builtAt) return true;
  const builtAt = Date.parse(catalog.builtAt);
  return !Number.isFinite(builtAt) || now - builtAt >= SITEMAP_REFRESH_MS;
}

/** Build and publish every sitemap if {@link sitemapsAreDue}; null when they were fresh. */
export async function buildSitemapsIfDue(
  now: number = Date.now(),
): Promise<SitemapBuildReport | null> {
  if (!(await sitemapsAreDue(now))) return null;
  return buildAllSitemaps();
}
