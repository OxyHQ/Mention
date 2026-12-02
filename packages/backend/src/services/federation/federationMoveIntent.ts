import { getRedisClient } from '../../utils/redis';

/** The inbox, delivery policy, and Move runner share a claim that survives an uncertain enqueue. */
export function moveIntentKey(sourceDomain: string, targetDomain: string): string {
  return `ap:federation-move:intent:${sourceDomain}:${targetDomain}`;
}

export async function hasFederationMoveIntent(
  accountId: string,
  sourceDomain: string,
  target: string,
): Promise<boolean> {
  const redis = getRedisClient();
  if (!redis.isReady) throw new Error('Federation Move intent store is unavailable');
  return (
    (await redis.hGet(moveIntentKey(sourceDomain, new URL(target).host), accountId)) === target
  );
}
