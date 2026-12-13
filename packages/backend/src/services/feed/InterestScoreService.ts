/**
 * InterestScoreService — derives a per-user "activity/interest" score from
 * recent engagement on the user's posts and reports DELTAS to Oxy
 * (`POST /app-signals/ingest` → `interests`).
 *
 * Score model (per author, over a recent window):
 *   raw       = sum of (likes + boosts + comments + views + shares) across the
 *               author's published, public posts in the window.
 *   perPost   = log1p(raw) / log1p(postCount + 1)   // density, not just volume
 *   score     = clamp01(perPost * recencyDecay)     // 0..1 (Oxy contract bound)
 *
 * The Oxy contract clamps `interestScore` to [0, 1], so the score is normalized
 * here. Only users whose score moved by more than {@link SCORE_EPSILON} since the
 * last push are sent (delta-only), avoiding redundant last-write-wins writes.
 *
 * Last-pushed scores are tracked in Redis (a single hash); when Redis is
 * unavailable the service degrades to pushing every computed score (still
 * correct — Oxy is last-write-wins — just less efficient).
 */

import { and, eq, gte, isNotNull, sql } from 'drizzle-orm';
import { config } from '../../config';
import { withStatementTimeout } from '../../utils/withStatementTimeout';
import { posts } from '../../db/schema/posts';
import { getRedisClient } from '../../utils/redis';
import { createRedisLock } from '../../utils/redisLock';
import { logger } from '../../utils/logger';
import { oxySignalsClient, type OxySignalsClient, type InterestSignal } from './OxySignalsClient';
import { chunk } from '@oxy.so/utils/text';
import { typeIsNotRepost } from '../../utils/repostType';

/** Engagement window: posts created within this many days count toward the score. */
const WINDOW_DAYS = 30;
const WINDOW_MS = WINDOW_DAYS * 24 * 60 * 60 * 1000;

/** Half-life (days) of the recency decay applied to the density score. */
const RECENCY_HALF_LIFE_DAYS = 14;

/** Minimum score change required to re-push a user's interest signal. */
const SCORE_EPSILON = 0.01;

/** Push interest signals to Oxy in batches of this size. */
const PUSH_CHUNK_SIZE = 500;

/** Redis hash storing the last pushed score per user (field = oxyUserId). */
const LAST_PUSHED_HASH = 'interest:lastPushed:v1';

/**
 * Redis key that exists while the last completed run is still fresh. Its TTL is
 * the cadence less {@link LAST_RUN_SLACK_MS}, so it has always expired by the
 * next scheduled tick.
 */
export const LAST_RUN_KEY = 'interest:lastRun:v1';

// Cover the 30-day scan and delta pushes through a leadership change.
// A crashed worker must release well before the next six-hour tick.
const scoreLock = createRedisLock();
const RUN_LOCK_TTL_MS = 10 * 60 * 1000;

/** How much earlier than the cadence the freshness key expires. */
const LAST_RUN_SLACK_MS = 10 * 60 * 1000;

/** Engagement totals + post metadata for one author in the window. */
interface AuthorAggregate {
  oxyUserId: string;
  raw: number;
  postCount: number;
  /** Most recent post's createdAt (ms) — drives recency decay. */
  lastPostMs: number;
}

/** Clamp a value into [0, 1]. */
function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

type ScheduledResult = { scored: number; pushed: number } | { skipped: true };

export class InterestScoreService {
  constructor(private readonly signalsClient: OxySignalsClient = oxySignalsClient) {}

