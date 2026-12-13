/**
 * Watch history: where a reader stopped in each post's video (`watch_history`), the history
 * page, clearing it, and pausing it (`watch_history_settings`). docs/api.mdx "Watch history".
 *
 * WRITES ARE THROTTLED IN THE STATEMENT. A player reports its position every few seconds; the
 * upsert only replaces a row that is older than {@link WATCH_POSITION_MIN_INTERVAL_MS} (or that
 * names another of the post's videos), so a burst of reports costs one row write, and two
 * concurrent reports cannot both win. The request rate itself is bounded by
 * `watchHistoryWriteRateLimiter`.
 */

import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type {
  UpdateWatchPositionRequest,
  WatchHistoryEntry,
  WatchHistoryPage,
} from '@mention/shared-types';
import { isForeignKeyViolation, qualified } from '@oxy.so/db';
import { getDb } from '../../db/postgres';
import { watchHistory, watchHistorySettings } from '../../db/schema/watch';
import { ApiError } from '../../utils/error';
import { chronoKeyset, decodeChronoCursor, encodeChronoCursor } from '../../utils/chronoCursor';
import { forgetViewerVideoSignals, isVideoCompleted, recordVideoWatchSignal } from './videoSignals';

/** A row is rewritten at most this often, unless the reader moved to another of the post's videos. */
export const WATCH_POSITION_MIN_INTERVAL_MS = 5_000;
/** The longest position or duration accepted, in seconds (a day). */
export const MAX_WATCH_SECONDS = 24 * 60 * 60;
/** The highest `mediaIndex` accepted: a post never carries more videos than this. */
export const MAX_WATCH_MEDIA_INDEX = 19;

export const DEFAULT_WATCH_HISTORY_LIMIT = 20;
export const MAX_WATCH_HISTORY_LIMIT = 50;

/** A position report, validated. */
export interface WatchPosition {
  position: number;
  mediaIndex: number;
  duration: number | undefined;
}

function finiteNumber(value: unknown): number | undefined {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) ? number : undefined;
}

/** The body of `PUT /watch/history/:postId`, or a 400. */
export function parseWatchPosition(body: unknown): WatchPosition {
  const input = (body ?? {}) as Partial<Record<keyof UpdateWatchPositionRequest, unknown>>;
  const position = finiteNumber(input.position);
  if (position === undefined || position < 0 || position > MAX_WATCH_SECONDS) {
    throw new ApiError(
      400,
      `position must be a number of seconds from 0 to ${MAX_WATCH_SECONDS}`,
      'INVALID_POSITION',
    );
  }
  const mediaIndex = input.mediaIndex === undefined ? 0 : finiteNumber(input.mediaIndex);
  if (
    mediaIndex === undefined ||
    !Number.isInteger(mediaIndex) ||
    mediaIndex < 0 ||
    mediaIndex > MAX_WATCH_MEDIA_INDEX
  ) {
    throw new ApiError(
      400,
      `mediaIndex must be an integer from 0 to ${MAX_WATCH_MEDIA_INDEX}`,
      'INVALID_MEDIA_INDEX',
    );
  }
  let duration: number | undefined;
  if (input.duration !== undefined && input.duration !== null) {
    duration = finiteNumber(input.duration);
    if (duration === undefined || duration <= 0 || duration > MAX_WATCH_SECONDS) {
      throw new ApiError(
        400,
        `duration must be a number of seconds above 0 and up to ${MAX_WATCH_SECONDS}`,
        'INVALID_DURATION',
      );
    }
  }
  return { position, mediaIndex, duration };
}

/** Whether the reader paused their history. No row = not paused. */
export async function isWatchHistoryPaused(readerId: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ paused: watchHistorySettings.paused })
    .from(watchHistorySettings)
    .where(eq(watchHistorySettings.oxyUserId, readerId))
    .limit(1);
  return row?.paused === true;
}

export async function setWatchHistoryPaused(readerId: string, paused: boolean): Promise<void> {
  await getDb()
    .insert(watchHistorySettings)
    .values({ oxyUserId: readerId, paused })
    .onConflictDoUpdate({
      target: watchHistorySettings.oxyUserId,
      set: { paused, updatedAt: new Date() },
    });
}

/**
 * Record where the reader is in a post's video. `false` when nothing was written: history is
 * paused, or the row was written less than {@link WATCH_POSITION_MIN_INTERVAL_MS} ago.
 *
 * The first report of a post asks `canRead` (the post ACL), and a post the reader may not read
 * answers 404 exactly like one that does not exist, so a report is never a way to learn that a
 * hidden post exists. Later reports update the reader's own row and ask nothing: a player
 * reports every few seconds, and the row already says they could read it.
 */
