/**
 * Video consumption & retention signals backed by Redis and `watch_history`.
 *
 * Bridges two blind spots in the video/clips recommendation loop without
 * requiring schema migrations:
 *  1. Per-video retention aggregates (`video:ret:v1:<postId>`) fed when
 *     viewers make progress in `watchHistory.ts` (once per `(viewer, post)`
 *     for its highest reached progress / completion, preventing repeat-report
 *     pumping). The per-viewer progress that dedupes it lives in ONE hash per
 *     viewer (`video:prog:v2:<viewerId>`, field = post id), so clearing the
 *     history or erasing the account can drop it by the account id alone
 *     ({@link forgetViewerVideoSignals}).
 *  2. Viewer co-watch graph (`watch:session:v1:<viewerId>` ->
 *     `video:cowatch:v1:<postId>`) recording videos a viewer engaged deeply
 *     with in the same trailing session window.
 *  3. Viewer watch profile (`loadViewerWatchProfile`) reading `watch_history`
 *     for completed-video suppression, watched-topic affinities, recent seed
 *     IDs, and preferred duration band (`short` | `medium` | `long`).
 */

import { and, desc, eq, inArray, isNotNull } from 'drizzle-orm';
import { getDb } from '../../db/postgres';
import { postClassificationTopicRefs, posts } from '../../db/schema';
import { watchHistory } from '../../db/schema/watch';
import { getRedisClient } from '../../utils/redis';
import { withRedisFallback } from '../../utils/redisHelpers';
import { logger } from '../../utils/logger';

/** Minimum completion ratio to treat a video as effectively completed. */
export const VIDEO_COMPLETION_RATIO = 0.85;
/** Minimum completion ratio to count as meaningful watch engagement (co-watch / topic inference). */
export const VIDEO_ENGAGED_RATIO = 0.5;
/** Minimum watch ratio samples before retention scoring moves off neutral (1.0). */
export const MIN_RETENTION_SAMPLES = 3;

const RETENTION_PREFIX = 'video:ret:v1:';
const VIEWER_PROGRESS_PREFIX = 'video:prog:v2:';
const VIEWER_SESSION_PREFIX = 'watch:session:v1:';
const COWATCH_PREFIX = 'video:cowatch:v1:';

const RETENTION_TTL_SECONDS = 14 * 24 * 60 * 60; // 14 days
const VIEWER_PROGRESS_TTL_SECONDS = 14 * 24 * 60 * 60;
const VIEWER_SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const COWATCH_TTL_SECONDS = 30 * 24 * 60 * 60;
/** Past this many posts the viewer's progress hash is dropped and starts over. */
const MAX_VIEWER_PROGRESS_POSTS = 2_000;
const MAX_SESSION_SEEDS = 12;
const MAX_COWATCH_NEIGHBORS = 40;
const MAX_WATCH_HISTORY_PROFILE_ROWS = 50;

export type VideoDurationBand = 'short' | 'medium' | 'long';

export interface VideoRetentionStats {
  avgCompletionRatio: number;
  completionRate: number;
  sampleCount: number;
}

export interface ViewerWatchProfile {
  /** Videos the viewer already finished (>= 85% watched) — suppressed on Clips/Watch. */
  completedPostIds: Set<string>;
  /** Recent meaningfully watched videos (newest first) for co-watch expansion. */
  recentSeedIds: string[];
  /** Topic slugs/names inferred from meaningfully watched videos (`topic -> weight 0..1`). */
  watchedTopics: Map<string, number>;
  /** Dominant duration band among engaged/completed videos, if consistent. */
  preferredDurationBand?: VideoDurationBand;
}

export function durationBandOf(
  durationSec: number | null | undefined,
): VideoDurationBand | undefined {
  if (typeof durationSec !== 'number' || !Number.isFinite(durationSec) || durationSec <= 0) {
    return undefined;
  }
  if (durationSec < 60) return 'short';
  if (durationSec < 600) return 'medium';
  return 'long';
}

export function isVideoCompleted(
  positionSec: number,
  durationSec: number | null | undefined,
): boolean {
  if (typeof durationSec !== 'number' || !Number.isFinite(durationSec) || durationSec <= 0) {
    return false;
  }
  return (
    positionSec / durationSec >= VIDEO_COMPLETION_RATIO ||
    (durationSec >= 30 && durationSec - positionSec <= 5)
  );
}

