/**
 * Per-instance Ethos: a remote instance whose posts juries keep confirming as
 * spam is weighed a little lower in ranked feeds. Soft by construction: a weight
 * only ever moves a stranger's post down, never below
 * `MtnConfig.feed.qualitySignals.instanceEthos.floorWeight`, and it blocks and
 * defederates nothing.
 *
 * The evidence is what CrowdSource verdicts already leave here: the standing
 * jury rulings in `quality_signals` (`quality/store/jurySignals`). A ruling
 * counts only while it is in force (`isRulingInForce`), so an appeal that lands
 * lifts it from the instance's tally at the next run.
 *
 * INERT while Oxy's Ethos scoring is off: `instanceWeights` answers an empty
 * map, so no post is weighed. The daily job (`./instanceEthosJob.ts`) measures
 * regardless, so the figures are ready the day scoring turns on.
 */

import { MtnConfig } from '@mention/shared-types';
import { and, count, countDistinct, eq, gte, inArray, sql } from 'drizzle-orm';
import { config } from '../../config';
import { getDb } from '../../db/postgres';
import { standingJurySignalsQuery } from '../../db/quality/qualitySignalRepository';
import { federatedActors } from '../../db/schema/federation';
import { federatedInstanceEthos } from '../../db/schema/instanceEthos';
import { posts } from '../../db/schema/posts';
import { LocalTtlCache } from '../../utils/localTtlCache';
import { logger } from '../../utils/logger';
import { withStatementTimeout } from '../../utils/withStatementTimeout';
import { isRulingInForce } from '../quality/juryRuling';
import { ethosScoringEnabled } from './standing';

const instanceConfig = MtnConfig.feed.qualitySignals.instanceEthos;

/** The newest rulings read per run, as the ranking consumer reads them. */
const MAX_RULINGS = 5_000;
const MEASURE_TIMEOUT_MS = 15_000;
/** How long a task keeps the weights it read. */
const WEIGHTS_TTL_MS = 5 * 60 * 1000;

/**
 * The rank multiplier for an instance whose jury-confirmed spam rate is `rate`
 * (confirmed posts / posts written). 1 up to `fromRate`, linearly down to
 * `floorWeight` at `atRate`, flat after. Pure.
 */
export function instanceWeightFor(rate: number): number {
  const { fromRate, atRate, floorWeight } = instanceConfig;
  if (!(rate > fromRate)) return 1;
  const depth = Math.min(1, (rate - fromRate) / (atRate - fromRate));
  return 1 - depth * (1 - floorWeight);
}

/**
 * Only a jury's `integrity.spam` finding against the author counts (a provisional one marks its
 * reason, and lapses on its own). Scams, fraud and automation weigh on a post and an account
 * elsewhere (`quality/standing`), but an instance is weighed for spam alone: the narrowest reading.
 */
const SPAM_FINDING = 'integrity.spam';
export function isSpamRuling(reason: string | null): boolean {
  return reason === SPAM_FINDING || reason === `provisional:${SPAM_FINDING}`;
}

export interface InstanceMeasure {
  domain: string;
  samplePosts: number;
  ruledPosts: number;
  weight: number;
}

/**
 * Weighs instances from their counts. An instance below either minimum, or whose
 * rate is at or under `fromRate`, is left out: it weighs 1. Pure.
 */
export function weighInstances(
  counts: ReadonlyArray<{ domain: string; samplePosts: number; ruledPosts: number }>,
): InstanceMeasure[] {
  const measures: InstanceMeasure[] = [];
  for (const { domain, samplePosts, ruledPosts } of counts) {
    if (ruledPosts < instanceConfig.minRuledPosts || samplePosts < instanceConfig.minSamplePosts) {
      continue;
    }
    const weight = instanceWeightFor(ruledPosts / samplePosts);
    if (weight < 1) measures.push({ domain, samplePosts, ruledPosts, weight });
  }
  return measures;
}

/**
 * Measures every instance with enough jury-confirmed posts and replaces the
 * stored weights. Bounded: one read of the standing rulings, one grouped read of
 * their instances, then one count per instance that crossed the ruled minimum
 * (a handful), each under a statement timeout; an instance whose count times out
 * is skipped this run and keeps no stale weight.
 */
