/**
 * Origin engagement totals for the posts about to be shown (`store.ts` says what
 * they are, what they never touch and what they cost). Every entry point here
 * does nothing at all while the operator's switch is off.
 */

import { eq } from 'drizzle-orm';
import { getDb } from '../../db/postgres';
import { posts } from '../../db/schema/posts';
import { logger } from '../../utils/logger';
import type { OriginRefreshJob } from './refresh';
import {
  adjustOriginCount,
  originEngagementEnabled,
  readOriginRecords,
  refreshIntervalMs,
  type OriginSnapshot,
} from './store';
import { originTarget, originTargetFor, type OriginPost, type OriginTarget } from './target';

type ShownPost = OriginPost & { id?: string; createdAt?: unknown };

function describe(error: unknown): { error: string } {
  return { error: error instanceof Error ? error.message : String(error) };
}

/**
 * The stored snapshots of the imported posts among `shown`, one Redis read for
 * all of them and none when there are none, and a background read queued for
 * whichever are due. `priority` marks a post somebody opened. Never rejects:
 * without totals the stored counters show.
 */
export async function loadOriginEngagement(
  shown: readonly ShownPost[],
  options: { priority?: boolean } = {},
): Promise<Map<string, OriginSnapshot>> {
  const snapshots = new Map<string, OriginSnapshot>();
  if (!originEngagementEnabled()) return snapshots;
  try {
    const eligible = new Map<string, { target: OriginTarget; createdAt: number }>();
    for (const post of shown) {
      const target = post.id ? originTarget(post) : undefined;
      if (!post.id || !target) continue;
      const createdAt = new Date((post.createdAt ?? 0) as string | number | Date).getTime();
      eligible.set(post.id, { target, createdAt: Number.isFinite(createdAt) ? createdAt : 0 });
    }
    if (eligible.size === 0) return snapshots;
    const records = await readOriginRecords([...eligible.keys()]);
    const now = Date.now();
    const due: OriginRefreshJob[] = [];
    for (const [postId, { target, createdAt }] of eligible) {
      const record = records.get(postId);
      // A snapshot read from another network is not this post's.
      if (record?.snapshot?.network === target.network) snapshots.set(postId, record.snapshot);
      if (!record || now - record.attemptedAt >= refreshIntervalMs(createdAt, now)) {
        due.push({ postId, target, createdAt, priority: options.priority === true });
      }
    }
    if (due.length > 0) void queue(due);
  } catch (error) {
    logger.warn('[OriginEngagement] totals unavailable', describe(error));
  }
  return snapshots;
}

/**
 * The snapshot a path holding only a post id may apply, for the vote response and
 * the live room: held in Redis AND the post still eligible now. A post that has
 * since been limited or unpublished shows its stored counters.
 */
export async function loadShownOriginSnapshot(postId: string): Promise<OriginSnapshot | undefined> {
  if (!originEngagementEnabled()) return undefined;
  try {
    const snapshot = (await readOriginRecords([postId])).get(postId)?.snapshot;
    if (!snapshot) return undefined;
    const [row] = await getDb()
      .select({
        visibility: posts.visibility,
        status: posts.status,
        boostOf: posts.repostOf,
        activityId: posts.federationActivityId,
      })
      .from(posts)
      .where(eq(posts.id, postId))
      .limit(1);
    if (!row) return undefined;
    const target = originTargetFor(row, row.activityId);
    return target?.network === snapshot.network ? snapshot : undefined;
  } catch (error) {
    logger.warn('[OriginEngagement] totals unavailable', describe(error));
    return undefined;
  }
}

/**
 * Somebody here liked or reposted a post, or took it back, and its origin is
 * being told. Never rejects.
 */
export async function recordMentionEngagement(
  postId: string,
  field: 'likes' | 'reposts',
  delta: 1 | -1,
): Promise<void> {
  if (!originEngagementEnabled()) return;
  await adjustOriginCount(postId, field, delta);
}

/** Hand the due posts to the queue, whose module loads only when it is needed. */
async function queue(due: readonly OriginRefreshJob[]): Promise<void> {
  try {
    const { requestOriginRefresh } = await import('./refresh.js');
    requestOriginRefresh(due);
  } catch (error) {
    logger.warn('[OriginEngagement] could not queue a refresh', describe(error));
  }
}
