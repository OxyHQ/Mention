import { isCrowdSourceError } from '@crowdsource.you/core';
import type { OxyAuthRequest } from '@oxy.so/core/server';
import type { RequestHandler } from 'express';

import { getCrowdSourceClient } from '../services/moderation/crowdSourceClient';
import { logger } from '../utils/logger';
import type { RequestSafetyContext } from '../utils/safetyRequester';

/** A recorded binding is sent again after this long; the first one is what counts. */
const REBIND_AFTER_MS = 24 * 60 * 60 * 1000;
/** After a `429`, a `503` or an outage, nobody's binding is sent for this long. */
const PAUSE_MS = 5 * 60 * 1000;
const MAX_REMEMBERED_PEOPLE = 50_000;

type BindIdentity = (userAccessToken: string) => Promise<void>;

const bindWithCrowdSource: BindIdentity = async (userAccessToken) => {
  await getCrowdSourceClient()?.reputation.bindIdentity(userAccessToken);
};

/**
 * Proves to CrowdSource that a signed-in person uses Mention
 * (`client.reputation.bindIdentity`). No reputation deduction can follow from
 * anything that happened before this proof.
 *
 * It travels as the person: the SDK sends their own verified bearer to that one
 * route, with no service credential, so only a person's own session reaches it
 * (never an MCP connection, a capability ticket or another service). The token
 * is not stored, so a binding that could not be sent is sent on a later request.
 *
 * The request never waits for it. CrowdSource answers `503` while reputation is
 * off, which is retryable like a `429`: both pause every binding.
 */
export function createReputationIdentityBinding(
  bindIdentity: BindIdentity = bindWithCrowdSource,
): RequestHandler {
  const sentUntil = new Map<string, number>();
  let pausedUntil = 0;

  const send = async (personId: string, userAccessToken: string): Promise<void> => {
    try {
      await bindIdentity(userAccessToken);
    } catch (error) {
      const retryable = isCrowdSourceError(error) && error.retryable;
      if (retryable) {
        pausedUntil = Date.now() + PAUSE_MS;
        sentUntil.delete(personId);
      }
      logger[retryable ? 'debug' : 'warn']('[Reputation] identity binding not recorded', {
        retryable,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  return (req, _res, next) => {
    const request = req as OxyAuthRequest & RequestSafetyContext;
    const { user, accessToken, mcp, capability, serviceApp } = request;
    if (user?.id && accessToken && !mcp && !capability && !serviceApp) {
      // The token's person, also when they are operating another account.
      const personId = request.oxyActor?.actorAccountId ?? user.id;
      const now = Date.now();
      if (now >= pausedUntil && now >= (sentUntil.get(personId) ?? 0)) {
        if (sentUntil.size >= MAX_REMEMBERED_PEOPLE) sentUntil.clear();
        sentUntil.set(personId, now + REBIND_AFTER_MS);
        void send(personId, accessToken);
      }
    }
    next();
  };
}
