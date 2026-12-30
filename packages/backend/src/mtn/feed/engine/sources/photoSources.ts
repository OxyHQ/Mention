/**
 * The photos feed's sources (`photos` descriptor, the TV screensaver): trending
 * photos for everyone, and the photos of the accounts a signed-in reader follows.
 * What counts as a photo is `mtn/feed/photos.ts`.
 *
 * Both read PUBLIC, published, sensitive-free thread roots that are not reposts
 * or collapsed cross-posts, whoever the reader is: the screensaver shows a photo
 * to whoever is in the room, so neither the reader's sensitive-content opt-in nor
 * a follow widens what it may show.
 *
 * No reader-language predicate: a photo is read by looking at it, and the
 * screensaver draws no caption.
 */

import { MtnConfig, PostVisibility } from '@mention/shared-types';
import { and, eq, gte, inArray, lte, type SQL } from 'drizzle-orm';
import { getDb } from '../../../../db/postgres';
import { posts } from '../../../../db/schema';
import { assemblePostRecords } from '../../../../db/posts/postRepository';
import { selectPostsByEngagementRank } from '../../../../db/posts/engagementRankScan';
import {
  authorNotInSql,
  excludeSeenSql,
  notARepostSql,
  notCollapsedCrosspostSql,
} from '../../../../utils/feedQueryBuilder';
import { fetchWithRecencyFallback } from '../../../../utils/feedUtils';
import { LocalTtlCache } from '../../../../utils/localTtlCache';
import { logger } from '../../../../utils/logger';
import { followedAuthorsSql } from '../../../../utils/postAuthorship';
import { chronoOrderBy } from '../../CursorBuilder';
import { discoverySafeSql } from '../../feedSafety';
import { audienceSql } from '../../feedLanguage';
import {
  PHOTO_ORIENTATIONS,
  carriesPhotoSql,
  interleaveOrientations,
  type PhotoOrientation,
} from '../../photos';
import type { CandidatePost, FeedEngineContext, SourceModule } from '../types';

/** How many trending photos of each orientation the shared pool holds. */
export const TRENDING_PHOTOS_PER_ORIENTATION = 200;

/**
 * How long the trending pool is kept. It is the same for every reader, so one
 * process reads it twice (once per orientation) every five minutes, however many
 * screensavers are running; a photo's engagement does not move faster than that.
 */
export const TRENDING_PHOTO_POOL_TTL_MS = 5 * 60 * 1000;

/** How far back the followed accounts' photos are read. */
export const FOLLOWED_PHOTOS_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/** One entry of the trending pool: who posted it and which way it stands. */
export interface TrendingPhoto {
  id: string;
  authorId: string | null;
  orientation: PhotoOrientation;
  /**
   * The post is targeted at languages or quotes another post, so a reader's
   * audience gate may drop it (`audienceSql`). Only these entries are checked per
   * reader before the pick, so the cap is spent on photos this reader is shown.
   */
  audienced?: boolean;
}

/** What every photo source reads, whatever else it narrows by. */
function photoPostConditions(): SQL[] {
  return [
    eq(posts.visibility, PostVisibility.PUBLIC),
    eq(posts.status, 'published'),
    notCollapsedCrosspostSql(),
    notARepostSql(),
    discoverySafeSql(),
  ];
}

/** The authors this reader is not shown: blocked, muted and hidden. */
export function excludedPhotoAuthors(ctx: FeedEngineContext): Set<string> {
  return new Set([
    ...(ctx.excludedAuthorIds ?? []),
    ...(ctx.viewerPrivacy?.blockedIds ?? []),
    ...(ctx.userBehavior?.hiddenAuthors ?? []),
    ...(ctx.userBehavior?.mutedAuthors ?? []),
    ...(ctx.userBehavior?.blockedAuthors ?? []),
  ]);
}

/**
 * The most engaged photos of one orientation: the last week's, widened to the
 * last month and then to everything when a week does not hold enough, so a quiet
 * instance still has a pool.
 */
async function readTrendingPhotos(orientation: PhotoOrientation): Promise<TrendingPhoto[]> {
  const where = and(...photoPostConditions(), carriesPhotoSql(orientation)) as SQL;
  const rows = await fetchWithRecencyFallback(TRENDING_PHOTOS_PER_ORIENTATION, (since) =>
    selectPostsByEngagementRank({
      lane: 'photos',
      where,
      window: { since },
      isReply: false,
      tiebreak: 'createdAt',
      limit: TRENDING_PHOTOS_PER_ORIENTATION,
    }),
  );
  return rows.map((row) => ({
    id: row.id,
    authorId: row.oxyUserId ?? null,
    orientation,
    audienced: row.audienceLanguages != null || row.quoteOf != null,
  }));
}

/** Both orientations' trending photos, alternating, each in engagement order. */
export async function readTrendingPhotoPool(): Promise<TrendingPhoto[]> {
  const lanes = await Promise.all(PHOTO_ORIENTATIONS.map(readTrendingPhotos));
  // A post with photos of both orientations is in both lanes; it is kept once.
  const merged: TrendingPhoto[] = [];
  const kept = new Set<string>();
  for (const photo of lanes.flat()) {
    if (kept.has(photo.id)) continue;
    kept.add(photo.id);
    merged.push(photo);
  }
  // The two lanes are read separately so a feed of tall phone photos still has
  // wide ones to mix in; interleaving them keeps each lane's engagement order.
  return interleaveOrientations(merged, (photo) => photo.orientation);
}

