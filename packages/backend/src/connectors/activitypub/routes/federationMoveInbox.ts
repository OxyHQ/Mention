import { verifyHttpSignature, type FetchPublicKey } from '@oxy.so/federation';
import type { Request, RequestHandler } from 'express';
import { logger } from '../../../utils/logger';
import { buildInboundSignaturePolicy } from '../inboundSignaturePolicy';
import { MENTION_MOVE_DESTINATION, readMoveFollow } from '../federationMoveFollow';

const signaturePolicy = buildInboundSignaturePolicy({
  mode: 'enforce',
  expectedHosts: [MENTION_MOVE_DESTINATION],
});

export function federationMoveInbox(deps: {
  enabled: boolean;
  fetchPublicKey: FetchPublicKey;
  resolveMovingAccount(username: string, target: string): Promise<string | null>;
  processFollow(
    accountId: string,
    activity: Record<string, unknown>,
    verifiedActor: string,
    follow: NonNullable<ReturnType<typeof readMoveFollow>>,
  ): Promise<void>;
}): RequestHandler {
  return async (req, res) => {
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
}
