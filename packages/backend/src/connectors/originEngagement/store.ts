/**
 * The totals an imported post has ON ITS OWN NETWORK, kept for DISPLAY.
 *
 * `posts.stats_*` count records Mention holds: a `likes` row, a repost post, a
 * reply post. For an imported post those exist only for the accounts known here,
 * so the counters are a small fraction of what the post's own network shows, and
 * they stay what they are: ranking, search floors, popular feeds, insights and
 * reconciliation read them and nothing here writes them.
 *
 * What the origin reports lives in Redis, apart from those columns, and is
 * applied only where a count is shown: `shown = max(stored, origin)`. A maximum
 * and never a sum, because the origin's total already contains the engagement
 * imported from it, and an ActivityPub origin also receives what is done here.
 * Popularity elsewhere therefore changes no ordering in Mention.
 *
 * Fail-soft throughout: with no snapshot, or no Redis, the stored counter shows.
 */

import { createCache } from '../../utils/cache';

export type OriginNetwork = 'bluesky' | 'x' | 'activitypub';

/** What an origin reports. A number it does not publish is absent, never zero. */
export interface OriginCounts {
  likes?: number;
  reposts?: number;
  replies?: number;
  quotes?: number;
}

export interface OriginSnapshot extends OriginCounts {
  network: OriginNetwork;
  /** Epoch ms of the successful read. */
  fetchedAt: number;
}

/** How long totals outlive the last successful read of them. */
export const SNAPSHOT_TTL_SECONDS = 7 * 24 * 60 * 60;

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

const cache = createCache({ name: 'OriginEngagement', ttlSeconds: SNAPSHOT_TTL_SECONDS });

const snapshotKey = (postId: string) => `engagement:origin:v1:${postId}`;

/** The stored snapshots of these posts, in one round trip; a miss is absent. */
export async function readOriginSnapshots(
  postIds: readonly string[],
): Promise<Map<string, OriginSnapshot>> {
  const found = new Map<string, OriginSnapshot>();
  if (postIds.length === 0) return found;
  const values = await cache.getMany<OriginSnapshot>(postIds.map(snapshotKey));
  values.forEach((value, index) => {
    if (value) found.set(postIds[index], value);
  });
  return found;
}

export async function readOriginSnapshot(postId: string): Promise<OriginSnapshot | undefined> {
  return (await readOriginSnapshots([postId])).get(postId);
}

export async function writeOriginSnapshot(postId: string, snapshot: OriginSnapshot): Promise<void> {
  await cache.set(snapshotKey(postId), snapshot);
}

/** A young post's totals move by the minute; an old one's barely at all. */
export function refreshIntervalMs(createdAt: number, now = Date.now()): number {
  const age = now - createdAt;
  if (age < DAY_MS) return 15 * MINUTE_MS;
  if (age < 7 * DAY_MS) return 3 * HOUR_MS;
  return DAY_MS;
}

/**
 * Whether what a person does here reaches the origin, and so ends up inside its
 * total. Mention delivers likes and reposts over ActivityPub; it sends nothing
 * to Bluesky or X.
 */
export function originReceivesMentionEngagement(network: OriginNetwork): boolean {
  return network === 'activitypub';
}

/**
 * The count to show: the stored one, or the origin's when that is larger.
 *
 * `own` is the one engagement the origin's total is known to be missing: the
 * reader's, either on a network Mention sends nothing to or just made and not in
 * the snapshot yet. Without it the reader's like would not move the number.
 */
export function shownCount(stored: number, origin: number | undefined, own = false): number {
  return origin === undefined ? stored : Math.max(stored, origin + (own ? 1 : 0));
}
