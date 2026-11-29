/**
 * The followed Bluesky accounts whose last read failed.
 *
 * A read stamps `last_outbox_sync_at` whether or not it worked, so with the poll
 * backoff enforced a failed one would wait the long interval as if it had
 * delivered. The failed accounts are kept in a Redis sorted set instead: the
 * periodic sync reads them again on the 15-minute cadence, with the wide page a
 * read after a wait asks for, until one works. The set holds only accounts that
 * are failing, an entry older than the long interval is dropped, and the set
 * itself expires that long after the last failure.
 *
 * A set that cannot be read is unknown health: nobody is backed off.
 */

import { MtnConfig } from '@mention/shared-types';
import { logger } from '../../utils/logger';
import { getRedisClient } from '../../utils/redis';
import { withRedisFallback } from '../../utils/redisHelpers';

const FAILED_KEY = 'federation:atproto:failed-reads';

/** The accounts whose last read failed, or `undefined` when that cannot be told. */
export async function failedAtprotoReads(
  now: number = Date.now(),
): Promise<Set<string> | undefined> {
  const { healthyPollIntervalMs } = MtnConfig.federation.followedPollBackoff.atproto;
  const client = getRedisClient();
  try {
    return await withRedisFallback<Set<string> | undefined>(
      client,
      async () => {
        await client.zRemRangeByScore(FAILED_KEY, '-inf', now - healthyPollIntervalMs);
        return new Set(await client.zRangeByScore(FAILED_KEY, '-inf', '+inf'));
      },
      undefined,
      'atproto:failed-reads',
    );
  } catch (error) {
    logger.warn('[atproto] could not read the failed account reads', { error: String(error) });
    return undefined;
  }
}

/** Remember how a read of a followed account went. Never throws. */
export async function recordAtprotoReadOutcome(
  uri: string,
  failed: boolean,
  now: number = Date.now(),
): Promise<void> {
  const { healthyPollIntervalMs } = MtnConfig.federation.followedPollBackoff.atproto;
  const client = getRedisClient();
  try {
    await withRedisFallback(
      client,
      async () => {
        if (!failed) {
          await client.zRem(FAILED_KEY, uri);
          return;
        }
        // A pipeline, never a MULTI (`utils/redisHelpers.ts`).
        await client
          .multi()
          .zAdd(FAILED_KEY, { score: now, value: uri })
          .expire(FAILED_KEY, Math.ceil(healthyPollIntervalMs / 1000))
          .execAsPipeline();
      },
      undefined,
      'atproto:failed-reads',
    );
  } catch (error) {
    logger.warn('[atproto] could not record an account read', { error: String(error) });
  }
}
