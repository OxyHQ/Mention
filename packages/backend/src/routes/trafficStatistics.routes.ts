/**
 * Anonymous traffic counters (OxyHQ/Mention#2371), split across the two API
 * groups the same way `statistics.routes.ts` is:
 *
 * - {@link trafficEventsRouter} on the PUBLIC group (`optionalAuth`): a profile
 *   visit or a link click counts whether or not the reporter is signed in.
 * - {@link trafficInsightsRouter} on the AUTHENTICATED group: the active
 *   account's own counts.
 */

import express from 'express';
import rateLimit from 'express-rate-limit';
import type { Request } from 'express';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import {
  getTrafficInsights,
  recordTrafficEventBatch,
} from '../controllers/trafficStatistics.controller';
import { RedisStore } from '../middleware/rateLimitStore';
import { requireInsightsEntitlement } from '../middleware/insightsEntitlement';
import { statisticsRateLimiter } from '../middleware/security';
import { hashedIpKey } from '../utils/ipKey';

/**
 * `POST /statistics/events`. Its own store prefix (two limiters on one prefix
 * share a counter). A client batches its events and sends at most one request
 * every few seconds, so 60/minute is far above a reader and a short leash for a
 * loop; the per-day dedupe bounds what a loop could count anyway.
 */
export const trafficEventsRateLimiter = rateLimit({
  store: new RedisStore({ prefix: 'rate-limit:traffic-events:', windowMs: 60 * 1000 }),
  windowMs: 60 * 1000,
  max: 60,
  keyGenerator: (req: Request) => {
    const userId = (req as AuthRequest).user?.id;
    return userId ? `user:${userId}` : hashedIpKey(req);
  },
  message: 'Too many statistics events. Please slow down.',
  standardHeaders: true,
  legacyHeaders: false,
});

export const trafficEventsRouter = express.Router();
trafficEventsRouter.post('/events', trafficEventsRateLimiter, recordTrafficEventBatch);

export const trafficInsightsRouter = express.Router();
trafficInsightsRouter.get(
  '/traffic',
  statisticsRateLimiter,
  requireInsightsEntitlement,
  getTrafficInsights,
);
