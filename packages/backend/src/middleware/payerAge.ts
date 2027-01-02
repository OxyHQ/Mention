import type { OxyAuthRequest as AuthRequest, OxyServer } from '@oxy.so/core/server';
import type { RequestHandler } from 'express';
import { billingPayer } from '../utils/billingPayer';

/**
 * Puts the payer's Oxy age band on `req.user`, for routes that only an adult may use.
 *
 * Oxy gives the band to its own services, and only on the safety session (oxy ADR 0067). An
 * ordinary session check answers without it, and a band that is not there reads as "not an
 * adult". Mount this AFTER the ordinary check, never instead of it: that check is the one that
 * refuses a supervised account, and the safety session would let it through.
 *
 * A request with no payer of its own (signed out, an organization, MCP, a service) passes
 * unchanged, with no band.
 */
export function createPayerAge(oxy: OxyServer): RequestHandler {
  const safetySession = oxy.middleware.auth({ supervisedAction: 'purchases', loadUser: true });
  return (req, res, next) =>
    billingPayer(req as AuthRequest) ? safetySession(req, res, next) : next();
}
