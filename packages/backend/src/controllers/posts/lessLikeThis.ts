/** "Show less like this": whether it is offered, saying it, listing it and taking it back. */

import { resolvePageLimit } from '@oxy.so/utils/paging';
import type { Response } from 'express';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import { config } from '../../config';
import { canRequestReadPost } from '../../services/posts/access/postReadAccess';
import { postHydrationService } from '../../services/posts/PostHydrationService';
import {
  listLessLike,
  sayLessLike,
  takeBackLessLike,
} from '../../services/quality/store/viewerSignals';
import { decodeChronoCursor } from '../../utils/chronoCursor';
import { respondWithApiError } from '../../utils/error';
import { hydrationOptionsFor } from '../../utils/hydrationOptions';
import { logger } from '../../utils/logger';
import { queryString } from '../../utils/queryParams';

/** Whether it is kept at all: `shadow` and `enforce`. */
const accepted = () => config.quality.feedback !== 'off';

/**
 * Whether the app is told to offer it: only where it changes the reader's feeds.
 * A button that says "got it" and changes nothing is not offered.
 */
export const getLessLikeThisAvailability = (_req: AuthRequest, res: Response) => {
  res.json({ enabled: config.quality.feedback === 'enforce' });
};

export const sayLessLikeThis = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ message: 'Unauthorized' });
    const postId = req.params.id as string;
    // A post the viewer may not read answers exactly as a missing one.
    if (!accepted() || !(await canRequestReadPost(req, postId))) {
      return res.status(404).json({ message: 'Post not found' });
    }
    const outcome = await sayLessLike(userId, postId);
    if (outcome === 'not_found') return res.status(404).json({ message: 'Post not found' });
    if (outcome === 'own_post') {
      return res.status(400).json({ message: 'This is your own post' });
    }
    res.json({ recorded: true });
  } catch (error) {
    if (respondWithApiError(res, error)) return;
    logger.error('Error recording "show less like this"', error);
    res.status(500).json({ message: 'Could not record that' });
  }
};

const LIST_LIMITS = { fallback: 20, max: 50 };

/** What the caller said and can still take back, whatever the switch says. */
export const listLessLikeThis = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ message: 'Unauthorized' });
    const cursor = queryString(req.query.cursor);
    const after = decodeChronoCursor(cursor);
    if (cursor && !after) return res.status(400).json({ message: 'Invalid cursor' });
    const page = await listLessLike(userId, {
      after,
      limit: resolvePageLimit(req.query.limit, LIST_LIMITS),
    });
    // Hydration drops what this reader may no longer read; the entry stays, so it
    // can still be undone.
    const readable = await postHydrationService.hydratePosts(
      page.items.flatMap((item) => (item.post ? [item.post] : [])),
      { ...hydrationOptionsFor(req), maxDepth: 0 },
    );
    const byId = new Map(readable.map((post) => [post.id, post]));
    res.json({
      items: page.items.map(({ postId, saidAt }) => ({
        postId,
        saidAt: saidAt.toISOString(),
        post: byId.get(postId),
      })),
      nextCursor: page.nextCursor,
    });
  } catch (error) {
    if (respondWithApiError(res, error)) return;
    logger.error('Error listing "show less like this"', error);
    res.status(500).json({ message: 'Could not list that' });
  }
};

/** Taking it back works whatever the switch says. */
export const takeBackLessLikeThis = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ message: 'Unauthorized' });
    await takeBackLessLike(userId, req.params.id as string);
    res.json({ recorded: false });
  } catch (error) {
    if (respondWithApiError(res, error)) return;
    logger.error('Error taking back "show less like this"', error);
    res.status(500).json({ message: 'Could not undo that' });
  }
};