export async function measureInstances(now: number = Date.now()): Promise<InstanceMeasure[]> {
  const { enforcementMode } = config.crowdSource;
  const rulings = await withStatementTimeout(MEASURE_TIMEOUT_MS, (tx) =>
    standingJurySignalsQuery(
      {
        since: new Date(now - MtnConfig.feed.qualitySignals.juryLapse.finalMs),
        limit: MAX_RULINGS,
      },
      tx,
    ),
  );
  const ruledPostIds = [
    ...new Set(
      rulings
        .filter(
          (ruling) =>
            ruling.postId &&
            isSpamRuling(ruling.reason) &&
            isRulingInForce(ruling, { now, enforcementMode }),
        )
        .map((ruling) => ruling.postId as string),
    ),
  ];
  if (ruledPostIds.length === 0) return [];

  const ruledByDomain = await withStatementTimeout(MEASURE_TIMEOUT_MS, (tx) =>
    tx
      .select({ domain: federatedActors.domain, ruled: countDistinct(posts.id) })
      .from(posts)
      .innerJoin(federatedActors, eq(federatedActors.oxyUserId, posts.oxyUserId))
      .where(inArray(posts.id, ruledPostIds))
      .groupBy(federatedActors.domain),
  );

  const since = new Date(now - instanceConfig.windowMs);
  const counts: Array<{ domain: string; samplePosts: number; ruledPosts: number }> = [];
  for (const { domain, ruled } of ruledByDomain) {
    if (ruled < instanceConfig.minRuledPosts) continue;
    try {
      const [row] = await withStatementTimeout(MEASURE_TIMEOUT_MS, (tx) =>
        tx
          .select({ samplePosts: count() })
          .from(posts)
          .innerJoin(federatedActors, eq(federatedActors.oxyUserId, posts.oxyUserId))
          .where(and(eq(federatedActors.domain, domain), gte(posts.createdAt, since))),
      );
      counts.push({ domain, samplePosts: Number(row?.samplePosts ?? 0), ruledPosts: ruled });
    } catch (error) {
      logger.warn('[InstanceEthos] could not count an instance; skipping it this run', {
        domain,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return weighInstances(counts);
}

/** Replaces the stored weights with `measures`, in one transaction. */
export async function storeInstanceMeasures(
  measures: readonly InstanceMeasure[],
  now: number = Date.now(),
): Promise<void> {
  await getDb().transaction(async (tx) => {
    await tx.delete(federatedInstanceEthos);
    if (measures.length === 0) return;
    await tx
      .insert(federatedInstanceEthos)
      .values(measures.map((measure) => ({ ...measure, computedAt: new Date(now) })));
  });
}

const weights = new LocalTtlCache<ReadonlyMap<string, number>>({
  ttlMs: WEIGHTS_TTL_MS,
  negativeTtlMs: WEIGHTS_TTL_MS,
  maxEntries: 1,
});

const NO_WEIGHTS: ReadonlyMap<string, number> = new Map();

/**
 * The stored weight of each flagged instance, by domain, for a ranked feed to
 * apply to the posts of authors the reader does not follow. EMPTY, which weighs
 * nothing, while Oxy's scoring is off or unreachable and when the table cannot
 * be read. Never rejects.
 */
export async function instanceWeights(): Promise<ReadonlyMap<string, number>> {
  if (!(await ethosScoringEnabled())) return NO_WEIGHTS;
  return weights.getOrLoad(
    'weights',
    async () => {
      const rows = await withStatementTimeout(500, (tx) =>
        tx
          .select({ domain: federatedInstanceEthos.domain, weight: federatedInstanceEthos.weight })
          .from(federatedInstanceEthos)
          .where(sql`${federatedInstanceEthos.weight} < 1`),
      );
      return new Map(rows.map((row) => [row.domain.toLowerCase(), row.weight]));
    },
    (error) => {
      logger.warn('[InstanceEthos] weights unreadable; weighing nothing', {
        error: error instanceof Error ? error.message : String(error),
      });
      return NO_WEIGHTS;
    },
  );
}

/** Tests only. */
export function resetInstanceWeights(): void {
  weights.delete('weights');
}

/**
 * The multiplier for one author's posts: their instance's weight, or 1. Never
 * for an author the reader follows (what a reader chose is not lowered by where
 * it is hosted), nor for a native author.
 */
export function authorInstanceWeight(
  authorId: string | null | undefined,
  instanceOf: ReadonlyMap<string, string>,
  weightOf: ReadonlyMap<string, number>,
  following: ReadonlySet<string>,
): number {
  if (!authorId || weightOf.size === 0 || following.has(authorId)) return 1;
  const instance = instanceOf.get(authorId);
  return (instance ? weightOf.get(instance) : undefined) ?? 1;
}
