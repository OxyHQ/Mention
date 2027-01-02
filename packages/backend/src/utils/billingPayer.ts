import type { RequestSafetyContext } from './safetyRequester';

/**
 * The account that pays (or is paid) in a request: the signed-in person themselves, on their own
 * bearer. Undefined for a service app, a capability or MCP connection, or a session acting as another
 * account, none of which may start a payment or change who receives one.
 */
export function billingPayer(req: RequestSafetyContext): string | undefined {
  const accountId = req.user?.id;
  if (!accountId || !req.accessToken || req.serviceApp || req.capability || req.mcp)
    return undefined;
  const actor = req.oxyActor;
  if (actor && (actor.actorAccountId !== accountId || actor.effectiveAccountId !== accountId)) {
    return undefined;
  }
  return accountId;
}
