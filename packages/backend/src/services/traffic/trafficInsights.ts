/**
 * The active account's anonymous traffic counts (#2371): profile visits per UTC
 * day, and its posts' link clicks and post-started profile visits. Sums of
 * counters only; see `db/traffic/trafficMetricsRepository.ts`.
 */

import type { TrafficInsightsResponse } from '@mention/shared-types';
import {
  postLinkTotals,
  profileVisitsByDay,
  topPostsByLinkTraffic,
  utcDay,
} from '../../db/traffic/trafficMetricsRepository';

const TOP_POSTS_LIMIT = 10;

/** The trailing `days` UTC days ending on `now`'s day, oldest first. */
export function trafficDays(days: number, now = new Date()): string[] {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Array.from({ length: days }, (_, i) =>
    utcDay(new Date(today - (days - 1 - i) * 24 * 60 * 60 * 1000)),
  );
}

export async function trafficInsightsFor(
  oxyUserId: string,
  windowDays: number,
  now = new Date(),
): Promise<TrafficInsightsResponse> {
  const days = trafficDays(windowDays, now);
  const today = utcDay(now);
  const window = { startDay: days[0] ?? today, endDay: days[days.length - 1] ?? today };
  const [visitsByDay, postTotals, topPosts] = await Promise.all([
    profileVisitsByDay(oxyUserId, window),
    postLinkTotals(oxyUserId, window),
    topPostsByLinkTraffic(oxyUserId, window, TOP_POSTS_LIMIT),
  ]);
  const dailyProfileVisits = days.map((day) => ({ day, visits: visitsByDay.get(day) ?? 0 }));
  return {
    period: { ...window, days: days.length },
    totals: {
      profileVisits: dailyProfileVisits.reduce((sum, row) => sum + row.visits, 0),
      linkClicks: postTotals.linkClicks,
      profileVisitsFromPosts: postTotals.profileVisits,
    },
    dailyProfileVisits,
    topPosts,
  };
}