  /**
   * Aggregate engagement per author over the recent window. Sums all five
   * denormalized `stats.*` counters across each author's published, public,
   * non-boost posts and tracks the post count + latest post time.
   */
  async aggregateAuthors(now: number = Date.now()): Promise<AuthorAggregate[]> {
    const since = new Date(now - WINDOW_MS);

    /**
     * `mapWith(Number)` on every aggregate is not decoration: postgres.js hands
     * `sum()` and `count()` back as STRINGS (they are `numeric`/`int8` on the
     * wire), so an unmapped column would flow into `Math.log1p` as a string and
     * silently score every author 0 — the read-side shape of the trap
     * `db/schema/CONVENTIONS.md` describes for `db.execute`.
     *
     * The five `stats_*` columns are `NOT NULL DEFAULT 0`, so there is no
     * `coalesce` here: it would have nothing to guard.
     *
     * `lastPost` carries the SAME trap in its date-shaped form, and the fix is
     * the same one `routes/channelWriters.routes.ts` documents: a bare
     * `sql<Date>` is an ASSERTION over a raw expression, not a conversion.
     * Drizzle owns timestamp decoding per DECLARED COLUMN and a raw `sql`
     * expression has no column behind it, so `max(created_at)` came back as the
     * driver's string — measured, `'2026-08-15 17:01:48.833+00'`, with
     * `.getTime` undefined. `.mapWith(posts.createdAt)` borrows the column's own
     * decoder, so the annotation is DERIVED from what actually runs and cannot
     * drift from it.
     */
    // Every author's fortnight in one aggregate: up to 25 s when the pages are
    // cold (2026-10-19), past the serving pool's statement_timeout.
    const rows = await withStatementTimeout(config.postgres.backgroundStatementTimeoutMs, (db) =>
      db
        .select({
          oxyUserId: posts.oxyUserId,
          raw: sql`sum(
          ${posts.statsLikesCount} + ${posts.statsRepostsCount} + ${posts.statsCommentsCount}
          + ${posts.statsViewsCount}
        )`.mapWith(Number),
          postCount: sql`count(*)`.mapWith(Number),
          lastPost: sql`max(${posts.createdAt})`.mapWith(posts.createdAt),
        })
        .from(posts)
        .where(
          and(
            isNotNull(posts.oxyUserId),
            eq(posts.status, 'published'),
            eq(posts.visibility, 'public'),
            // Exclude boosts: a boost carries no original engagement of its own.
            typeIsNotRepost(posts.type),
            gte(posts.createdAt, since),
          ),
        )
        .groupBy(posts.oxyUserId),
    );

    // `flatMap` rather than `filter`+`map`: it narrows `oxy_user_id` from
    // `string | null` to `string` without a cast. The empty-string check stays —
    // the column is nullable and the WHERE only excludes NULL.
    //
    // `r.lastPost.getTime()` directly: a group exists only because it has at
    // least one row, and `created_at` is `NOT NULL`, so `max()` over it cannot
    // be NULL. The `now` fallback that stood here guarded a state the grouping
    // cannot produce, and it read as though `lastPost` might be absent when the
    // real hazard was that it was a STRING.
    return rows.flatMap((r) => {
      const oxyUserId = r.oxyUserId;
      if (typeof oxyUserId !== 'string' || oxyUserId.length === 0) return [];
      return [
        {
          oxyUserId,
          raw: r.raw,
          postCount: r.postCount,
          lastPostMs: r.lastPost.getTime(),
        },
      ];
    });
  }

  /** Compute the normalized [0,1] interest score for one author aggregate. */
  computeScore(agg: AuthorAggregate, now: number = Date.now()): number {
    if (agg.postCount <= 0) return 0;
    const density = Math.log1p(Math.max(0, agg.raw)) / Math.log1p(agg.postCount + 1);
    const ageDays = Math.max(0, (now - agg.lastPostMs) / (24 * 60 * 60 * 1000));
    const recencyDecay = 0.5 ** (ageDays / RECENCY_HALF_LIFE_DAYS);
    return clamp01(density * recencyDecay);
  }

  /** Read the last-pushed score map from Redis. Empty map on miss/error. */
  private async readLastPushed(): Promise<Map<string, number>> {
    try {
      const client = getRedisClient();
      if (!client?.isReady) return new Map();
      const hash = await client.hGetAll(LAST_PUSHED_HASH);
      const map = new Map<string, number>();
      for (const [userId, value] of Object.entries(hash)) {
        const parsed = Number.parseFloat(value);
        if (Number.isFinite(parsed)) map.set(userId, parsed);
      }
      return map;
    } catch (error) {
      logger.debug('[InterestScore] last-pushed read failed:', error);
      return new Map();
    }
  }

