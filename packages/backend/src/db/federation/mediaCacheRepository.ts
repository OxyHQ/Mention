/**
 * `federated_media_cache` — the activity-based S3 cache for remote media.
 *
 * Three callers, and they do not share a failure posture, so the return types
 * here are deliberately not uniform:
 *
 *  - The **proxy read path** (`mediaCache/cacheStore.ts`) runs inside a user's
 *    request. A wrong answer costs a cache hit and the user sees a slower
 *    response, so it fails soft.
 *  - The **worker** and the **eviction job** are unattended background sweeps.
 *    Nothing is watching them, and both of their empty answers ("no entry is
 *    due", "nothing is evictable") are indistinguishable from a healthy idle
 *    run — so nothing here converts a failure into an empty result. A query
 *    that cannot answer throws and the sweep's own logging reports it.
 *
 * `remote_url` is the cache key and is never rewritten; `id` exists only so the
 * purge script has a stable paging key.
 */

import {
  and,
  asc,
  desc,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  lte,
  not,
  or,
  sql,
  type SQL,
  type SQLWrapper,
} from 'drizzle-orm';
import { getDb, type DatabaseOrTransaction } from '../postgres';
import {
  type FEDERATED_MEDIA_CACHE_STATES,
  federatedActors,
  federatedMediaCache,
} from '../schema/federation';
import { postMedia, postVariantMedia } from '../schema/postContent';
import { posts } from '../schema/posts';

/** Lifecycle state of one remote media URL. See `db/schema/federation.ts`. */
export type FederatedMediaCacheState = (typeof FEDERATED_MEDIA_CACHE_STATES)[number];

const ACCESS_REFRESH_INTERVAL_MS = 60_000;

/** The projection the proxy needs to decide how to serve a URL. */
export interface MediaCacheServeRow {
  state: FederatedMediaCacheState;
  accessRefreshDue: boolean;
  oxyFileId?: string;
  posterFileId?: string;
  contentType?: string;
}

/** The projection the eviction job needs to release an entry's S3 objects. */
export interface MediaCacheEvictionCandidate {
  remoteUrl: string;
  oxyFileId?: string;
  posterFileId?: string;
}

/** The projection the purge script needs to release an entry's S3 objects. */
export interface MediaCacheFileRow {
  remoteUrl: string;
  oxyFileId?: string;
  posterFileId?: string;
}

/** What the media cache newly stored for a URL. */
export interface CachedMediaFacts {
  oxyFileId: string;
  posterFileId?: string;
  contentType: string;
  sizeBytes: number;
}

/** `null` columns reach the application as `undefined`, matching the old DTOs. */
function optional(value: string | null): string | undefined {
  return value ?? undefined;
}