const trendingPhotoPool = new LocalTtlCache<TrendingPhoto[]>({
  ttlMs: TRENDING_PHOTO_POOL_TTL_MS,
  maxEntries: 1,
});

/**
 * The last pool read, served while a new read fails: a screensaver keeps showing
 * photos five minutes old rather than none.
 */
let lastTrendingPhotoPool: TrendingPhoto[] | undefined;

/** Test seam: forget the cached pool. */
export function resetTrendingPhotoPool(): void {
  trendingPhotoPool.delete('pool');
  lastTrendingPhotoPool = undefined;
}

/**
 * The shared pool: cached per process, one read in flight at a time. A failed
 * read with no earlier pool to fall back on rejects, so the page answers 503
 * rather than an empty page the anonymous cache would keep.
 */
async function loadTrendingPhotoPool(): Promise<TrendingPhoto[]> {
  try {
    return await trendingPhotoPool.getOrLoad('pool', async () => {
      const pool = await readTrendingPhotoPool();
      lastTrendingPhotoPool = pool;
      return pool;
    });
  } catch (error) {
    if (!lastTrendingPhotoPool) throw error;
    logger.warn('[photos] trending photo pool read failed; serving the previous pool', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
    return lastTrendingPhotoPool;
  }
}

/**
 * This reader's next `cap` trending photos: the pool's order, without what the
 * reader has been shown and without authors they blocked, muted or hid.
 */
export function pickTrendingPhotos(
  pool: readonly TrendingPhoto[],
  ctx: FeedEngineContext,
  cap: number,
): TrendingPhoto[] {
  const seen = new Set(ctx.seenPostIds ?? []);
  const excluded = excludedPhotoAuthors(ctx);
  const picked: TrendingPhoto[] = [];
  for (const photo of pool) {
    if (picked.length >= cap) break;
    if (seen.has(photo.id)) continue;
    if (photo.authorId && excluded.has(photo.authorId)) continue;
    picked.push(photo);
  }
  return picked;
}

/**
 * `trendingPhotos`: the shared trending pool, read for this reader.
 *
 * The pool holds ids; the posts are read again here by primary key with the same
 * conditions, so a post made private, deleted or marked sensitive since the pool
 * was read is not served.
 */
export const trendingPhotosSource: SourceModule = {
  id: 'trendingPhotos',
  kind: 'source',
  userComposable: false,
  gather: async (ctx, _params, cap) => {
    const db = getDb();
    const pool = await loadTrendingPhotoPool();
    // The pool is shared by every reader; the audience is this reader's, and it
    // is applied BEFORE the pick so a hidden photo never takes one of `cap` slots.
    // Only the targeted entries and quotes are asked about: one primary-key read,
    // none when the pool holds none or the reader's languages are unknown.
    const audience = audienceSql(ctx);
    const asked = audience ? pool.filter((photo) => photo.audienced).map((photo) => photo.id) : [];
    const shown = asked.length
      ? new Set(
          (
            await db
              .select({ id: posts.id })
              .from(posts)
              .where(and(inArray(posts.id, asked), audience))
          ).map((row) => row.id),
        )
      : undefined;
    const readable = shown ? pool.filter((photo) => !photo.audienced || shown.has(photo.id)) : pool;
    const picked = pickTrendingPhotos(readable, ctx, cap);
    if (picked.length === 0) return [];
    const rows = await db
      .select()
      .from(posts)
      .where(
        and(
          inArray(
            posts.id,
            picked.map((photo) => photo.id),
          ),
          ...photoPostConditions(),
          carriesPhotoSql(),
          // Rechecked with the current rows: an audience changed since the pool.
          audience,
        ),
      );
    const records = await assemblePostRecords(rows, db);
    const byId = new Map(records.map((record) => [record.id, record]));
    return picked.flatMap((photo) => byId.get(photo.id) ?? []);
  },
};

/**
 * `followedPhotos`: the last month's photos of the accounts the reader follows,
 * newest first. Public only, like every photo: a follow does not put a
 * followers-only post on a screen in a shared room.
 */
export const followedPhotosSource: SourceModule = {
  id: 'followedPhotos',
  kind: 'source',
  userComposable: false,
  // TRUSTED: the reader chose these accounts.
  trusted: true,
  gather: async (ctx, _params, cap) => {
    if (!ctx.currentUserId) return [];
    const followingIds = (ctx.followingIds ?? []).slice(
      0,
      MtnConfig.feed.candidateSources.maxAuthorIds,
    );
    if (followingIds.length === 0) return [];
    const asOf = ctx.rankingAsOf ?? Date.now();
    const since = new Date(asOf - FOLLOWED_PHOTOS_WINDOW_MS);
    const db = getDb();
    const rows = await db
      .select()
      .from(posts)
      .where(
        and(
          followedAuthorsSql(followingIds, since),
          ...photoPostConditions(),
          eq(posts.isReply, false),
          gte(posts.createdAt, since),
          ctx.paginationSession ? lte(posts.createdAt, new Date(asOf)) : undefined,
          excludeSeenSql(ctx.seenPostIds ?? []),
          authorNotInSql([...excludedPhotoAuthors(ctx)]),
          carriesPhotoSql(),
          audienceSql(ctx),
        ),
      )
      .orderBy(...chronoOrderBy())
      .limit(cap);
    return assemblePostRecords(rows, db) as Promise<CandidatePost[]>;
  },
};

export const photoSourceModules: SourceModule[] = [trendingPhotosSource, followedPhotosSource];
