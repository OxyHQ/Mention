/**
 * `POST|DELETE /posts/:id/pin-reply` and `POST|DELETE /posts/:id/creator-heart`: a post author's
 * pinned reply and creator hearts. The rules are in `services/posts/replyHighlights.ts`.
 */

import type { Response } from 'express';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import {
  heartReply,
  pinReply,
  unheartReply,
  unpinReply,
  type HighlightCaller,
} from '../../services/posts/replyHighlights';
import { ApiError } from '../../utils/error';
import { logger } from '../../utils/logger';
import { callerAccountAccess } from '../../utils/oxyHelpers';

/** A path or body id: a non-empty string of at most 128 characters. */
function idOf(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > 128) {
    throw new ApiError(400, `${name} is required`, 'INVALID_PARAMETER');
  }
  return value.trim();
}

function handle(
  action: string,
  handler: (caller: HighlightCaller, req: AuthRequest, res: Response) => Promise<unknown>,
) {
  return async (req: AuthRequest, res: Response) => {
    const callerId = req.user?.id;
    if (!callerId) return res.status(401).json({ message: 'Unauthorized' });
    try {
      await handler({ callerId, accountAccess: callerAccountAccess(req) }, req, res);
    } catch (error) {
      if (error instanceof ApiError) {
        return res.status(error.statusCode).json({ message: error.message, code: error.code });
      }
      logger.error(`[ReplyHighlights] ${action} failed`, { error });
      return res.status(500).json({ message: `Error ${action}` });
    }
  };
}

/** `POST /posts/:id/pin-reply { replyId }` → `{ pinnedReplyId }`. */
export const pinPostReply = handle('pinning a reply', async (caller, req, res) => {
  const postId = idOf(req.params.id, 'id');
  const replyId = idOf(req.body?.replyId, 'replyId');
  await pinReply(caller, postId, replyId);
  res.json({ pinnedReplyId: replyId });
});

/** `DELETE /posts/:id/pin-reply` → `204`. */
export const unpinPostReply = handle('unpinning a reply', async (caller, req, res) => {
  await unpinReply(caller, idOf(req.params.id, 'id'));
  res.status(204).end();
});

/** `POST /posts/:id/creator-heart` (`:id` is the reply) → `{ creatorHeart: true }`. */
export const heartPostReply = handle('hearting a reply', async (caller, req, res) => {
  await heartReply(caller, idOf(req.params.id, 'id'));
  res.json({ creatorHeart: true });
});

/** `DELETE /posts/:id/creator-heart` → `204`. */
export const unheartPostReply = handle('removing a heart', async (caller, req, res) => {
  await unheartReply(caller, idOf(req.params.id, 'id'));
  res.status(204).end();
});
