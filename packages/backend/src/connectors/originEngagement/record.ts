/**
 * Writing what an origin reported into `post_origin_engagement`, for both
 * readers: the import capture (`capture.ts`) and the view refresh (`refresh.ts`).
 *
 * The database is shared and short of write capacity, so a row is written only
 * when it has something new to say:
 *
 *  - a post gets a row once an origin reports a total above zero;
 *  - an existing row is written when a total, its source or its miss count
 *    changes, never to move `observed_at` alone;
 *  - what an import carries rewrites a row at most once per
 *    {@link importRewriteIntervalMs}, unless it fills a total nobody knew;
 *  - one row at a time, in post-id order.
 */

import {
  createOriginRow,
  type LocalEngagers,
  type OriginTotalsWrite,
  readLocalEngagersBefore,
  readOriginRows,
  readPostObjectId,
  readUnmarkedLikers,
  type StoredOriginRow,
  updateOriginTotals,
} from '../../db/posts/originEngagementRepository';
import type { PostOriginSource } from '../../db/schema/engagement';
import { isFediverseSharingEnabled } from '../../services/federation/fediverseSharing';
import { classifyMirroredAccounts } from '../../services/federation/remoteAccountClassifier';
import { mapWithConcurrency } from '../../utils/concurrency';
import { logger } from '../../utils/logger';
import { atUriFromBridgyObjectUri } from '../activitypub/bridgy';
import { BRIDGY_FED_BOT_ACTOR_URI } from '../shared/bridgyActor';
import { hasOriginTotal, ORIGIN_COUNT_KEYS, type OriginCounts } from './counts';

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

/** A Like or Announce older than this had time to reach its origin. */
export const DELIVERY_GRACE_MS = 60_000;
/** Unmarked upvotes one new row will classify; a post with more is left without a row. */
export const MAX_UNMARKED_LIKERS = 2_000;
/** Accounts whose fediverse sharing is asked; the rest are taken as sharing. */
const MAX_CONSENT_CHECKS = 50;
const CONSENT_CONCURRENCY = 5;

/** How long a read of a viewed post stands: a young post's totals still move. */
export function refreshIntervalMs(createdAt: number, now = Date.now()): number {
  const age = now - createdAt;
  if (age < DAY_MS) return HOUR_MS;
  if (age < 7 * DAY_MS) return 6 * HOUR_MS;
  return DAY_MS;
}

/**
 * The shortest time between two rewrites of one row from import payloads. Longer
 * than a view's: a followed account's page is re-read every few minutes.
 */
export function importRewriteIntervalMs(createdAt: number, now = Date.now()): number {
  return now - createdAt < 7 * DAY_MS ? 6 * HOUR_MS : DAY_MS;
}

export interface OriginObservation {
  postId: string;
  source: PostOriginSource;
  counts: OriginCounts;
  observedAt: Date;
  /** When the post was written. */
  createdAt: Date;
  via: 'import' | 'view';
}

export type OriginWriteResult =
  | 'created'
  | 'updated'
  | 'unchanged'
  | 'throttled'
  /** No row and nothing above zero to start one with. */
  | 'empty'
  /** Whose votes are mirrored could not be settled: a later read tries again. */
  | 'deferred'
  | 'gone'
  | 'failed';

/** How many of `engagers` send what they do here to other servers. */
async function countSharing({ total, sample }: LocalEngagers): Promise<number> {
  const answers = await mapWithConcurrency(sample, CONSENT_CONCURRENCY, (id) =>
    isFediverseSharingEnabled(id),
  );
  const refused = answers.filter(
    (answer) => answer.status === 'fulfilled' && answer.value === false,
  ).length;
  // The ones not asked are taken as sharing.
  return total - refused;
}

/**
 * How many likes and reposts made on Mention the origin's totals already hold: a
 * Like or Announce by an account that shares to the fediverse, older than
 * {@link DELIVERY_GRACE_MS}.
 *
 * Only what Mention sends can be in them. An ActivityPub origin is sent all of
 * it. A Bluesky post stored through Bridgy Fed has it delivered to the bridge,
 * which carries it on only for accounts that follow the bridge's actor. A native
 * Bluesky post and an X one are sent nothing.
 */
