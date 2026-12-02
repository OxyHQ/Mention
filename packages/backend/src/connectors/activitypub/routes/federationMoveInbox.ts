import { verifyHttpSignature, type FetchPublicKey } from '@oxy.so/federation';
import { Router, type Request, type RequestHandler } from 'express';
import rateLimit from 'express-rate-limit';
import { RedisStore } from '../../../middleware/rateLimitStore';
import { hashedIpKey } from '../../../utils/ipKey';
import { logger } from '../../../utils/logger';
import { buildInboundSignaturePolicy } from '../inboundSignaturePolicy';
import { MENTION_MOVE_DESTINATION, readMoveFollow } from '../federationMoveFollow';

const signaturePolicy = buildInboundSignaturePolicy({
  mode: 'enforce',
  expectedHosts: [MENTION_MOVE_DESTINATION],
});

// A Follow can fetch a remote key, write the follow edge, and wait on a
// signed callback. Bound those requests before doing any of that work.
const moveInboxRateLimiter = rateLimit({
  store: new RedisStore({ prefix: 'rate-limit:federation-move-inbox:', windowMs: 60_000 }),
  windowMs: 60_000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: Request) => hashedIpKey(req),
});

export function federationMoveInboxRouter(deps: {
  enabled: boolean;
  fetchPublicKey: FetchPublicKey;
  resolveMovingAccount(username: string, target: string): Promise<string | null>;
  processFollow(
    accountId: string,
    activity: Record<string, unknown>,
    verifiedActor: string,
    follow: NonNullable<ReturnType<typeof readMoveFollow>>,
  ): Promise<void>;
}): Router {
  const inbox: RequestHandler = async (req, res) => {
    if (!deps.enabled) {
      res.sendStatus(404);
      return;
    }
    try {
      const { verified, actorUri } = await verifyHttpSignature(
        {
          method: req.method,
          path: req.originalUrl,
          headers: req.headers,
          body: (req as Request & { rawBody?: string }).rawBody ?? req.body,
        },
        deps.fetchPublicKey,
        { trustForwardedHost: true, signaturePolicy },
      );
      if (!verified || !actorUri) {
        res.sendStatus(401);
        return;
      }
      const follow = req.body && readMoveFollow(req.body, actorUri);
      if (
        !follow ||
        follow.domain !== MENTION_MOVE_DESTINATION ||
        (req.params.username !== undefined && req.params.username !== follow.username)
      ) {
        res.sendStatus(400);
        return;
      }
      const accountId = await deps.resolveMovingAccount(follow.username, follow.target);
      if (!accountId) {
        res.sendStatus(404);
        return;
      }
      await deps.processFollow(accountId, req.body, actorUri, follow);
      res.sendStatus(202);
    } catch (error) {
      logger.warn('[Federation] Move inbox could not complete the request', { error });
      res.set('Retry-After', '60').sendStatus(503);
    }
  };
  return Router().post(['/users/:username/inbox', '/inbox'], moveInboxRateLimiter, inbox);
}