/**
 * Record incremental watch progress for `(viewerId, postId)` into per-video
 * retention aggregates and, when deeply engaged, the co-watch graph.
 *
 * Keeps the viewer's highest observed ratio for the post, and whether its
 * completion and co-watch were already counted, in the field `<postId>` of
 * `video:prog:v2:<viewerId>` (`ratio|completed|cowatched`), so repeated 5s
 * heartbeats update only the positive delta and increment `n` at most once per
 * viewer.
 */
export async function recordVideoWatchSignal(params: {
  viewerId: string;
  postId: string;
  positionSec: number;
  durationSec?: number;
}): Promise<void> {
  const { viewerId, postId, positionSec, durationSec } = params;
  if (
    !viewerId ||
    !postId ||
    typeof durationSec !== 'number' ||
    !Number.isFinite(durationSec) ||
    durationSec <= 0
  ) {
    return;
  }
  const ratio = Math.min(1, Math.max(0, positionSec / durationSec));
  if (ratio <= 0) return;

  const redis = getRedisClient();
  if (!redis.isReady) return;

  await withRedisFallback(
    redis,
    async () => {
      const progressKey = `${VIEWER_PROGRESS_PREFIX}${viewerId}`;
      const prior = await redis.hGet(progressKey, postId);
      const [priorRatio, priorCompleted, priorCoWatched] =
        typeof prior === 'string' ? prior.split('|') : [];
      const prevRatio = Number(priorRatio ?? 0);
      const prevSampled = typeof prior === 'string';
      const prevCompleted = priorCompleted === '1';
      const prevCoWatched = priorCoWatched === '1';

      const boundedPrev = Number.isFinite(prevRatio) ? Math.min(1, Math.max(0, prevRatio)) : 0;
      const deltaRatio = Math.max(0, ratio - boundedPrev);
      const nowCompleted = isVideoCompleted(positionSec, durationSec);
      const completedIncrement = nowCompleted && !prevCompleted ? 1 : 0;
      const sampleIncrement = prevSampled ? 0 : 1;

      if (deltaRatio > 0 || sampleIncrement > 0 || completedIncrement > 0) {
        const retKey = `${RETENTION_PREFIX}${postId}`;
        const multi = redis.multi();
        if (deltaRatio > 0) {
          multi.hIncrByFloat(retKey, 'ratioSum', deltaRatio);
        }
        if (sampleIncrement > 0) {
          multi.hIncrBy(retKey, 'n', sampleIncrement);
        }
        if (completedIncrement > 0) {
          multi.hIncrBy(retKey, 'completed', completedIncrement);
        }
        multi.expire(retKey, RETENTION_TTL_SECONDS);

        multi.hSet(
          progressKey,
          postId,
          [
            String(Math.max(boundedPrev, ratio)),
            nowCompleted || prevCompleted ? '1' : '0',
            ratio >= VIDEO_ENGAGED_RATIO || prevCoWatched ? '1' : '0',
          ].join('|'),
        );
        multi.expire(progressKey, VIEWER_PROGRESS_TTL_SECONDS);
        multi.hLen(progressKey);
        const replies = await multi.execAsPipeline();
        if (Number(replies[replies.length - 1]) > MAX_VIEWER_PROGRESS_POSTS) {
          await redis.del(progressKey);
        }
      }

      if (ratio >= VIDEO_ENGAGED_RATIO && !prevCoWatched) {
        await recordCoWatch(viewerId, postId);
      }
    },
    undefined,
    'recordVideoWatchSignal',
  ).catch((error: unknown) => {
    logger.debug('[VideoSignals] failed to record watch signal', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
  });
}

async function recordCoWatch(viewerId: string, postId: string): Promise<void> {
  const redis = getRedisClient();
  if (!redis.isReady) return;
  const sessionKey = `${VIEWER_SESSION_PREFIX}${viewerId}`;
  const existing = (await redis.lRange(sessionKey, 0, MAX_SESSION_SEEDS - 1)) ?? [];
  const peers = [...new Set(existing.filter((id) => id && id !== postId))];

  const multi = redis.multi();
  if (peers.length > 0) {
    // Symmetric co-watch edge in Redis sorted sets, weighted slightly higher for most recent neighbor.
    peers.forEach((peerId, index) => {
      const weight = 1 / (1 + index * 0.25);
      multi.zIncrBy(`${COWATCH_PREFIX}${peerId}`, weight, postId);
      multi.zRemRangeByRank(`${COWATCH_PREFIX}${peerId}`, 0, -(MAX_COWATCH_NEIGHBORS + 1));
      multi.expire(`${COWATCH_PREFIX}${peerId}`, COWATCH_TTL_SECONDS);

      multi.zIncrBy(`${COWATCH_PREFIX}${postId}`, weight, peerId);
    });
    multi.zRemRangeByRank(`${COWATCH_PREFIX}${postId}`, 0, -(MAX_COWATCH_NEIGHBORS + 1));
    multi.expire(`${COWATCH_PREFIX}${postId}`, COWATCH_TTL_SECONDS);
  }
  multi.lRem(sessionKey, 0, postId);
  multi.lPush(sessionKey, postId);
  multi.lTrim(sessionKey, 0, MAX_SESSION_SEEDS - 1);
  multi.expire(sessionKey, VIEWER_SESSION_TTL_SECONDS);
  await multi.execAsPipeline();
}

/**
 * Forget what the viewer's watching left in Redis: their progress for one post
 * (or all of them) and their co-watch session list. Called when they clear their
 * watch history and when the account is erased. The per-video aggregates and
 * co-watch edges it already fed are anonymous counts, like a like counter, and
 * stay. Never throws.
 */
export async function forgetViewerVideoSignals(viewerId: string, postId?: string): Promise<void> {
  if (!viewerId) return;
  const redis = getRedisClient();
  await withRedisFallback(
    redis,
    async () => {
      const progressKey = `${VIEWER_PROGRESS_PREFIX}${viewerId}`;
      const sessionKey = `${VIEWER_SESSION_PREFIX}${viewerId}`;
      if (postId === undefined) {
        await redis.del([progressKey, sessionKey]);
        return;
      }
      await redis.multi().hDel(progressKey, postId).lRem(sessionKey, 0, postId).execAsPipeline();
    },
    undefined,
    'forgetViewerVideoSignals',
  ).catch((error: unknown) => {
    // Best-effort like every Redis cache here; the keys expire on their TTL.
    logger.warn('[VideoSignals] failed to forget viewer video signals', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
  });
}

/**
 * Batch-read per-video retention aggregates (`avgCompletionRatio`, `completionRate`, `sampleCount`).
 * Only returns entries with at least one sample; callers require `>= MIN_RETENTION_SAMPLES`.
 */
export async function getVideoRetentionStats(
  postIds: readonly string[],
): Promise<Map<string, VideoRetentionStats>> {
  const result = new Map<string, VideoRetentionStats>();
  if (postIds.length === 0) return result;
  const uniqueIds = [...new Set(postIds.filter(Boolean))];
  if (uniqueIds.length === 0) return result;

  const redis = getRedisClient();
  return withRedisFallback(
    redis,
    async () => {
      const rows = await Promise.all(
        uniqueIds.map((id) => redis.hGetAll(`${RETENTION_PREFIX}${id}`)),
      );
      rows.forEach((row, index) => {
        const n = Number(row?.n);
        const ratioSum = Number(row?.ratioSum);
        const completed = Number(row?.completed ?? 0);
        if (Number.isFinite(n) && n > 0 && Number.isFinite(ratioSum)) {
          result.set(uniqueIds[index], {
            avgCompletionRatio: Math.min(1, Math.max(0, ratioSum / n)),
            completionRate: Number.isFinite(completed)
              ? Math.min(1, Math.max(0, completed / n))
              : 0,
            sampleCount: n,
          });
        }
      });
      return result;
    },
    result,
    'getVideoRetentionStats',
  );
}

/**
 * Read top co-watched video IDs (`postId -> co-watch score`) for one or more seed videos.
 */
export async function getCoWatchScores(
  seedPostIds: readonly string[],
  limitPerSeed = 20,
): Promise<Map<string, number>> {
  const scores = new Map<string, number>();
  const seeds = [...new Set(seedPostIds.filter(Boolean))];
  if (seeds.length === 0) return scores;

  const redis = getRedisClient();
  return withRedisFallback(
    redis,
    async () => {
      const excluded = new Set(seeds);
      const lists = await Promise.all(
        seeds.map((id) =>
          redis.zRangeWithScores(`${COWATCH_PREFIX}${id}`, 0, limitPerSeed - 1, { REV: true }),
        ),
      );
      lists.forEach((entries, seedIndex) => {
        // Decay slightly across older seeds in the viewer's watch sequence.
        const seedWeight = 1 / (1 + seedIndex * 0.35);
        for (const entry of entries ?? []) {
          if (!entry?.value || excluded.has(entry.value)) continue;
          const next = (scores.get(entry.value) ?? 0) + entry.score * seedWeight;
          scores.set(entry.value, next);
        }
      });
      return scores;
    },
    scores,
    'getCoWatchScores',
  );
}

/**
 * Derive a viewer's recent video watch profile directly from `watch_history`
 * (completed suppression, co-watch seeds, watched topic weights, and preferred duration band).
 * Soft-fails to an empty profile on DB errors so feed reads never degrade.
 */
export async function loadViewerWatchProfile(viewerId: string): Promise<ViewerWatchProfile> {
  const empty: ViewerWatchProfile = {
    completedPostIds: new Set(),
    recentSeedIds: [],
    watchedTopics: new Map(),
  };
  if (!viewerId) return empty;

  try {
    const db = getDb();
    const historyRows = await db
      .select({
        postId: watchHistory.postId,
        positionSec: watchHistory.positionSec,
        durationSec: watchHistory.durationSec,
        updatedAt: watchHistory.updatedAt,
      })
      .from(watchHistory)
      .where(eq(watchHistory.oxyUserId, viewerId))
      .orderBy(desc(watchHistory.updatedAt), desc(watchHistory.postId))
      .limit(MAX_WATCH_HISTORY_PROFILE_ROWS);

    if (historyRows.length === 0) return empty;

    const completedPostIds = new Set<string>();
    const engagedRows: Array<{ postId: string; weight: number; band?: VideoDurationBand }> = [];
    const bandScores: Record<VideoDurationBand, number> = { short: 0, medium: 0, long: 0 };

    historyRows.forEach((row, index) => {
      if (isVideoCompleted(row.positionSec, row.durationSec)) {
        completedPostIds.add(row.postId);
      }
      const ratio =
        typeof row.durationSec === 'number' && row.durationSec > 0
          ? Math.min(1, Math.max(0, row.positionSec / row.durationSec))
          : 0;
      if (ratio >= VIDEO_ENGAGED_RATIO) {
        const recencyDecay = 1 / (1 + index * 0.15);
        const weight = ratio * recencyDecay;
        const band = durationBandOf(row.durationSec);
        if (band) bandScores[band] += weight;
        engagedRows.push({ postId: row.postId, weight, band });
      }
    });

    const recentSeedIds = engagedRows.slice(0, 8).map((entry) => entry.postId);

    // Pick dominant duration band only when there is clear signal (>= 1.2 total weight).
    const sortedBands = (Object.entries(bandScores) as Array<[VideoDurationBand, number]>).sort(
      (a, b) => b[1] - a[1],
    );
    const preferredDurationBand =
      sortedBands[0] &&
      sortedBands[0][1] >= 1.2 &&
      sortedBands[0][1] > (sortedBands[1]?.[1] ?? 0) * 1.2
        ? sortedBands[0][0]
        : undefined;

    const watchedTopics = new Map<string, number>();
    if (engagedRows.length > 0) {
      const engagedIds = engagedRows.slice(0, 20).map((r) => r.postId);
      const weightByPost = new Map(engagedRows.map((r) => [r.postId, r.weight]));

      const [postMetaRows, topicRefRows] = await Promise.all([
        db
          .select({
            id: posts.id,
            topics: posts.classificationTopics,
            hashtags: posts.hashtags,
          })
          .from(posts)
          .where(inArray(posts.id, engagedIds)),
        db
          .select({
            postId: postClassificationTopicRefs.postId,
            name: postClassificationTopicRefs.name,
            relevance: postClassificationTopicRefs.relevance,
          })
          .from(postClassificationTopicRefs)
          .where(
            and(
              inArray(postClassificationTopicRefs.postId, engagedIds),
              isNotNull(postClassificationTopicRefs.name),
            ),
          ),
      ]);

      const addTopic = (raw: string, amount: number) => {
        const topic = raw.trim().toLowerCase().replace(/^#/, '');
        if (!topic) return;
        watchedTopics.set(topic, Math.min(1, (watchedTopics.get(topic) ?? 0) + amount));
      };

      for (const ref of topicRefRows) {
        const base = weightByPost.get(ref.postId) ?? 0.5;
        const rel = typeof ref.relevance === 'number' ? ref.relevance / 10 : 1;
        addTopic(ref.name, base * rel * 0.45);
      }

      for (const row of postMetaRows) {
        const base = weightByPost.get(row.id) ?? 0.5;
        for (const topic of row.topics ?? []) addTopic(topic, base * 0.35);
        for (const tag of row.hashtags ?? []) addTopic(tag, base * 0.3);
      }
    }

    return {
      completedPostIds,
      recentSeedIds,
      watchedTopics,
      preferredDurationBand,
    };
  } catch (error) {
    logger.debug('[VideoSignals] failed to load viewer watch profile', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
    return empty;
  }
}