async function includedByOrigin(
  observation: OriginObservation,
  mirrored: ReadonlySet<string>,
): Promise<{ likes: number; reposts: number }> {
  const none = { likes: 0, reposts: 0 };
  const { source, postId, observedAt, counts } = observation;
  let following: string | undefined;
  if (source === 'x') return none;
  if (source === 'atproto') {
    const objectId = await readPostObjectId(postId);
    if (!objectId || !atUriFromBridgyObjectUri(objectId)) return none;
    following = BRIDGY_FED_BOT_ACTOR_URI;
  }
  const engagers = await readLocalEngagersBefore({
    postId,
    before: new Date(observedAt.getTime() - DELIVERY_GRACE_MS),
    sampleSize: MAX_CONSENT_CHECKS,
    excluding: [...mirrored],
    following,
  });
  const [likes, reposts] = await Promise.all([
    countSharing(engagers.likes),
    countSharing(engagers.reposts),
  ]);
  // Never more than the total that is said to include them.
  return {
    likes: Math.min(likes, counts.likes ?? 0),
    reposts: Math.min(reposts, counts.reposts ?? 0),
  };
}

function writeOf(
  observation: OriginObservation,
  included: OriginTotalsWrite['included'],
): OriginTotalsWrite {
  const { postId, source, counts, observedAt } = observation;
  return { postId, source, counts, included, observedAt };
}

async function writeOne(
  observation: OriginObservation,
  row: StoredOriginRow | undefined,
): Promise<OriginWriteResult> {
  const { counts, observedAt, createdAt } = observation;
  if (row) {
    const known = ORIGIN_COUNT_KEYS.filter((key) => counts[key] !== undefined);
    const changed =
      row.source !== observation.source ||
      row.missCount > 0 ||
      known.some((key) => counts[key] !== row[key]);
    const age = observedAt.getTime() - row.observedAt.getTime();
    if (!changed || age < 0) return 'unchanged';
    if (
      observation.via === 'import' &&
      !known.some((key) => row[key] === null) &&
      age < importRewriteIntervalMs(createdAt.getTime(), observedAt.getTime())
    ) {
      return 'throttled';
    }
    const included = await includedByOrigin(observation, new Set());
    return (await updateOriginTotals(writeOf(observation, included))) ? 'updated' : 'unchanged';
  }

  if (!hasOriginTotal(counts)) return 'empty';
  const likers = await readUnmarkedLikers(observation.postId, MAX_UNMARKED_LIKERS + 1);
  if (likers.length > MAX_UNMARKED_LIKERS) return 'deferred';
  // Asked before the transaction opens: no lock is held across a call to Oxy.
  const mirrored = await classifyMirroredAccounts(likers);
  if (!mirrored) return 'deferred';
  const included = await includedByOrigin(observation, mirrored);
  return createOriginRow(writeOf(observation, included), [...mirrored]);
}

/**
 * Record each observation (one per post), one row at a time in post-id order. A
 * failed write is that observation's `failed` and costs the others nothing.
 */
export async function recordOriginTotals(
  observations: readonly OriginObservation[],
): Promise<Array<{ observation: OriginObservation; result: OriginWriteResult }>> {
  const ordered = [...observations].sort((a, b) => (a.postId < b.postId ? -1 : 1));
  const rows = await readOriginRows(ordered.map((observation) => observation.postId));
  const results: Array<{ observation: OriginObservation; result: OriginWriteResult }> = [];
  for (const observation of ordered) {
    let result: OriginWriteResult;
    try {
      result = await writeOne(observation, rows.get(observation.postId));
    } catch (error) {
      logger.warn('[OriginEngagement] could not record totals', {
        source: observation.source,
        error: error instanceof Error ? error.message : String(error),
      });
      result = 'failed';
    }
    results.push({ observation, result });
  }
  return results;
}
