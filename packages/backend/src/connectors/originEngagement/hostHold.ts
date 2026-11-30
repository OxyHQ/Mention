/**
 * The hosts this process was told to leave alone, kept in memory beside the Redis
 * key (`limits.ts` `backOffOriginHost`): the key carries a TTL, so a full cache
 * Redis can evict it, and a process that was told to wait must still wait.
 */

/** Expired entries are dropped once the map holds this many. */
const PRUNE_AT = 500;

const holds = new Map<string, number>();

/** Test seam. */
export function resetHostHolds(): void {
  holds.clear();
}

/** Leave `host` alone, in this process, for `seconds`. */
export function holdHost(host: string, seconds: number, now = Date.now()): void {
  if (holds.size >= PRUNE_AT) {
    for (const [held, until] of holds) if (until <= now) holds.delete(held);
  }
  holds.set(host, Math.max(holds.get(host) ?? 0, now + seconds * 1_000));
}

export function isHostHeld(host: string, now = Date.now()): boolean {
  return (holds.get(host) ?? 0) > now;
}
