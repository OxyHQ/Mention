/**
 * The trending JOB and the public trend READS.
 *
 * What is left here is the orchestration and the two things that are genuinely
 * about the service as a whole: the leader-gated schedule, and the cached
 * read path with its staleness observation. Every step the job runs lives in
 * `services/trending/` and is imported from its owner —
 * {@link aggregateTermCandidates} measures, `trendScoring` ranks,
 * {@link buildTrendItems} names and files, {@link saveTrendingBatch} stores.
 */

import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { getDb } from '../../db/postgres';
import { trendBatches, trending, type TrendingType } from '../../db/schema/discovery';
import { config } from '../../config';
import { logger } from '../../utils/logger';
import { getServiceOxyClient } from '../../utils/oxyHelpers';
import { getRedisClient } from '../../utils/redis';
import { createRedisLock, type DistributedLock } from '../../utils/redisLock';
import { withRedisFallback } from '../../utils/redisHelpers';
import { emitTrendsUpdated } from '../../utils/socket';
import { metrics } from '../../utils/metrics';
import { topicService } from '../topics/TopicService';
import { saveTrendGraph } from './trendGraph';
import { mintTrendRecId } from './trendTelemetry';
import { rankTrendCandidates, topUpWithPopular } from './trendScoring';
import { aggregateTermCandidates, type TrendWindow } from './trendDetection';
import {
  aggregatePeople,
  buildPeopleTrends,
  PERSON_RESPONSE_TTL_SECONDS,
  PeopleServingGate,
} from './trendPeople';
import { buildTrendItems, loadTrendAppearances, type TrendItem } from './trendItems';
import { cleanupOldTrends, saveTrendingBatch } from './trendBatchStore';
import { getOrLoadTrendSummary } from './trendSummaryCache';
import { loadTrendActors, loadVolumeSeries } from './trendDecoration';
import {
  LANGUAGE_OVERFETCH,
  diverseTrends,
  selectForAudience,
  serializeTrend,
  type TrendWithSeries,
} from './trendRow';
import { MtnConfig, type PostUser, type TrendCategory } from '@mention/shared-types';

/**
 * How long the current batch's `recId` is memoized in process. Far shorter than
 * the 30-minute batch interval so a rotation is picked up almost immediately,
 * long enough that a burst of reported presses costs at most one database read.
 */
const CURRENT_REC_ID_TTL_MS = 30_000;

/** The cluster-wide mutex of the scheduled recalculation (see {@link TrendingService.runScheduledCalculation}). */
const CALCULATION_LOCK_KEY = 'trending:calculation';

/**
 * Longer than a calculation takes (a handful of window scans, each capped at the
 * background statement timeout) and shorter than the interval, so a task that
 * dies holding it delays the next run by less than one cadence.
 */
const CALCULATION_LOCK_TTL_MS = 20 * 60 * 1000;

/**
 * What `GET /trending/summary` answers: how to PRESENT one trend.
 *
 * Named for what it is rather than for the summary alone, because the summary
 * is the optional part — a trend has a name and a category from the moment it
 * is detected, and only earns prose once enough readers open it.
 */
export type TrendDetail = {
  /** Historical deterministic description, when the stored row carries one. */
  description?: string;
  /** The trend's label, as the batch derived it. Absent when not currently trending. */
  displayName?: string;
  category?: TrendCategory;
};

/** What the trending list answers: the ranked terms, the batch summary and its attribution token. */
export type TrendingAnswer = { trending: TrendWithSeries[]; summary: string; recId?: string };

export class TrendingService {
  private calculationInterval: NodeJS.Timeout | null = null;
  /** Memoized current-batch token; see {@link getCurrentRecId}. */
  private currentRecIdCache: { value: string | null; expiresAt: number } | null = null;
  private readonly REDIS_CACHE_TTL = 1800; // 30 minutes in seconds
  private readonly CALCULATION_INTERVAL = 1800000; // 30 minutes in milliseconds
  // Default `limit` for the public trending list (mirrors the GET /trending
  // route default). Warmed into Redis after each recalculation so the most
  // common request is a cache hit, never a cold aggregate.
  private readonly DEFAULT_TRENDING_LIMIT = 20;
  // How old the served batch may get before it is reported as stale. Derived from
  // the calculation cadence rather than fixed, so the two can never drift apart.
  // Three cadences: one missed run is a blip (a leader handover, a slow write),
  // three in a row is the job not landing, which is what went unnoticed for a day.
  private readonly STALE_BATCH_AFTER_MS = this.CALCULATION_INTERVAL * 3;

