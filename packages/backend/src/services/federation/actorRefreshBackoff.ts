/**
 * What the stale-profile refresh remembers about accounts it could not read.
 *
 * `federated_actors.last_fetched_at` says when a profile was last READ, so a
 * failed attempt cannot stamp it, and an account that always fails (gone,
 * refusing, unverifiable) would stay the longest-waiting one and fill every
 * batch. Its attempts are kept in Redis instead: a sorted set of the accounts
 * waiting for a retry, which the candidate query leaves out, and a count of
 * failures in a row that doubles the wait.
 *
 * Without Redis nothing is remembered and every stale account is eligible. Both
 * structures are bounded by what the job can attempt within the longest wait.
 */

import { MtnConfig } from '@mention/shared-types';
import { getRedisClient } from '../../utils/redis';
import { withRedisFallback } from '../../utils/redisHelpers';
import { logger } from '../../utils/logger';

const WAITING_KEY = 'federation:actor-refresh:waiting';
const failuresKey = (uri: string) => `federation:actor-refresh:failures:${uri}`;

/** The accounts whose last refresh failed and whose wait has not passed. */
export async function actorsAwaitingRetry(now: number = Date.now()): Promise<string[]> {
  const client = getRedisClient();
  try {
    return await withRedisFallback(
      client,
      async () => {
        await client.zRemRangeByScore(WAITING_KEY, '-inf', now);
        return client.zRangeByScore(WAITING_KEY, now, '+inf');
      },
      [],
      'actor-refresh:waiting',
    );
  } catch (error) {
    logger.warn('[FedSync] could not read the actor refresh backoff', { error: String(error) });
    return [];
  }
}

/** Remember how one refresh attempt went. Never throws. */
export async function recordActorRefreshAttempt(
  uri: string,
  succeeded: boolean,
  now: number = Date.now(),
): Promise<void> {
  const { failureBackoffBaseMs, failureBackoffMaxMs } = MtnConfig.federation.actorRefresh;
  const client = getRedisClient();
  try {
    await withRedisFallback(
      client,
      async () => {
        if (succeeded) {
          await client.del(failuresKey(uri));
          await client.zRem(WAITING_KEY, uri);
          return;
        }
        const failures = await client.incr(failuresKey(uri));
        // Outlives the wait it sets, so the next failure doubles it.
        await client.expire(failuresKey(uri), Math.ceil((failureBackoffMaxMs * 2) / 1000));
        const wait = Math.min(failureBackoffBaseMs * 2 ** (failures - 1), failureBackoffMaxMs);
        await client.zAdd(WAITING_KEY, { score: now + wait, value: uri });
      },
      undefined,
      'actor-refresh:record',
    );
  } catch (error) {
    logger.warn('[FedSync] could not record an actor refresh attempt', { error: String(error) });
  }
}
