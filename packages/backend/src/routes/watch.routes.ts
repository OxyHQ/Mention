/**
 * `/watch` (authenticated): the reader's watch history — where they stopped in each post's video,
 * the history page, clearing it, pausing it. docs/api.mdx "Watch history"; the rules are in
 * `services/watch/watchHistory.ts`.
 */

import { Router, type Response } from 'express';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import type {
  UpdateWatchPositionResponse,
  WatchHistorySettings,
  WatchPositionsResponse,
} from '@mention/shared-types';
import { resolvePageLimit } from '@oxy.so/utils/paging';
import { config } from '../config';
import { watchHistoryWriteRateLimiter } from '../middleware/security';
import { canRequestReadPost } from '../services/posts/access/postReadAccess';
import { loadReadablePosts } from '../services/posts/postBatchReads';
import {
  DEFAULT_WATCH_HISTORY_LIMIT,
  MAX_WATCH_HISTORY_LIMIT,
  attachHistoryPosts,
  clearWatchHistory,
  isWatchHistoryPaused,
  listWatchHistory,
  loadResumePositions,
  parseWatchPosition,
  recordWatchPosition,
  setWatchHistoryPaused,
} from '../services/watch/watchHistory';
import { catalogFilmsForReader, catalogReader } from '../services/watch/filmCatalog';
import { ApiError } from '../utils/error';
import { logger } from '../utils/logger';
import { queryString } from '../utils/queryParams';

const router = Router();

const writeRateLimiters = config.runtime.isProduction ? [watchHistoryWriteRateLimiter] : [];

/** The most post ids one `GET /history/positions` answers for. */
const MAX_POSITION_IDS = 100;

/**
 * Run `handler` for the signed-in reader: 401 without one, an `ApiError` as its status and code,
 * anything else a logged 500.
 */
function handle(
  action: string,
  handler: (readerId: string, req: AuthRequest, res: Response) => Promise<unknown>,
) {
  return async (req: AuthRequest, res: Response) => {
    const readerId = req.user?.id;
    if (!readerId) return res.status(401).json({ message: 'Unauthorized' });
    try {
      await handler(readerId, req, res);
    } catch (error) {
      if (error instanceof ApiError) {
        return res.status(error.statusCode).json({ message: error.message, code: error.code });
      }
      logger.error(`[Watch] ${action} failed`, { error });
      return res.status(500).json({ message: `Error ${action}` });
    }
  };
}

function postIdParam(req: AuthRequest): string {
  const value = req.params.postId;
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) {
    throw new ApiError(400, 'postId is required', 'INVALID_POST_ID');
  }
  return value;
}

router.get(
  '/history',
  handle('reading watch history', async (readerId, req, res) => {
    const limit = resolvePageLimit(req.query.limit, {
      fallback: DEFAULT_WATCH_HISTORY_LIMIT,
      max: MAX_WATCH_HISTORY_LIMIT,
    });
    const page = await listWatchHistory(readerId, queryString(req.query.cursor), limit);
    const ids = page.items.map((item) => item.postId);
    // A catalog film is never readable as a post: its entry carries the film's card instead, when
    // the reader's country and age still allow it.
    const [readable, films] = await Promise.all([
      loadReadablePosts(req, ids),
      catalogFilmsForReader(ids, catalogReader(req), queryString(req.query.lang)),
    ]);
    res.json(attachHistoryPosts(page, new Map(readable.map((post) => [post.id, post])), films));
  }),
);

router.get(
  '/history/settings',
  handle('reading watch history settings', async (readerId, _req, res) => {
    const body: WatchHistorySettings = { paused: await isWatchHistoryPaused(readerId) };
    res.json(body);
  }),
);

router.put(
  '/history/settings',
  handle('changing watch history settings', async (readerId, req, res) => {
    const paused = req.body?.paused;
    if (typeof paused !== 'boolean') {
      throw new ApiError(400, 'paused must be a boolean', 'INVALID_SETTING');
    }
    await setWatchHistoryPaused(readerId, paused);
    const body: WatchHistorySettings = { paused };
    res.json(body);
  }),
);

/** Where the reader stopped in each of up to 100 posts (`?postIds=a,b,c`). */
router.get(
  '/history/positions',
  handle('reading watch positions', async (readerId, req, res) => {
    const ids = [
      ...new Set(
        (queryString(req.query.postIds) ?? '')
          .split(',')
          .map((id) => id.trim())
          .filter((id) => id.length > 0 && id.length <= 128),
      ),
    ];
    if (ids.length === 0 || ids.length > MAX_POSITION_IDS) {
      throw new ApiError(
        400,
        `postIds must name 1 to ${MAX_POSITION_IDS} posts`,
        'INVALID_POST_IDS',
      );
    }
    const body: WatchPositionsResponse = {
      positions: Object.fromEntries(await loadResumePositions(readerId, ids)),
    };
    res.json(body);
  }),
);

router.put(
  '/history/:postId',
  ...writeRateLimiters,
  handle('recording a watch position', async (readerId, req, res) => {
    const position = parseWatchPosition(req.body);
    const body: UpdateWatchPositionResponse = {
      recorded: await recordWatchPosition(
        readerId,
        postIdParam(req),
        position,
        async (postId) =>
          (await canRequestReadPost(req, postId)) ||
          (await catalogFilmsForReader([postId], catalogReader(req))).has(postId),
      ),
    };
    res.json(body);
  }),
);

router.delete(
  '/history/:postId',
  handle('removing a post from watch history', async (readerId, req, res) => {
    await clearWatchHistory(readerId, postIdParam(req));
    res.status(204).end();
  }),
);

router.delete(
  '/history',
  handle('clearing watch history', async (readerId, _req, res) => {
    await clearWatchHistory(readerId);
    res.status(204).end();
  }),
);

export default router;