  /** The recalculation in flight on this task, so a second trigger joins it instead of scanning again. */
  private scheduledCalculation: Promise<void> | null = null;

  constructor(private readonly lock: DistributedLock = createRedisLock()) {}

  /**
   * Initialize the service and start periodic calculations.
   *
   * Leader-gated by design: this is invoked ONLY from `startSchedulers()` in
   * `server.ts`, which `LeaderElection` runs on exactly one backend task. Non-
   * leader tasks never compute trends — they serve reads from the shared
   * `trending` table / Redis cache. Same pattern as every other periodic
   * job (FeedJobScheduler, FollowerSnapshotJob, etc.).
   */
  public initialize(): void {
    this.calculateUnlessFresh().catch((error) => {
      logger.error('[Trending] Initial calculation failed:', error);
    });

    this.calculationInterval = setInterval(() => {
      this.runScheduledCalculation().catch((error) => {
        logger.error('[Trending] Periodic calculation failed:', error);
      });
    }, this.CALCULATION_INTERVAL);
    // Never keep the event loop (or the jest run) alive solely for this timer.
    this.calculationInterval.unref?.();

    logger.info('[Trending] Service initialized with 30-minute calculation interval');
  }

  /**
   * The first run after a start, skipped when the served batch is younger than one
   * cadence. A task that becomes leader (every deploy, every leadership handover)
   * would otherwise rescan the whole 48-hour window for a batch that is already
   * fresh, and a rolling deploy does that several times in a row.
   */
  private async calculateUnlessFresh(): Promise<void> {
    const [latest] = await getDb()
      .select({ calculatedAt: trendBatches.calculatedAt })
      .from(trendBatches)
      .orderBy(desc(trendBatches.calculatedAt))
      .limit(1);
    if (latest && Date.now() - latest.calculatedAt.getTime() < this.CALCULATION_INTERVAL) {
      logger.info('[Trending] Initial calculation skipped: the served batch is still fresh');
      return;
    }
    await this.runScheduledCalculation();
  }

  /**
   * One recalculation at a time, across the whole service.
   *
   * Each calculation reads the 48-hour window of `posts` several times (the
   * corpus count alone ran 60 to 70 seconds and is disk-bound), so two at once do
   * not merely duplicate work: they slow every other reader of the shared database.
   * On 2026-11-24 three identical corpus counts were running together, and the
   * explore feed answered 503 at its 15-second statement timeout.
   *
   * Within this task a second trigger joins the run in flight; across tasks the
   * Redis lock decides, and the loser skips (the winner's batch serves everyone).
   * The lock fails open: with Redis down the calculation runs unguarded, as before.
   * Explicit callers (`calculateTrending`) are not guarded; this is the scheduled path.
   */
  public runScheduledCalculation(): Promise<void> {
    this.scheduledCalculation ??= this.calculateOnceAcrossTasks().finally(() => {
      this.scheduledCalculation = null;
    });
    return this.scheduledCalculation;
  }

  private async calculateOnceAcrossTasks(): Promise<void> {
    const attempt = await this.lock.tryAcquire(CALCULATION_LOCK_KEY, CALCULATION_LOCK_TTL_MS);
    if (attempt.status === 'held') {
      metrics.incrementCounter('trending_calculation_total', 1, { result: 'skipped' });
      logger.info('[Trending] Calculation skipped: another task is already running one');
      return;
    }
    try {
      await this.calculateTrending();
    } finally {
      if (attempt.status === 'acquired') await attempt.release();
    }
  }

  /**
   * Clean up resources.
   */
  public cleanup(): void {
    if (this.calculationInterval) {
      clearInterval(this.calculationInterval);
      this.calculationInterval = null;
    }
  }

