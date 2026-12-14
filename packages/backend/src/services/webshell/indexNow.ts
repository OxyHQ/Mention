/**
 * IndexNow: tell Bing, Yandex, Naver, Seznam and the other IndexNow engines
 * which of Mention's public pages were published, edited or removed, instead of
 * waiting for them to re-crawl the sitemaps. One endpoint shares a submission
 * with every participating engine.
 *
 * Every producer adds to ONE Redis set ({@link INDEXNOW_PENDING_KEY}), from
 * whichever process saw the change; the scheduler leader sends it
 * (`indexNowJob.ts`), at most once per {@link INDEXNOW_WINDOW_MS}. What is
 * queued:
 *  - a local post published or edited, and its author's profile;
 *  - the page of a local post that was deleted, and of a deleted account;
 *  - a local profile Oxy or Mention says changed;
 *  - the static pages that are new or changed (the sitemap build).
 *
 * A `post:` or `profile:` entry is resolved to a URL only when it is sent, by the
 * rules the sitemaps list by, so a remote, private or opted-out account's pages
 * are never submitted. A removed page is queued as its URL, decided before the
 * row goes. Production only: no other environment submits anything.
 */

import { PostVisibility } from '@mention/shared-types';
import { config } from '../../config';
import type { PostRecord } from '../../db/posts/postRecord';
import { logger } from '../../utils/logger';
import { getRedisClient } from '../../utils/redis';
import { isFederatedPost } from './indexability';

/**
 * PUBLIC by design, not a secret: IndexNow fetches `<web origin>/<key>.txt` to
 * check a submission is ours.
 */
export const INDEXNOW_KEY = 'a2373742832a320c03ce73853156c9c8';
/** IndexNow's shared endpoint; it forwards to every participating engine. */
export const INDEXNOW_ENDPOINT = 'https://api.indexnow.org/indexnow';
/** The protocol's limit of URLs in one POST. */
export const INDEXNOW_BATCH_LIMIT = 10_000;
/** At most one POST in this long. */
export const INDEXNOW_WINDOW_MS = 5 * 60_000;
/** What waits to be sent: URLs, `post:<id>` and `profile:<oxyUserId>`. */
export const INDEXNOW_PENDING_KEY = 'seo:indexnow:v2:pending';
const INDEXNOW_REQUEST_TIMEOUT_MS = 15_000;

export function isIndexNowEnabled(): boolean {
  return config.indexNow.enabled;
}

/**
 * Hold entries for the next submission. Never throws and never waits on an
 * unready Redis: false when they were not held.
 */
export async function queueIndexNow(entries: readonly string[]): Promise<boolean> {
  if (!isIndexNowEnabled() || entries.length === 0) return false;
  try {
    const redis = getRedisClient();
    if (!redis.isReady) return false;
    await redis.sAdd(INDEXNOW_PENDING_KEY, [...entries]);
    return true;
  } catch (error) {
    logger.warn('[IndexNow] could not queue', {
      entries: entries.length,
      reason: error instanceof Error ? error.message : 'unknown',
    });
    return false;
  }
}

/** A post just published or edited. Only Mention's own public ones are queued. */
export function queuePostForIndexNow(post: PostRecord): void {
  if (
    post.status !== 'published' ||
    post.visibility !== PostVisibility.PUBLIC ||
    isFederatedPost(post)
  ) {
    return;
  }
  void queueIndexNow([`post:${post.id}`, ...(post.oxyUserId ? [`profile:${post.oxyUserId}`] : [])]);
}

/** A profile that changed; whether it is a listed local one is decided when sent. */
export function queueProfileForIndexNow(oxyUserId: string): void {
  void queueIndexNow([`profile:${oxyUserId}`]);
}

/** The canonical URL of a post's page. */
export function indexNowPostUrl(postId: string): string {
  return `${config.web.origin}/p/${encodeURIComponent(postId)}`;
}

/** One submission. Returns the HTTP status, or 0 for a network failure. */
export async function postToIndexNow(urlList: readonly string[]): Promise<number> {
  try {
    const response = await fetch(INDEXNOW_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        host: new URL(config.web.origin).host,
        key: INDEXNOW_KEY,
        keyLocation: `${config.web.origin}/${INDEXNOW_KEY}.txt`,
        urlList,
      }),
      signal: AbortSignal.timeout(INDEXNOW_REQUEST_TIMEOUT_MS),
    });
    await response.body?.cancel().catch(() => undefined);
    return response.status;
  } catch {
    return 0;
  }
}