/** The current cache row for a remote URL, or `undefined` when there is none. */
export async function lookupMediaCacheRow(
  remoteUrl: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<MediaCacheServeRow | undefined> {
  const [row] = await db
    .select({
      state: federatedMediaCache.state,
      lastAccessedAt: federatedMediaCache.lastAccessedAt,
      oxyFileId: federatedMediaCache.oxyFileId,
      posterFileId: federatedMediaCache.posterFileId,
      contentType: federatedMediaCache.contentType,
    })
    .from(federatedMediaCache)
    .where(eq(federatedMediaCache.remoteUrl, remoteUrl))
    .limit(1);

  if (!row) return undefined;
  return {
    state: row.state,
    accessRefreshDue: row.lastAccessedAt.getTime() <= Date.now() - ACCESS_REFRESH_INTERVAL_MS,
    oxyFileId: optional(row.oxyFileId),
    posterFileId: optional(row.posterFileId),
    contentType: optional(row.contentType),
  };
}

/** The holders of one URL read by {@link findPostMediaHolders}. */
const MEDIA_HOLDER_LIMIT = 20;

/** A post holding a URL as its media: how it stores the item, and whose it is. */
export interface PostMediaHolder {
  /** `false` when the bytes were deliberately left at the origin; null when not recorded. */
  cachedFromFederation: boolean | null;
  actorUri: string | null;
}

/** Posts whose shared media names `remoteUrl` (`post_media_media_id_idx`), bounded. */
export async function findPostMediaHolders(
  remoteUrl: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<PostMediaHolder[]> {
  return db
    .select({
      cachedFromFederation: postMedia.cachedFromFederation,
      actorUri: posts.federationActorUri,
    })
    .from(postMedia)
    .innerJoin(posts, eq(posts.id, postMedia.postId))
    .where(eq(postMedia.mediaId, remoteUrl))
    .limit(MEDIA_HOLDER_LIMIT);
}

/**
 * Forget that these posts' media was deliberately left at the origin, so a later
 * view may queue a copy of it. The stored items keep their remote URLs.
 */
export async function clearOriginOnlyMedia(
  postIds: readonly string[],
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  if (postIds.length === 0) return;
  await db
    .update(postMedia)
    .set({ cachedFromFederation: null })
    .where(and(inArray(postMedia.postId, [...postIds]), eq(postMedia.cachedFromFederation, false)));
}

/** Refresh an existing row at most once per interval across all API tasks. */
export async function touchMediaCacheAccess(
  remoteUrl: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  const now = new Date();
  await db
    .update(federatedMediaCache)
    .set({ lastAccessedAt: now })
    .where(
      and(
        eq(federatedMediaCache.remoteUrl, remoteUrl),
        lte(
          federatedMediaCache.lastAccessedAt,
          new Date(now.getTime() - ACCESS_REFRESH_INTERVAL_MS),
        ),
      ),
    );
}

/**
 * Insert a pending URL or consider the existing row under its write lock.
 * Rearm failed or evicted URLs and preserve any active attempt's backoff.
 */
export async function recordMediaCacheAccess(
  remoteUrl: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  const now = new Date();
  const rearm = inArray(federatedMediaCache.state, ['evicted', 'failed']);
  await db
    .insert(federatedMediaCache)
    .values({ remoteUrl, state: 'pending', failCount: 0, lastAccessedAt: now })
    .onConflictDoUpdate({
      target: federatedMediaCache.remoteUrl,
      set: {
        state: sql`case when ${rearm} then 'pending' else ${federatedMediaCache.state} end`,
        lastAccessedAt: sql`greatest(${federatedMediaCache.lastAccessedAt}, excluded.last_accessed_at)`,
        failCount: sql`case when ${rearm} then 0 else ${federatedMediaCache.failCount} end`,
        nextAttemptAt: sql`case when ${rearm} then null else ${federatedMediaCache.nextAttemptAt} end`,
      },
      setWhere: or(
        rearm,
        lte(
          federatedMediaCache.lastAccessedAt,
          new Date(now.getTime() - ACCESS_REFRESH_INTERVAL_MS),
        ),
      ),
    });
}

/** Mark a URL permanently un-cacheable; the proxy stays in remote-stream mode. */
export async function markMediaCacheFailed(
  remoteUrl: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  await db
    .update(federatedMediaCache)
    .set({ state: 'failed', nextAttemptAt: null })
    .where(eq(federatedMediaCache.remoteUrl, remoteUrl));
}

/**
 * Mark a URL cached, recording what was stored.
 *
 * `poster_file_id` is written UNCONDITIONALLY, including as `null` when this
 * attempt produced no poster. The row describes the bytes that are in S3 right
 * now, so leaving a previous attempt's poster id in place would point at an
 * object this entry no longer owns.
 */
export async function markMediaCacheCached(
  remoteUrl: string,
  facts: CachedMediaFacts,
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  await db
    .update(federatedMediaCache)
    .set({
      state: 'cached',
      oxyFileId: facts.oxyFileId,
      posterFileId: facts.posterFileId ?? null,
      contentType: facts.contentType,
      sizeBytes: facts.sizeBytes,
      cachedAt: new Date(),
      failCount: 0,
      nextAttemptAt: null,
    })
    .where(eq(federatedMediaCache.remoteUrl, remoteUrl));
}

/**
 * Increment `fail_count` and return the new value.
 *
 * @returns The incremented count, or `null` when no row matched — which the
 *   caller must treat as "the row went away", never as a count of zero.
 */
export async function incrementMediaCacheFailCount(
  remoteUrl: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<number | null> {
  const [row] = await db
    .update(federatedMediaCache)
    .set({ failCount: sql`${federatedMediaCache.failCount} + 1` })
    .where(eq(federatedMediaCache.remoteUrl, remoteUrl))
    .returning({ failCount: federatedMediaCache.failCount });
  return row?.failCount ?? null;
}

/** Hold a URL back from the worker until `nextAttemptAt`. */
export async function scheduleMediaCacheRetry(
  remoteUrl: string,
  nextAttemptAt: Date,
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  await db
    .update(federatedMediaCache)
    .set({ nextAttemptAt })
    .where(eq(federatedMediaCache.remoteUrl, remoteUrl));
}

/**
 * The `pending` URLs whose backoff has elapsed, most recently accessed first.
 *
 * A row that has never been attempted has a `null` `next_attempt_at` and is due
 * immediately, so the predicate is two alternatives (`<= now`, null).
 */
export async function findDueMediaCacheEntries(
  limit: number,
  db: DatabaseOrTransaction = getDb(),
): Promise<string[]> {
  const rows = await db
    .select({ remoteUrl: federatedMediaCache.remoteUrl })
    .from(federatedMediaCache)
    .where(
      and(
        eq(federatedMediaCache.state, 'pending'),
        or(
          lte(federatedMediaCache.nextAttemptAt, new Date()),
          isNull(federatedMediaCache.nextAttemptAt),
        ),
      ),
    )
    .orderBy(desc(federatedMediaCache.lastAccessedAt))
    .limit(limit);
  return rows.map((row) => row.remoteUrl);
}

/** The public native post and owner policy shared by cache claims and durable replacements. */
export function eligibleBlueskyVideoHolders(
  db: DatabaseOrTransaction,
  remoteUrl: string | SQLWrapper,
  target?: SQL,
) {
  return db
    .select({
      postId: posts.id,
      ownerOxyUserId: federatedActors.oxyUserId,
      activityId: posts.federationActivityId,
    })
    .from(postMedia)
    .innerJoin(posts, eq(posts.id, postMedia.postId))
    .innerJoin(
      federatedActors,
      and(
        eq(federatedActors.uri, posts.federationActorUri),
        eq(federatedActors.oxyUserId, posts.oxyUserId),
      ),
    )
    .where(
      and(
        eq(postMedia.mediaId, remoteUrl),
        eq(postMedia.type, 'video'),
        isNull(postMedia.cachedFromFederation),
        isNull(postMedia.withheld),
        eq(posts.status, 'published'),
        eq(posts.visibility, 'public'),
        sql`starts_with(${posts.federationActivityId}, 'at://' || ${posts.federationActorUri} || '/app.bsky.feed.post/')`,
        eq(federatedActors.protocol, 'atproto'),
        eq(federatedActors.suspended, false),
        eq(federatedActors.requiresSignIn, false),
        target,
      ),
    );
}

/**
 * Reserve at most one recently viewed cached MP4 for durable repair. Filter
 * the indexed recent window before taking a candidate, so newer unrelated
 * entries cannot hide an eligible video. The atomic update sets a per-copy
 * repair cooldown while the pending worker keeps its own backoff.
 */
export async function claimCachedBlueskyVideo(
  options: { blobPath: string; viewedSince: Date; now: Date; retryAfter: Date; maxBytes: number },
  db: DatabaseOrTransaction = getDb(),
): Promise<{ remoteUrl: string; oxyFileId: string } | null> {
  const { blobPath, viewedSince, now, retryAfter, maxBytes } = options;
  // A cooldown set by the former one-day sweep can outlive this shorter
  // schedule. Pending downloads use their own backoff and never enter here.
  const retryDue = or(
    isNull(federatedMediaCache.nextAttemptAt),
    lte(federatedMediaCache.nextAttemptAt, now),
    gt(
      federatedMediaCache.nextAttemptAt,
      new Date(retryAfter.getTime() + (retryAfter.getTime() - now.getTime())),
    ),
  );
  const [row] = await db
    .select({
      id: federatedMediaCache.id,
      remoteUrl: federatedMediaCache.remoteUrl,
      oxyFileId: federatedMediaCache.oxyFileId,
    })
    .from(federatedMediaCache)
    .where(
      and(
        eq(federatedMediaCache.state, 'cached'),
        gt(federatedMediaCache.lastAccessedAt, viewedSince),
        eq(federatedMediaCache.contentType, 'video/mp4'),
        gt(federatedMediaCache.sizeBytes, 0),
        lte(federatedMediaCache.sizeBytes, maxBytes),
        like(federatedMediaCache.remoteUrl, `%${blobPath}?did=%`),
        isNotNull(federatedMediaCache.oxyFileId),
        retryDue,
        exists(eligibleBlueskyVideoHolders(db, federatedMediaCache.remoteUrl)),
      ),
    )
    .orderBy(desc(federatedMediaCache.lastAccessedAt))
    .limit(1);
  if (!row?.oxyFileId) return null;

  const [claimed] = await db
    .update(federatedMediaCache)
    .set({ nextAttemptAt: retryAfter })
    .where(
      and(
        eq(federatedMediaCache.id, row.id),
        eq(federatedMediaCache.state, 'cached'),
        eq(federatedMediaCache.oxyFileId, row.oxyFileId),
        retryDue,
      ),
    )
    .returning({ id: federatedMediaCache.id });
  return claimed ? { remoteUrl: row.remoteUrl, oxyFileId: row.oxyFileId } : null;
}

/**
 * Whether a post still shows `remoteUrl` as its media: the cache copy is then
 * the only copy of bytes a live post needs (the origin's URL may have expired),
 * so it is never evicted. Posts are deleted with their media rows, so a row
 * here is a live post. Through `post_media_media_id_idx` and
 * `post_variant_media_media_id_idx`.
 */
function heldByPost(db: DatabaseOrTransaction, remoteUrl: SQLWrapper): SQL {
  return or(
    exists(db.select({ one: sql`1` }).from(postMedia).where(eq(postMedia.mediaId, remoteUrl))),
    exists(
      db
        .select({ one: sql`1` })
        .from(postVariantMedia)
        .where(eq(postVariantMedia.mediaId, remoteUrl)),
    ),
  ) as SQL;
}

/**
 * `cached` entries idle since before `cutoff`, oldest access first, that no
 * post still shows ({@link heldByPost}).
 */
export async function findEvictableMediaCacheEntries(
  cutoff: Date,
  limit: number,
  db: DatabaseOrTransaction = getDb(),
): Promise<MediaCacheEvictionCandidate[]> {
  // The latest access can be one refresh interval ahead of the persisted time.
  const recordedCutoff = new Date(cutoff.getTime() - ACCESS_REFRESH_INTERVAL_MS);
  const rows = await db
    .select({
      remoteUrl: federatedMediaCache.remoteUrl,
      oxyFileId: federatedMediaCache.oxyFileId,
      posterFileId: federatedMediaCache.posterFileId,
    })
    .from(federatedMediaCache)
    .where(
      and(
        eq(federatedMediaCache.state, 'cached'),
        lt(federatedMediaCache.lastAccessedAt, recordedCutoff),
        not(heldByPost(db, federatedMediaCache.remoteUrl)),
      ),
    )
    .orderBy(asc(federatedMediaCache.lastAccessedAt))
    .limit(limit);

  return rows.map((row) => ({
    remoteUrl: row.remoteUrl,
    oxyFileId: optional(row.oxyFileId),
    posterFileId: optional(row.posterFileId),
  }));
}

/**
 * Transition a `cached` entry to `evicted`, clearing what described the bytes.
 *
 * The row is KEPT so a later access re-enqueues it rather than re-discovering
 * the URL. The `state = 'cached'` term is what keeps this safe against an entry
 * that was re-cached between the sweep's read and this write.
 *
 * @returns Whether the row was still `cached` (and is now `evicted`).
 */
export async function markMediaCacheEvicted(
  remoteUrl: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<boolean> {
  const evicted = await db
    .update(federatedMediaCache)
    .set({
      state: 'evicted',
      oxyFileId: null,
      posterFileId: null,
      cachedAt: null,
      sizeBytes: null,
      nextAttemptAt: null,
    })
    .where(
      and(eq(federatedMediaCache.remoteUrl, remoteUrl), eq(federatedMediaCache.state, 'cached')),
    )
    .returning({ id: federatedMediaCache.id });
  return evicted.length > 0;
}

/** The rows for a batch of URLs, with the file ids the purge script must release. */
export async function findMediaCacheRowsByUrls(
  remoteUrls: readonly string[],
  db: DatabaseOrTransaction = getDb(),
): Promise<MediaCacheFileRow[]> {
  if (remoteUrls.length === 0) return [];
  const rows = await db
    .select({
      remoteUrl: federatedMediaCache.remoteUrl,
      oxyFileId: federatedMediaCache.oxyFileId,
      posterFileId: federatedMediaCache.posterFileId,
    })
    .from(federatedMediaCache)
    .where(inArray(federatedMediaCache.remoteUrl, [...remoteUrls]));

  return rows.map((row) => ({
    remoteUrl: row.remoteUrl,
    oxyFileId: optional(row.oxyFileId),
    posterFileId: optional(row.posterFileId),
  }));
}

/** How many rows a delete of these URLs would remove. Used by `DRY_RUN`. */
export async function countMediaCacheRowsByUrls(
  remoteUrls: readonly string[],
  db: DatabaseOrTransaction = getDb(),
): Promise<number> {
  if (remoteUrls.length === 0) return 0;
  const rows = await db
    .select({ id: federatedMediaCache.id })
    .from(federatedMediaCache)
    .where(inArray(federatedMediaCache.remoteUrl, [...remoteUrls]));
  return rows.length;
}

/** Remove the rows for these URLs. Returns how many were removed. */
export async function deleteMediaCacheRowsByUrls(
  remoteUrls: readonly string[],
  db: DatabaseOrTransaction = getDb(),
): Promise<number> {
  if (remoteUrls.length === 0) return 0;
  const removed = await db
    .delete(federatedMediaCache)
    .where(inArray(federatedMediaCache.remoteUrl, [...remoteUrls]))
    .returning({ id: federatedMediaCache.id });
  return removed.length;
}

/**
 * One `id`-ordered page of the whole table, for the purge script's sweep.
 *
 * `id` is `text` holding an ObjectId hex OR a uuid v7 (`@oxy.so/db`), so this
 * order is NOT chronological — but a keyset scan only needs a total order that
 * agrees between `>` and `ORDER BY`, which it does, and this phase sweeps the
 * whole table rather than reading recency off it.
 */
export async function pageMediaCacheRows(
  afterId: string | null,
  limit: number,
  db: DatabaseOrTransaction = getDb(),
): Promise<Array<{ id: string; remoteUrl: string }>> {
  return db
    .select({ id: federatedMediaCache.id, remoteUrl: federatedMediaCache.remoteUrl })
    .from(federatedMediaCache)
    .where(afterId === null ? undefined : gt(federatedMediaCache.id, afterId))
    .orderBy(asc(federatedMediaCache.id))
    .limit(limit);
}