  /**
   * Main calculation: aggregate hashtags + topics from classified post data, then save as a batch.
   *
   * `TrendBatch` is what `getTrending` reads the current timestamp from, so it is
   * created only once the rows it points at exist. The failure this ordering
   * guards against is not hypothetical: a batch write that died partway left the
   * `TrendBatch` uncreated, and the endpoint then served its last complete batch
   * for over a day — HTTP 200, full payload, no external sign anything was wrong.
   * Hence the outcome counter here, and the age gauge in {@link getTrending}: the
   * job failing and the job never running must both be visible from outside.
   */
  public async calculateTrending(): Promise<void> {
    try {
      logger.info('[Trending] Starting trending calculation');

      const calculatedAt = new Date();

      // ONE term space. Hashtags, extracted words and classified topic slugs are
      // all just terms, counted the same way, competing in the same list — see
      // `aggregateTermCandidates`.
      const { candidates, graph, window } = await aggregateTermCandidates(calculatedAt);
      const measurements = candidates.map((candidate) => candidate.measurement);
      // Bursts first; then, only if too few things are genuinely spiking, fill
      // out the list by volume. The top-up relaxes the burst bar and nothing
      // else — every floor still applies — so a quiet network gets a list that
      // says "people are posting about this" instead of an empty widget that
      // reads as broken.
      const ranked = topUpWithPopular(
        measurements,
        rankTrendCandidates(measurements),
        new Map(candidates.map((candidate) => [candidate.measurement.term, candidate.languages])),
      );

      const termTrends: TrendItem[] = await buildTrendItems(
        ranked,
        candidates,
        calculatedAt,
        window,
      );
      // People are their own lane (see `trendPeople`): never part of the term space,
      // and never allowed to fail the batch that carries the terms.
      const people = await this.calculatePeople(calculatedAt, window);
      const allTrends = [...termTrends, ...people];

      const popularityUpdates = allTrends
        .filter((trend) => trend.topicId)
        .map((trend) => ({ topicId: trend.topicId as string, trendingScore: trend.score }));

      // Persist the list, its explanation graph and topic popularity in parallel.
      const [write] = await Promise.all([
        saveTrendingBatch(allTrends, calculatedAt),
        saveTrendGraph(graph),
        topicService.updatePopularityFromTrending(popularityUpdates),
      ]);

      // Nothing accepted out of a non-empty batch: publishing the `TrendBatch`
      // would point readers at rows that do not exist and blank the widget, which
      // is strictly worse than continuing to serve the previous batch. An empty
      // INSTANCE (no trends measured at all) is a different thing and still
      // publishes — that is a fact about the data, not a failed write.
      if (allTrends.length > 0 && write.insertedCount === 0) {
        throw new Error(
          `Trending batch ${calculatedAt.toISOString()} inserted 0 of ${allTrends.length} rows`,
        );
      }

      if (write.rejected.length > 0) {
        // Loud on purpose. Every rejected row is a trend the batch measured and
        // failed to store, and the only place that is visible is right here.
        logger.error('[Trending] Batch stored with rejected rows', {
          calculatedAt: calculatedAt.toISOString(),
          inserted: write.insertedCount,
          expected: allTrends.length,
          rejected: write.rejected,
        });
      }
      metrics.incrementCounter('trending_calculation_total', 1, {
        result: write.rejected.length > 0 ? 'partial' : 'success',
      });

      await getDb().insert(trendBatches).values({ calculatedAt, summary: '' });

      logger.info(
        `[Trending] Saved batch: ${allTrends.length} trends from ${candidates.length} candidate terms ` +
          `(${popularityUpdates.length} topic popularities updated)`,
      );

      await this.invalidateCache();

      // Warm the default trending cache immediately after invalidation so the
      // first reader after each recalculation gets a cache hit instead of
      // paying the full aggregate cost (see getTrending). Fail-soft.
      await this.warmDefaultCache();

      // Broadcast a lightweight signal so connected clients refetch trends.
      emitTrendsUpdated(calculatedAt.toISOString());

      await cleanupOldTrends();
    } catch (error) {
      metrics.incrementCounter('trending_calculation_total', 1, { result: 'failure' });
      logger.error('[Trending] Error calculating trending:', error);
      throw error;
    }
  }

  /** The second look, at serving time, at who may be shown (see `PeopleServingGate`). */
  private readonly peopleGate = new PeopleServingGate({
    accountsEligibleForTrends: (ids) => getServiceOxyClient().accountsEligibleForTrends(ids),
  });

  /**
   * The people this batch shows, or none.
   *
   * A failure here costs the people, never the batch that carries the terms: the
   * aggregation, Oxy and the settings are all read on the way, and any of them
   * failing leaves the list exactly as it was before people existed.
   */
  private async calculatePeople(calculatedAt: Date, window: TrendWindow): Promise<TrendItem[]> {
    if (!config.trendPeople.enabled) return [];
    try {
      const candidates = await aggregatePeople(window.windowMatch, window.recentStart);
      return await buildPeopleTrends(
        candidates,
        calculatedAt,
        {
          accountsEligibleForTrends: (ids) => getServiceOxyClient().accountsEligibleForTrends(ids),
        },
        (ids) => loadTrendAppearances(ids, calculatedAt),
      );
    } catch (error) {
      logger.warn('[Trending] People could not be calculated; the batch goes ahead without them', {
        error,
      });
      return [];
    }
  }

