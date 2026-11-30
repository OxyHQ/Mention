/**
 * Take a person out of the trends, now.
 *
 * What switching off "Appear in trends" does, and what an account erasure does:
 * their `person` rows go and the cached trending responses that could still name
 * them go, so the very next read cannot show them. A module of its own, small on
 * purpose: the settings route calls it, and it must not drag the whole trending
 * pipeline into that route.
 */

import { and, eq } from 'drizzle-orm';
import { getDb } from '../../db/postgres';
import { trending } from '../../db/schema/discovery';
import { logger } from '../../utils/logger';
import { getRedisClient } from '../../utils/redis';

export async function removePersonFromTrends(accountId: string): Promise<void> {
  await getDb()
    .delete(trending)
    .where(and(eq(trending.type, 'person'), eq(trending.name, accountId)));
  try {
    const redis = await getRedisClient();
    if (!redis) return;
    const keys = await redis.keys('trending:*');
    if (keys.length > 0) await redis.del(keys);
  } catch (error) {
    // The rows are gone and the serving gate rechecks eligibility and the opt-out
    // within a minute, so a cache that could not be cleared costs seconds, not a leak.
    logger.warn('[Trending] Trending cache could not be cleared after a person opted out', {
      error,
    });
  }
}