  /** Persist the pushed scores back to Redis. Best-effort; never throws. */
  private async writeLastPushed(signals: InterestSignal[]): Promise<void> {
    if (signals.length === 0) return;
    try {
      const client = getRedisClient();
      if (!client?.isReady) return;
      const entries: Record<string, string> = {};
      for (const s of signals) {
        entries[s.userId] = String(s.interestScore);
      }
      await client.hSet(LAST_PUSHED_HASH, entries);
    } catch (error) {
      logger.debug('[InterestScore] last-pushed write failed:', error);
    }
  }

  /**
   * {@link run}, unless a run completed less than `intervalMs` ago. What the
   * scheduler calls.
   *
   * ## Why (#1166)
   *
   * The recompute is scheduled per LEADER: `upsertJobScheduler` on every
   * leadership acquisition, which enqueues a run straight away. Leadership moves
   * on every deploy and every lost lease renewal, so the "every six hours"
   * aggregation ran ~25 times in six hours on a busy deploy day (2026-09-25,
   * counted from `[InterestScore] scored` lines) — each a scan of every post in
   * thirty days, 5–9 s and ~120k blocks read. Freshness is kept in Redis, where
   * every leader can see it.
   *
   * With Redis unavailable the run goes ahead: that is the behaviour before this
   * gate, and a leader cannot have been elected without Redis anyway. The key is
   * written only after a run SUCCEEDS, so a failed run is retried at the next
   * tick rather than suppressed for six hours.
   */
  async runIfDue(intervalMs: number, now: number = Date.now()): Promise<ScheduledResult> {
    // Take the lease before checking freshness. An outgoing leader can still
    // be pushing deltas when its successor starts the next scheduled run.
    const lock = await scoreLock.tryAcquire('interest:running:v1', RUN_LOCK_TTL_MS);
    if (lock.status === 'held') return { skipped: true };
    try {
      return await this.runUnlessFresh(intervalMs, now);
    } finally {
      if (lock.status === 'acquired') await lock.release();
    }
  }

  private async runUnlessFresh(intervalMs: number, now: number): Promise<ScheduledResult> {
    const client = getRedisClient();
    const redisReady = Boolean(client?.isReady);
    if (client && redisReady) {
      try {
        if ((await client.exists(LAST_RUN_KEY)) > 0) {
          logger.debug('[InterestScore] last run is recent; not due');
          return { skipped: true };
        }
      } catch (error) {
        logger.debug('[InterestScore] freshness read failed; running anyway:', error);
      }
    }

    const result = await this.run(now);

    if (client && redisReady) {
      try {
        await client.set(LAST_RUN_KEY, new Date(now).toISOString(), {
          PX: Math.max(intervalMs - LAST_RUN_SLACK_MS, 1),
        });
      } catch (error) {
        logger.debug('[InterestScore] freshness write failed:', error);
      }
    }
    return result;
  }

  /**
   * Full run: aggregate → score → diff against last-pushed → push deltas.
   * Returns counts for observability. Idempotent: a re-run with unchanged
   * engagement pushes nothing (all deltas below epsilon).
   */
  async run(now: number = Date.now()): Promise<{ scored: number; pushed: number }> {
    const aggregates = await this.aggregateAuthors(now);
    if (aggregates.length === 0) {
      return { scored: 0, pushed: 0 };
    }

    const lastPushed = await this.readLastPushed();
    const deltas: InterestSignal[] = [];
    for (const agg of aggregates) {
      const score = this.computeScore(agg, now);
      const previous = lastPushed.get(agg.oxyUserId);
      if (previous === undefined || Math.abs(score - previous) > SCORE_EPSILON) {
        deltas.push({ userId: agg.oxyUserId, interestScore: score });
      }
    }

    if (deltas.length === 0) {
      logger.debug(`[InterestScore] no deltas to push (${aggregates.length} authors scored)`);
      return { scored: aggregates.length, pushed: 0 };
    }

    let pushed = 0;
    for (const batch of chunk(deltas, PUSH_CHUNK_SIZE)) {
      await this.signalsClient.pushInterests(batch);
      await this.writeLastPushed(batch);
      pushed += batch.length;
    }

    logger.info(`[InterestScore] scored ${aggregates.length} authors, pushed ${pushed} deltas`);
    return { scored: aggregates.length, pushed };
  }
}

export const interestScoreService = new InterestScoreService();
export default interestScoreService;