  /**
   * Get the latest batch of trends with its summary and its `recId`.
   *
   * The `recId` identifies the BATCH (see {@link mintTrendRecId}) and is what a
   * later `POST /trending/events` submits back, so the server can tell a press
   * on the current batch from one on a page a CDN served after the batch rotated.
   * It is derived from `calculatedAt` — already loaded here — rather than minted
   * per request, precisely because this result is cached and shared.
   *
   * This is also where batch staleness is observed, via {@link observeBatchAge}.
   * The read path is the honest place for it: the age is derived from persisted
   * state, so it survives a task restart and does not care which task holds
   * leadership — a job that dies, a job that never starts, and a leader that never
   * gets elected all show up identically here, which is exactly the property the
   * calculation-side counter lacks.
   */
  public async getTrending(
    limit: number = 20,
    type?: TrendingType,
    languages: readonly string[] = [],
    region?: string,
  ): Promise<TrendingAnswer> {
    // The reader's languages are part of the cache IDENTITY, not of a per-user
    // personalization: the route takes them as a query parameter precisely so
    // this stays a public, shared, CDN-cacheable read. The set is normalized and
    // sorted by the caller, so `es,en` and `en,es` are one entry rather than two.
    const languageKey = languages.length > 0 ? languages.join(',') : 'any';
    const cacheKey = `trending:latest:${limit}:${type || 'all'}:${languageKey}:${region ?? 'any'}`;
    const redis = getRedisClient();

    // Both Redis calls go through the shared deadline: a hung socket costs this
    // read one second, never the request, and an unready client is a plain miss.
    const cached = await withRedisFallback<string | null>(
      redis,
      (_signal) => redis.get(cacheKey),
      null,
      'readTrending',
    ).catch((cacheError): null => {
      logger.warn('[Trending] Redis cache read failed:', cacheError);
      return null;
    });
    if (cached) {
      try {
        logger.debug('[Trending] Cache hit for latest trends');
        return JSON.parse(cached);
      } catch (parseError) {
        logger.warn('[Trending] Redis cache entry unreadable:', parseError);
      }
    }

    // One build per key per process. The 30-minute entry expires for every shape
    // at once, and each reader that misses before the first rebuild lands would
    // otherwise repeat the batch read, the volume series and the actor lookups.
    const building = this.builds.get(cacheKey);
    if (building) return building;
    const build = this.buildLatest(cacheKey, limit, type, languages, region).finally(() => {
      this.builds.delete(cacheKey);
    });
    this.builds.set(cacheKey, build);
    return build;
  }

  /** Trending builds in progress in THIS process, by cache key. */
  private readonly builds = new Map<string, Promise<TrendingAnswer>>();

