/**
 * `GET /statistics/user/activity`: what happened to the account's posts inside
 * a window, by event date. The figures and their semantics are
 * `services/engagement/accountActivity.ts`'s.
 */

import type { Response } from 'express';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import {
  ACTIVITY_MAX_WINDOW_DAYS,
  type AccountActivityPayload,
  queryAccountActivity,
} from '../services/engagement/accountActivity';
import { logger } from '../utils/logger';
import { queryInt } from '../utils/queryParams';
import { LocalTtlCache } from '../utils/localTtlCache';
import { resolveStatisticsSubject } from './statistics.controller';

const ACTIVITY_DEFAULT_WINDOW_DAYS = 30;

const activityCache = new LocalTtlCache<AccountActivityPayload>({
  ttlMs: 30_000,
  maxEntries: 500,
});

export function requestedActivityDays(value: unknown): number {
  const parsed = queryInt(value);
  return parsed === undefined
    ? ACTIVITY_DEFAULT_WINDOW_DAYS
    : Math.min(ACTIVITY_MAX_WINDOW_DAYS, Math.max(1, parsed));
}

/**
 * `GET /statistics/user/activity?days=` — event-window activity for the
 * session's account, or for an account the caller operates (`?accountId`, the
 * same gate as `GET /statistics/user`).
 */
export const getAccountActivity = async (req: AuthRequest, res: Response) => {
  try {
    const subject = await resolveStatisticsSubject(req);
    if (!subject.ok) {
      return res.status(subject.status).json({ message: subject.message });
    }
    const days = requestedActivityDays(req.query.days);
    const payload = await activityCache.getOrLoad(`${subject.subjectId}:${days}`, () =>
      queryAccountActivity(subject.subjectId, days),
    );
    res.json(payload);
  } catch (error) {
    logger.error('Error fetching account activity:', error);
    res.status(500).json({
      message: 'Error fetching account activity',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};