export async function recordWatchPosition(
  readerId: string,
  postId: string,
  { position, mediaIndex, duration }: WatchPosition,
  canRead: (postId: string) => Promise<boolean>,
): Promise<boolean> {
  if (await isWatchHistoryPaused(readerId)) return false;
  const [known] = await getDb()
    .select({ postId: watchHistory.postId, durationSec: watchHistory.durationSec })
    .from(watchHistory)
    .where(and(eq(watchHistory.oxyUserId, readerId), eq(watchHistory.postId, postId)))
    .limit(1);
  if (!known && !(await canRead(postId))) {
    throw new ApiError(404, 'Post not found', 'POST_NOT_FOUND');
  }
  const now = new Date();
  const staleBefore = new Date(now.getTime() - WATCH_POSITION_MIN_INTERVAL_MS);
  try {
    const written = await getDb()
      .insert(watchHistory)
      .values({
        oxyUserId: readerId,
        postId,
        mediaIndex,
        positionSec: position,
        durationSec: duration ?? null,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [watchHistory.oxyUserId, watchHistory.postId],
        set: {
          mediaIndex,
          positionSec: position,
          // A report without a duration keeps the one already known for the same video; another
          // video's length is never carried over to it.
          durationSec: sql`case when excluded.media_index = ${qualified(watchHistory.mediaIndex)}
            then coalesce(excluded.duration_sec, ${qualified(watchHistory.durationSec)})
            else excluded.duration_sec end`,
          updatedAt: now,
        },
        setWhere: sql`${qualified(watchHistory.updatedAt)} <= ${staleBefore.toISOString()}::timestamptz or ${qualified(watchHistory.mediaIndex)} <> excluded.media_index`,
      })
      .returning({ postId: watchHistory.postId, durationSec: watchHistory.durationSec });
    if (written.length > 0) {
      const effectiveDuration =
        duration ?? written[0]?.durationSec ?? known?.durationSec ?? undefined;
      if (typeof effectiveDuration === 'number' && effectiveDuration > 0) {
        void recordVideoWatchSignal({
          viewerId: readerId,
          postId,
          positionSec: position,
          durationSec: effectiveDuration,
        });
        if (isVideoCompleted(position, effectiveDuration)) {
          // Loaded here, not at the top: post hydration imports this module, and
          // the seen service opens its Redis client as soon as it is imported.
          void import('../feed/FeedSeenPostsService.js')
            .then(({ feedSeenPostsService }) =>
              feedSeenPostsService.markPostsConsumed(readerId, [postId]),
            )
            .catch(() => undefined);
        }
      }
    }
    return written.length > 0;
  } catch (error) {
    if (isForeignKeyViolation(error)) {
      throw new ApiError(404, 'Post not found', 'POST_NOT_FOUND');
    }
    throw error;
  }
}

/** A page of the reader's history, newest first, without the posts. */
export async function listWatchHistory(
  readerId: string,
  cursor: string | undefined,
  limit: number,
): Promise<{ items: WatchHistoryEntry[]; hasMore: boolean; nextCursor?: string }> {
  const anchor = cursor === undefined ? undefined : decodeChronoCursor(cursor);
  if (cursor !== undefined && !anchor) {
    throw new ApiError(400, 'Invalid cursor', 'INVALID_CURSOR');
  }
  const rows = await getDb()
    .select({
      postId: watchHistory.postId,
      mediaIndex: watchHistory.mediaIndex,
      positionSec: watchHistory.positionSec,
      durationSec: watchHistory.durationSec,
      updatedAt: watchHistory.updatedAt,
    })
    .from(watchHistory)
    .where(
      and(
        eq(watchHistory.oxyUserId, readerId),
        anchor
          ? chronoKeyset({ createdAt: watchHistory.updatedAt, id: watchHistory.postId }, anchor)
          : undefined,
      ),
    )
    .orderBy(desc(watchHistory.updatedAt), desc(watchHistory.postId))
    .limit(limit + 1);
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map((row) => ({
      postId: row.postId,
      mediaIndex: row.mediaIndex,
      position: Math.floor(row.positionSec),
      duration: row.durationSec,
      updatedAt: row.updatedAt.toISOString(),
    })),
    hasMore,
    ...(hasMore && last ? { nextCursor: encodeChronoCursor(last.updatedAt, last.postId) } : {}),
  };
}

/**
 * Forget one post, or (without `postId`) the reader's whole history, with the
 * per-viewer recommendation signals it fed in Redis. How many rows went.
 */
export async function clearWatchHistory(readerId: string, postId?: string): Promise<number> {
  await forgetViewerVideoSignals(readerId, postId);
  const removed = await getDb()
    .delete(watchHistory)
    .where(
      and(
        eq(watchHistory.oxyUserId, readerId),
        postId === undefined ? undefined : eq(watchHistory.postId, postId),
      ),
    )
    .returning({ postId: watchHistory.postId });
  return removed.length;
}

/** Where the reader stopped in each of these posts, for the posts they have history of. */
export async function loadResumePositions(
  readerId: string,
  postIds: readonly string[],
): Promise<Map<string, { position: number; mediaIndex: number }>> {
  const positions = new Map<string, { position: number; mediaIndex: number }>();
  if (postIds.length === 0) return positions;
  const rows = await getDb()
    .select({
      postId: watchHistory.postId,
      positionSec: watchHistory.positionSec,
      mediaIndex: watchHistory.mediaIndex,
    })
    .from(watchHistory)
    .where(and(eq(watchHistory.oxyUserId, readerId), inArray(watchHistory.postId, [...postIds])));
  for (const row of rows) {
    // Whole seconds: a resume point needs no finer, and the wire type is an integer.
    positions.set(row.postId, {
      position: Math.floor(row.positionSec),
      mediaIndex: row.mediaIndex,
    });
  }
  return positions;
}

/** Shape a history page with its films' cards and its posts attached (those the reader may still watch or read). */
export function attachHistoryPosts(
  page: { items: WatchHistoryEntry[]; hasMore: boolean; nextCursor?: string },
  postsById: ReadonlyMap<string, WatchHistoryEntry['post']>,
  filmsById: ReadonlyMap<string, NonNullable<WatchHistoryEntry['film']>> = new Map(),
): WatchHistoryPage {
  return {
    ...page,
    items: page.items.map((item) => {
      // A catalog film is its film card, never its post: it is readable as a post (for its actions),
      // but drawn and opened as the catalog's title (its page, `/watch/<slug>`), with no uploader.
      const film = filmsById.get(item.postId);
      if (film) return { ...item, film };
      const post = postsById.get(item.postId);
      return post ? { ...item, post } : item;
    }),
  };
}