  private async buildLatest(
    cacheKey: string,
    limit: number,
    type: TrendingType | undefined,
    languages: readonly string[],
    region: string | undefined,
  ): Promise<TrendingAnswer> {
    const redis = getRedisClient();
    const db = getDb();
    const latestBatch = db
      .select({ calculatedAt: trendBatches.calculatedAt, summary: trendBatches.summary })
      .from(trendBatches)
      .orderBy(desc(trendBatches.calculatedAt))
      .limit(1)
      .as('batch');

    /**
     * `(score desc, rank asc)` is already a strict total order HERE and needs no
     * tiebreak: the query is pinned to ONE batch, and `rank` is assigned `1..n`
     * over that batch's rows in `saveTrendingBatch`, so no two rows in scope can
     * share it. The `limit` therefore cuts a deterministic prefix.
     *
     * `type` is compared through `sql` rather than `eq()` because `TrendingType`
     * is a string ENUM and the column is typed as the literal union — the same
     * three strings, but TypeScript treats enums nominally and would reject the
     * assignment. The bound value is the enum's own string at runtime.
     *
     * Overfetch before applying the audience membership below, so foreign terms
     * near the top of the global batch do not crowd out lower-ranked matches.
     */
    const topTrends = db
      .select()
      .from(trending)
      .where(
        and(
          eq(trending.calculatedAt, latestBatch.calculatedAt),
          type ? sql`${trending.type} = ${type}` : undefined,
        ),
      )
      .orderBy(desc(trending.score), asc(trending.rank))
      .limit(Math.max(limit * LANGUAGE_OVERFETCH, MtnConfig.trending.detection.maxTrends))
      .as('trend');

    // Keep an empty published batch and its attribution token, including when
    // the requested type has no rows. Both reads see the same published snapshot.
    const rows = await db
      .select()
      .from(latestBatch)
      .leftJoinLateral(topTrends, sql`true`)
      .orderBy(desc(topTrends.score), asc(topTrends.rank));

    const batch = rows[0]?.batch;
    if (!batch) return { trending: [], summary: '' };

    this.observeBatchAge(batch.calculatedAt);
    const candidates = rows.flatMap(({ trend }) => (trend ? [serializeTrend(trend)] : []));
    const selected = selectForAudience(candidates, languages, region).map((trend) => {
      const localized = languages
        .map((language) => trend.localizedLabels?.[language])
        .find((label): label is string => Boolean(label));
      return localized ? { ...trend, displayName: localized } : trend;
    });

    // A person is shown only if they may be and want to be RIGHT NOW: the batch
    // decided half an hour ago, and an account can turn private since.
    const peopleNames = selected.filter((trend) => trend.type === 'person').map((t) => t.name);
    const admitted = peopleNames.length > 0 ? await this.peopleGate.admit(peopleNames) : new Set();
    const trends = diverseTrends(
      selected.filter((trend) => trend.type !== 'person' || admitted.has(trend.name)),
      limit,
    );

    // Only reached on a cache MISS. The entry below is warmed right after each
    // recalculation (see warmDefaultCache), so these run on the order of once per
    // 30-minute batch per requested shape — not once per reader.
    const [series, actors] = await Promise.all([loadVolumeSeries(trends), loadTrendActors(trends)]);

    // A person's name and face are read from Oxy here and never stored; one Oxy
    // cannot resolve is not shown, because a tile with no one behind it is noise.
    const shown = trends.flatMap((trend): TrendWithSeries[] => {
      const points = series.get(trend.name);
      const faces = trend.actorIds
        ?.map((actorId) => actors.get(actorId))
        .filter((user): user is PostUser => Boolean(user));
      if (trend.type === 'person') {
        const person = actors.get(trend.name);
        const displayName = person?.name?.displayName || person?.username;
        if (!person || !displayName) return [];
        return [{ ...trend, displayName, ...(points ? { series: points } : {}), actors: [person] }];
      }
      return [
        {
          ...trend,
          ...(points ? { series: points } : {}),
          ...(faces && faces.length > 0 ? { actors: faces } : {}),
        },
      ];
    });
    const showsPeople = shown.some((trend) => trend.type === 'person');

    const result = {
      trending: shown,
      summary: batch.summary,
      recId: mintTrendRecId(batch.calculatedAt),
    };

    if (shown.length > 0) {
      await withRedisFallback(
        redis,
        (_signal) =>
          redis.setEx(
            cacheKey,
            // A response that names a person is kept for minutes, not half an hour.
            showsPeople
              ? Math.min(this.REDIS_CACHE_TTL, PERSON_RESPONSE_TTL_SECONDS)
              : this.REDIS_CACHE_TTL,
            JSON.stringify(result),
          ),
        undefined,
        'writeTrending',
      ).catch((cacheError) => {
        logger.warn('[Trending] Redis cache write failed:', cacheError);
      });
    }

    return result;
  }

  /**
   * Everything the trend screen needs to present a term: what it is called, how
   * it is filed, and its summary if it has earned one.
   *
   * The presentation travels in the RESPONSE rather than in the URL. A label
   * passed as a query parameter would make `/t/politics` and
   * `/t/politics?label=Politics` two addresses for one resource, freeze a
   * shared link's title at the moment it was copied — so it lies the next time
   * the term is relabelled — and let anyone hand a reader a fabricated name.
   * The row this reads is the same one the `startedAt` lookup already fetches,
   * so carrying the label costs nothing.
   *
   * No inference runs here. Existing stored descriptions remain readable, while
   * new rows rely on their deterministic name, category and localized labels.
   */
  public async getTrendSummary(term: string): Promise<TrendDetail> {
    const normalized = term.trim().toLowerCase();
    if (!normalized) return {};

    // Cached 30s (`trendSummaryCache.ts`) — the frontend's own `staleTime: 0`
    // re-fetch policy is a VIEWER freshness choice, not a reason every one of
    // a popular trend's concurrent viewers should re-run both reads below.
    return getOrLoadTrendSummary(normalized, async () => {
      const db = getDb();
      const [latestBatch] = await db
        .select({ calculatedAt: trendBatches.calculatedAt })
        .from(trendBatches)
        .orderBy(desc(trendBatches.calculatedAt))
        .limit(1);
      if (!latestBatch) return {};

      const [row] = await db
        .select({
          startedAt: trending.startedAt,
          displayName: trending.displayName,
          category: trending.category,
          description: trending.description,
        })
        .from(trending)
        .where(
          and(eq(trending.name, normalized), eq(trending.calculatedAt, latestBatch.calculatedAt)),
        )
        .limit(1);
      // Not in the current batch, or written before onset tracking: either way
      // there is no run to attribute a summary to, so there is nothing to do.
      if (!row?.startedAt) return {};

      return {
        ...(row.description ? { description: row.description } : {}),
        ...(row.displayName ? { displayName: row.displayName } : {}),
        ...(row.category ? { category: row.category } : {}),
      };
    });
  }

