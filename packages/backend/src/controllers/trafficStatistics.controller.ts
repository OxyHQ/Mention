/**
 * Anonymous traffic counters (OxyHQ/Mention#2371): the ingest of profile visits
 * and post link clicks, and the active account's read of its own counts.
 *
 * PRIVACY INVARIANT: nothing here returns or logs a viewer. The ingest keeps no
 * trace of its caller beyond a 24-hour, salted Redis dedupe marker
 * (`services/traffic/trafficEvents.ts`), and the read returns sums of counters.
 */

import type { Response } from 'express';
import { z } from 'zod';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import {
  TRAFFIC_EVENT_BATCH_MAX,
  TRAFFIC_INSIGHTS_DEFAULT_DAYS,
  TRAFFIC_INSIGHTS_MAX_DAYS,
} from '@mention/shared-types';
import { trafficInsightsFor } from '../services/traffic/trafficInsights';
import { recordTrafficEvents } from '../services/traffic/trafficEvents';
import { logger } from '../utils/logger';
import { queryInt } from '../utils/queryParams';

const id = z.string().trim().min(1).max(128);

const TrafficEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('profile_visit'), profileId: id, fromPostId: id.optional() }),
  z.object({ type: z.literal('link_click'), postId: id }),
]);

const TrafficEventBatchSchema = z.object({
  events: z.array(TrafficEventSchema).min(1).max(TRAFFIC_EVENT_BATCH_MAX),
});

/**
 * `POST /statistics/events` — anonymous or signed in. Answers 202 for any
 * well-formed batch whether or not an event was counted, so the response says
 * nothing about dedupe state or which targets exist; a malformed one is a 400.
 * The client never waits on it (`frontend/lib/trafficReporter.ts`).
 */
export async function recordTrafficEventBatch(req: AuthRequest, res: Response) {
  const parsed = TrafficEventBatchSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Invalid traffic event batch' });
  }
  try {
    await recordTrafficEvents(parsed.data.events, { userId: req.user?.id, ip: req.ip });
  } catch (error) {
    logger.debug('[TrafficStatistics] batch dropped', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
  }
  res.status(202).end();
}

/** `days` clamped to 1..400; anything unparsable is the default. */
export function requestedTrafficDays(value: unknown): number {
  const parsed = queryInt(value);
  if (parsed === undefined || !Number.isFinite(parsed)) return TRAFFIC_INSIGHTS_DEFAULT_DAYS;
  return Math.min(TRAFFIC_INSIGHTS_MAX_DAYS, Math.max(1, Math.trunc(parsed)));
}

/**
 * `GET /statistics/traffic?days=` — the authenticated (active) account's own
 * profile visits per day and its posts' link clicks and post-started profile
 * visits. Counts only.
 */
export async function getTrafficInsights(req: AuthRequest, res: Response) {
  const userId = req.user?.id;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });
  try {
    res.json(await trafficInsightsFor(userId, requestedTrafficDays(req.query.days)));
  } catch (error) {
    logger.error('[TrafficStatistics] Error fetching traffic insights:', error);
    res.status(500).json({ message: 'Error fetching traffic insights' });
  }
}
