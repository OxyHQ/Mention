/**
 * The one sender of IndexNow submissions (`indexNow.ts`).
 *
 * Started by `startSchedulers()` on the elected leader. It looks every minute
 * and sends at most once per {@link INDEXNOW_WINDOW_MS}: the window is claimed
 * in Redis, so a change of leader cannot send twice inside it. A submission that
 * may pass later (a network failure, 429, 5xx) goes back in the set and leaves
 * with the next one; any other refusal is logged and dropped.
 */

import { logger } from '../../utils/logger';
import { getRedisClient } from '../../utils/redis';
import {
  INDEXNOW_BATCH_LIMIT,
  INDEXNOW_PENDING_KEY,
  INDEXNOW_WINDOW_MS,
  isIndexNowEnabled,
  postToIndexNow,
  queueIndexNow,
} from './indexNow';
import { listedPostUrls, listedProfileUrls } from './seoSitemap';

const WINDOW_KEY = 'seo:indexnow:v2:window';
const CHECK_INTERVAL_MS = 60_000;

/** The URLs the queued entries stand for, each once. */
async function resolveEntries(entries: readonly string[]): Promise<string[]> {
  const postIds: string[] = [];
  const profileIds: string[] = [];
  const urls: string[] = [];
  for (const entry of entries) {
    if (entry.startsWith('post:')) postIds.push(entry.slice('post:'.length));
    else if (entry.startsWith('profile:')) profileIds.push(entry.slice('profile:'.length));
    else urls.push(entry);
  }
  const [posts, profiles] = await Promise.all([
    listedPostUrls(postIds),
    listedProfileUrls(profileIds),
  ]);
  return [...new Set([...urls, ...posts, ...profiles])];
}

/** Send what waits, if the window allows. Never throws. */
export async function flushIndexNow(): Promise<void> {
  if (!isIndexNowEnabled()) return;
  let entries: string[] = [];
  try {
    const redis = getRedisClient();
    if (!redis.isReady || (await redis.sCard(INDEXNOW_PENDING_KEY)) === 0) return;
    const claimed = await redis.set(WINDOW_KEY, '1', { NX: true, PX: INDEXNOW_WINDOW_MS });
    if (!claimed) return;
    entries = await redis.sPopCount(INDEXNOW_PENDING_KEY, INDEXNOW_BATCH_LIMIT);
    const urls = await resolveEntries(entries);
    if (urls.length === 0) return;
    const status = await postToIndexNow(urls);
    const report = { status, urls: urls.length };
    if (status === 200 || status === 202) {
      logger.info('[IndexNow] submitted', report);
      return;
    }
    logger.warn('[IndexNow] submission refused', report);
    if (status === 0 || status === 429 || status >= 500) await queueIndexNow(entries);
  } catch (error) {
    logger.warn('[IndexNow] submission failed', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
    await queueIndexNow(entries);
  }
}

let timer: ReturnType<typeof setInterval> | null = null;

export const indexNowJob = {
  start(): void {
    if (timer) return;
    timer = setInterval(() => void flushIndexNow(), CHECK_INTERVAL_MS);
    timer.unref?.();
  },
  stop(): void {
    if (timer) clearInterval(timer);
    timer = null;
  },
};