  /**
   * Publish how old the batch being served actually is.
   *
   * The defect this exists for is not that the job can fail — it always could —
   * but that a frozen batch is indistinguishable from a fresh one from outside:
   * `GET /trending` answered 200 with a full, plausible payload for over a day
   * while every recalculation behind it was dying. The gauge makes the age
   * alertable, and the log gives a human reading the logs the same fact.
   *
   * Only reached on a cache miss, which is roughly once per batch per requested
   * shape — the right frequency for a health observation and nowhere near a hot
   * path. Never throws: an observation must not be able to fail a read.
   */
  private observeBatchAge(calculatedAt: Date): void {
    const ageMs = Date.now() - calculatedAt.getTime();
    metrics.setGauge('trending_batch_age_seconds', Math.max(0, Math.round(ageMs / 1000)));

    if (ageMs > this.STALE_BATCH_AFTER_MS) {
      logger.error('[Trending] Serving a stale batch — recalculation is not landing', {
        calculatedAt: calculatedAt.toISOString(),
        ageSeconds: Math.round(ageMs / 1000),
        staleAfterSeconds: Math.round(this.STALE_BATCH_AFTER_MS / 1000),
      });
    }
  }

  /**
   * The `recId` of the batch that is current RIGHT NOW — what a submitted token
   * is compared against to derive the bounded `freshness` label.
   *
   * Memoized in process for {@link CURRENT_REC_ID_TTL_MS} because this is read on
   * the telemetry hot path, where a database round trip per reported press would
   * cost far more than the measurement is worth. The memo is deliberately much
   * shorter than the 30-minute batch interval, so a rotation shows up almost
   * immediately; a stale-by-seconds token would only ever mislabel presses that
   * land in that window, and it never blocks the write.
   *
   * Fail-soft: `null` on any error, which the telemetry module reads as
   * `unknown` rather than declaring every press stale.
   */
  public async getCurrentRecId(): Promise<string | null> {
    const now = Date.now();
    if (this.currentRecIdCache && this.currentRecIdCache.expiresAt > now) {
      return this.currentRecIdCache.value;
    }

    try {
      const [latestBatch] = await getDb()
        .select({ calculatedAt: trendBatches.calculatedAt })
        .from(trendBatches)
        .orderBy(desc(trendBatches.calculatedAt))
        .limit(1);
      const value = latestBatch ? mintTrendRecId(latestBatch.calculatedAt) : null;
      this.currentRecIdCache = { value, expiresAt: now + CURRENT_REC_ID_TTL_MS };
      return value;
    } catch (error) {
      logger.warn('[Trending] Current recId lookup failed:', error);
      return null;
    }
  }

  /**
   * Warm the default `getTrending` cache entry so the first read after a cache
   * invalidation is a hit rather than a cold aggregate. Reuses the normal read
   * path (which populates the cache on a miss) so the warmed value has the exact
   * same shape a request would produce. Fail-soft — a warm failure never breaks
   * the calculation.
   */
  private async warmDefaultCache(): Promise<void> {
    try {
      await this.getTrending(this.DEFAULT_TRENDING_LIMIT);
    } catch (error) {
      logger.warn('[Trending] Default cache warm failed:', error);
    }
  }

  /**
   * Invalidate Redis cache.
   */
  private async invalidateCache(): Promise<void> {
    try {
      const redis = await getRedisClient();
      if (!redis) return;

      const keys = await redis.keys('trending:*');
      if (keys.length > 0) {
        await redis.del(keys);
        logger.debug(`[Trending] Invalidated ${keys.length} cache keys`);
      }
    } catch {
      // Redis unavailable — cache invalidation skipped silently
    }
  }
}

// Export singleton instance
export const trendingService = new TrendingService();
