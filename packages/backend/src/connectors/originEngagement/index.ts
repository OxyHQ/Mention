/**
 * Origin engagement totals for the posts about to be shown (`store.ts` says what
 * they are and what they never touch).
 */

import { logger } from '../../utils/logger';
import { readOriginSnapshots, refreshIntervalMs, type OriginSnapshot } from './store';
import type { OriginRefreshJob } from './refresh';
import { originTarget, type OriginPost, type OriginTarget } from './target';

type ShownPost = OriginPost & { id?: string; createdAt?: unknown };

/**
 * The stored snapshots of the imported posts among `posts`, one Redis read for
 * all of them and none when there are none, and a background read queued for
 * whichever are missing or stale. `live` marks a post somebody opened. Never
 * rejects: without totals the stored counters show.
 */
export async function loadOriginEngagement(
  posts: readonly ShownPost[],
  options: { live?: boolean } = {},
): Promise<Map<string, OriginSnapshot>> {
  try {
    const eligible = new Map<string, { target: OriginTarget; createdAt: number }>();
    for (const post of posts) {
      const target = post.id ? originTarget(post) : undefined;
      if (!post.id || !target) continue;
      const createdAt = new Date((post.createdAt ?? 0) as string | number | Date).getTime();
      eligible.set(post.id, { target, createdAt: Number.isFinite(createdAt) ? createdAt : 0 });
    }
    if (eligible.size === 0) return new Map();
    const snapshots = await readOriginSnapshots([...eligible.keys()]);
    const now = Date.now();
    const due = [...eligible]
      .filter(([postId, { createdAt }]) => {
        const snapshot = snapshots.get(postId);
        return !snapshot || now - snapshot.fetchedAt >= refreshIntervalMs(createdAt, now);
      })
      .map(([postId, job]) => ({ postId, ...job, live: options.live === true }));
    if (due.length > 0) void queue(due);
    return snapshots;
  } catch (error) {
    logger.warn('[OriginEngagement] totals unavailable', {
      error: error instanceof Error ? error.message : String(error),
    });
    return new Map();
  }
}

/** Hand the due posts to the queue, whose module loads only when it is needed. */
async function queue(due: readonly OriginRefreshJob[]): Promise<void> {
  try {
    const { requestOriginRefresh } = await import('./refresh.js');
    requestOriginRefresh(due);
  } catch (error) {
    logger.warn('[OriginEngagement] could not queue a refresh', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
