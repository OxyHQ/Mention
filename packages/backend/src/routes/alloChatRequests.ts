import { Router, type Response } from 'express';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import { config } from '../config';
import { whenEthosNegative } from '../middleware/ethosLimits';
import {
  alloChatRequestRateLimiter,
  negativeEthosChatRequestRateLimiter,
} from '../middleware/security';
import { assertFeatureAllowed } from '../services/ethos/gates';
import { respondWithApiError } from '../utils/error';
import { checkFollowAccess } from '../utils/privacyHelpers';
import { createChatRequestNotification } from '../utils/notificationUtils';
import { isRecord } from '@mention/shared-types';
import { logger } from '../utils/logger';

/**
 * Allo's chats inside Mention (AlloSDK). When a reader sends an end-to-end encrypted message to
 * someone who has no chat device yet, Allo's SDK queues it on the sender's devices and the client
 * asks here to tell the recipient: a `chat_request` notification, "<name> sent you a message".
 *
 * Content-free by contract: the body names the recipient and nothing else, and nothing of the
 * message is read or stored. 204 whether or not a notification was written (a block, an earlier
 * one still standing, the recipient being the sender), so the answer says nothing about the
 * recipient's relationships.
 */
const router = Router();

/** An Oxy account id as the body may name one: a non-empty string of bounded length. */
const MAX_ACCOUNT_ID_LENGTH = 128;

const rateLimiters = config.runtime.isProduction
  ? [alloChatRequestRateLimiter, whenEthosNegative(negativeEthosChatRequestRateLimiter)]
  : [];

router.post('/chat-requests', ...rateLimiters, async (req: AuthRequest, res: Response) => {
  const senderId = req.user?.id;
  if (!senderId) return res.status(401).json({ message: 'Unauthorized' });
  const body: unknown = req.body;
  const recipientId = isRecord(body) ? body.recipientId : undefined;
  if (
    typeof recipientId !== 'string' ||
    recipientId.trim() === '' ||
    recipientId.length > MAX_ACCOUNT_ID_LENGTH
  ) {
    return res.status(400).json({ message: 'recipientId is required' });
  }
  try {
    // A first message to someone who does not know the sender needs a minimum Ethos
    // (a dynamic threshold). A message between people who follow each other never
    // does. Open while Oxy's scoring is off or unreachable.
    await assertFeatureAllowed(
      senderId,
      'dmStrangers',
      async () =>
        (await checkFollowAccess(recipientId, senderId)) ||
        (await checkFollowAccess(senderId, recipientId)),
    );
    await createChatRequestNotification(senderId, recipientId);
    return res.status(204).end();
  } catch (error) {
    if (respondWithApiError(res, error)) return;
    logger.error('[AlloChatRequests] Error creating a chat request notification', {
      userId: senderId,
      targetId: recipientId,
      error,
    });
    return res.status(500).json({ message: 'Error creating chat request' });
  }
});

export default router;
