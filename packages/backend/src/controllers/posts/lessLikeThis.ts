/** "Show less like this": whether it is offered, saying it and taking it back. */

import type { Response } from 'express';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import { config } from '../../config';
import { canRequestReadPost } from '../../services/posts/access/postReadAccess';
import { sayLessLike, takeBackLessLike } from '../../services/quality/store/viewerSignals';
import { respondWithApiError } from '../../utils/error';
import { logger } from '../../utils/logger';

const offered = () => config.quality.feedback !== 'off';

export const getLessLikeThisAvailability = (_req: AuthRequest, res: Response) => {
  res.json({ enabled: offered() });
};

export const sayLessLikeThis = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ message: 'Unauthorized' });
    const postId = req.params.id as string;
    // A post the viewer may not read answers exactly as a missing one.
    if (!offered() || !(await canRequestReadPost(req, postId))) {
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
