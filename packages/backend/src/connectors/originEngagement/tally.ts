/**
 * Hourly counts of what the origin totals did, fleet-wide, for the public status
 * (`status.ts`): the same events the metrics count, readable without access to
 * the metrics. Counts only: no post, account or host is named.
 *
 * Each process adds to a buffer and writes it every {@link FLUSH_MS}. One hash
 * per hour, kept {@link TALLY_HOURS} hours: at most {@link TALLY_HOURS} + 2 keys
 * of a few hundred small fields (under 512 KB in all), every one with a TTL.
 *
 * Best effort: what cannot be written is lost, and an evicted hour reads as empty.
 */

import { config } from '../../config';
import { logger } from '../../utils/logger';
import { getRedisClient } from '../../utils/redis';
import { withRedisDeadline } from '../../utils/redisHelpers';

const HOUR_MS = 60 * 60_000;
export const FLUSH_MS = 15_000;
export const TALLY_HOURS = 24;
const TTL_SECONDS = (TALLY_HOURS + 2) * 60 * 60;

export const tallyKey = (hour: number) => `engagement:origin:v3:tally:${hour}`;

/** hour → field → count, not yet written. */
const buffer = new Map<number, Map<string, number>>();
let timer: ReturnType<typeof setTimeout> | undefined;

/** Test seam. */
export function resetOriginTally(): void {
  buffer.clear();
  if (timer) clearTimeout(timer);
  timer = undefined;
}

/** Count `amount` of `<mode>:<via>:<source>:<result>` in the current hour. Never throws. */
export function tallyOrigin(
  via: 'import' | 'view' | 'request',
  source: string,
  result: string,
  amount = 1,
): void {
  const hour = Math.floor(Date.now() / HOUR_MS);
  // A process that cannot write keeps no more than the hours that would be kept.
  for (const held of buffer.keys()) if (held <= hour - TALLY_HOURS) buffer.delete(held);
  const fields = buffer.get(hour) ?? new Map<string, number>();
  const field = `${config.federation.originTotals}:${via}:${source}:${result}`;
  fields.set(field, (fields.get(field) ?? 0) + amount);
  buffer.set(hour, fields);
  schedule();
}

function schedule(): void {
  if (timer) return;
  timer = setTimeout(() => {
    timer = undefined;
    void flushOriginTally();
  }, FLUSH_MS);
  timer.unref?.();
}

const ADD_SCRIPT = `
for i = 2, #ARGV, 2 do redis.call('hincrby', KEYS[1], ARGV[i], ARGV[i + 1]) end
redis.call('expire', KEYS[1], ARGV[1])
return 1
`;

/** Write what is buffered. What a ready Redis does not confirm is dropped, never counted twice. */
export async function flushOriginTally(): Promise<void> {
  for (const [hour, fields] of [...buffer]) {
    try {
      const client = getRedisClient();
      if (!client.isReady) {
        schedule();
        return;
      }
      buffer.delete(hour);
      await withRedisDeadline(() =>
        client.eval(ADD_SCRIPT, {
          keys: [tallyKey(hour)],
          arguments: [
            String(TTL_SECONDS),
            ...[...fields].flatMap(([field, count]) => [field, String(count)]),
          ],
        }),
      );
    } catch (error) {
      logger.debug('[OriginEngagement] could not write the tally', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

const READ_SCRIPT = `
local hours = {}
for i = 1, #KEYS do hours[i] = redis.call('hgetall', KEYS[i]) end
return hours
`;

export type TallyCounts = Record<string, number>;

export interface OriginTally {
  currentHour: TallyCounts;
  previousHour: TallyCounts;
  /** The current hour and the 23 before it. */
  last24Hours: TallyCounts;
}

/** The fleet's counts, or `null` when Redis cannot answer. */
export async function readOriginTally(now = Date.now()): Promise<OriginTally | null> {
  await flushOriginTally();
  const hour = Math.floor(now / HOUR_MS);
  let reply: unknown;
  try {
    const client = getRedisClient();
    if (!client.isReady) return null;
    reply = await withRedisDeadline(() =>
      client.eval(READ_SCRIPT, {
        keys: Array.from({ length: TALLY_HOURS }, (_, back) => tallyKey(hour - back)),
        arguments: [],
      }),
    );
  } catch {
    return null;
  }
  if (!Array.isArray(reply)) return null;
  const tally: OriginTally = { currentHour: {}, previousHour: {}, last24Hours: {} };
  reply.forEach((flat, back) => {
    if (!Array.isArray(flat)) return;
    for (let index = 0; index + 1 < flat.length; index += 2) {
      const field = String(flat[index]);
      const count = Number(flat[index + 1]);
      if (!Number.isFinite(count)) continue;
      tally.last24Hours[field] = (tally.last24Hours[field] ?? 0) + count;
      if (back === 0) tally.currentHour[field] = count;
      if (back === 1) tally.previousHour[field] = count;
    }
  });
  return tally;
}
