import { isCrowdSourceApiError, isCrowdSourceError } from '@crowdsource.you/core';

import { createCache } from '../../utils/cache';
import { logger } from '../../utils/logger';
import { getCrowdSourceClient } from '../moderation/crowdSourceClient';

/**
 * Whether an account's Ethos is below zero: the ONE answer Mention's search
 * visibility reads (the page head's robots, the sitemaps, the lists a page
 * links). Mention computes nothing; the number is CrowdSource's own, read as a
 * first-party service (`client.ethos.balanceOf`, no purpose and no consent).
 *
 * ## The switch is CrowdSource's
 *
 * Scores are shown only while the `active` field of CrowdSource's one
 * `ethos_settings` record is on; while it is off (no row, today) every balance
 * read answers `503`. That refusal IS the switch, so nothing here adds a flag or
 * an environment variable: with scoring off no account ever has a verdict, every
 * answer below is `false`, and every page and sitemap is what it was before this
 * existed. Switching scoring on is the only act that makes an account's page
 * `noindex`.
 *
 * ## Failure is "not negative"
 *
 * A read that fails (`503` while scoring is off, `429`, an outage, a refused
 * credential, a slow answer) gives no verdict, and no verdict is `false`: the
 * account stays indexable, as it is today. The first failure pauses every read
 * for {@link PAUSE_MS}, so an off switch costs one refused request per task per
 * pause rather than one per page, and a struggling service is not asked again on
 * every crawl. A verdict, either way, is remembered for {@link VERDICT_TTL_SECONDS}
 * across tasks: an account whose Ethos moves back to zero or above is indexable
 * again within that time, with nothing stored per account.
 */

/** How long a verdict (negative or not) is kept, in every task. */
export const VERDICT_TTL_SECONDS = 5 * 60;
/** After a failed read, nobody's Ethos is read for this long. */
const PAUSE_MS = 5 * 60 * 1000;
/** One read waits this long before it gives no verdict. */
const READ_DEADLINE_MS = 1500;
/** How many accounts a batch asks about at once. */
const BATCH_SIZE = 25;
const KEY_PREFIX = 'ethos-negative:v1:';

const cache = createCache({ name: 'EthosStanding', ttlSeconds: VERDICT_TTL_SECONDS });

let pausedUntil = 0;

/**
 * An answer about the person, not about the service: CrowdSource holds no
 * record of them (`404`) or does not process their region
 * (`region_not_eligible`). Nothing is recorded for them, so their Ethos is not
 * below zero, and that is remembered like any verdict.
 */
function isNoStanding(error: unknown): boolean {
  return isCrowdSourceApiError(error) && (error.status === 404 || error.isRegionNotEligible);
}

async function readNegative(oxyUserId: string): Promise<boolean> {
  // A pause or a missing client is no answer, so it is thrown and never reaches the cache.
  if (Date.now() < pausedUntil) throw new Error('Ethos reads are paused');
  try {
    const client = getCrowdSourceClient();
    if (!client) throw new Error('No CrowdSource client');
    const { total } = await client.ethos.balanceOf(oxyUserId, {
      signal: AbortSignal.timeout(READ_DEADLINE_MS),
    });
    return total < 0;
  } catch (error) {
    if (isNoStanding(error)) return false;
    pausedUntil = Date.now() + PAUSE_MS;
    // `503` is scoring being off and `429` a limit: expected, so quiet. Anything else
    // (a refused credential, a malformed answer, a timeout) deserves attention.
    const expected = isCrowdSourceError(error) && error.retryable;
    logger[expected ? 'debug' : 'warn']('[Ethos] standing unavailable; reads paused', {
      retryable: expected,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

/**
 * Whether this account's Ethos is below zero. `false` for any account without a
 * verdict, whatever the reason (see the file's comment).
 */
export async function hasNegativeEthos(oxyUserId: string): Promise<boolean> {
  if (!oxyUserId || Date.now() < pausedUntil) return false;
  try {
    return await cache.getOrCompute(KEY_PREFIX + oxyUserId, () => readNegative(oxyUserId));
  } catch {
    return false;
  }
}

/**
 * The accounts among these whose Ethos is below zero. Read a bounded group at a
 * time, with one cache read per group, so a sitemap build over every author is
 * neither one request each nor all at once; once a read fails the rest of the
 * batch is answered `false` without asking.
 */
export async function negativeEthosAmong(oxyUserIds: Iterable<string>): Promise<Set<string>> {
  const ids = [...new Set(oxyUserIds)].filter(Boolean);
  const negative = new Set<string>();
  for (let start = 0; start < ids.length && Date.now() >= pausedUntil; start += BATCH_SIZE) {
    const group = ids.slice(start, start + BATCH_SIZE);
    const verdicts = await Promise.all(
      cache
        .getOrComputeEach(
          group.map((id) => ({ key: KEY_PREFIX + id, compute: () => readNegative(id) })),
        )
        .map((verdict) => verdict.catch(() => false)),
    );
    group.forEach((id, index) => {
      if (verdicts[index]) negative.add(id);
    });
  }
  return negative;
}

/** Test hook: forget a pause. */
export function resetEthosStanding(): void {
  pausedUntil = 0;
}
