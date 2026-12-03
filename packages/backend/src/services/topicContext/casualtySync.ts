/**
 * Stores the public API's casualty figures as snapshots (`casualty_snapshots`).
 *
 * ## When it asks
 *
 * Only while the feature is on and a published, enabled topic states figures of
 * the series: with `TOPIC_CONTEXT_ENABLED` off nothing leaves this process. It
 * asks at most once every {@link CASUALTY_SYNC_INTERVAL_MS}, judged by the newest
 * stored API snapshot and by this process's own last attempt (so a failing API is
 * not asked again before then either). It asks at once when the job starts and
 * no API snapshot is stored yet, which is what makes enabling the flag show the
 * API's figures rather than the seed's for half an hour.
 *
 * ## What it stores
 *
 * A snapshot only when the answer has exactly the fields the notice states, each
 * a non-negative whole number, and a calendar date. Anything else, and any
 * failure, stores nothing: the previous snapshot keeps being served with its own
 * source and date.
 *
 * ## Operational invariants (as `followerSnapshotJob`)
 *
 *  - Started ONLY by `startSchedulers()` on the elected leader.
 *  - Timers are `unref`'d; ticks never overlap; nothing throws into a timer.
 */

import { createHash } from 'node:crypto';
import { config } from '../../config';
import {
  insertCasualtySnapshot,
  lastFetchedAt,
} from '../../db/topicContext/casualtySnapshotRepository';
import { logger } from '../../utils/logger';
import {
  GAZA_SERIES,
  parseTechForPalestineSummary,
  TECH_FOR_PALESTINE_SOURCE,
  TECH_FOR_PALESTINE_URL,
} from './casualtyFigures';
import { publishedTopics } from './topics';

/** No more often than this, however often the job looks. */
export const CASUALTY_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** How often the leader asks whether a sync is due. */
const CASUALTY_SYNC_CHECK_INTERVAL_MS = 30 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_ANSWER_BYTES = 2 * 1024 * 1024;

export type CasualtySyncResult = 'skipped' | 'stored' | 'failed';

export interface CasualtySyncDeps {
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** Whether anything states these figures right now. */
  wanted?: () => boolean;
  lastFetchedAt?: typeof lastFetchedAt;
  insert?: typeof insertCasualtySnapshot;
}

const statesGazaFigures = () =>
  config.topicContext.enabled &&
  publishedTopics.some((topic) => topic.enabled && topic.figures?.series === GAZA_SERIES);

export function createCasualtySync({
  fetchImpl = fetch,
  now = Date.now,
  wanted = statesGazaFigures,
  lastFetchedAt: readLastFetchedAt = lastFetchedAt,
  insert = insertCasualtySnapshot,
}: CasualtySyncDeps = {}) {
  let lastAttemptAt = Number.NEGATIVE_INFINITY;
  let running = false;

  async function isDue(): Promise<boolean> {
    if (now() - lastAttemptAt < CASUALTY_SYNC_INTERVAL_MS) return false;
    const fetchedAt = await readLastFetchedAt(GAZA_SERIES, TECH_FOR_PALESTINE_SOURCE);
    return fetchedAt === null || now() - fetchedAt.getTime() >= CASUALTY_SYNC_INTERVAL_MS;
  }

  async function fetchAnswer(): Promise<{
    text: string;
    counts: NonNullable<ReturnType<typeof parseTechForPalestineSummary>>;
  }> {
    const response = await fetchImpl(TECH_FOR_PALESTINE_URL, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      redirect: 'error',
    });
    if (!response.ok) throw new Error(`Casualty API answered ${response.status}`);
    const declared = Number(response.headers.get('content-length') ?? 0);
    if (declared > MAX_ANSWER_BYTES) throw new Error('Casualty API answer is too large');
    const text = await response.text();
    if (text.length > MAX_ANSWER_BYTES) throw new Error('Casualty API answer is too large');
    const counts = parseTechForPalestineSummary(JSON.parse(text));
    if (!counts) throw new Error('Casualty API answer is not what the notice states');
    return { text, counts };
  }

  return {
    /** Stores a snapshot when one is due and wanted. Never throws. */
    async syncIfDue(): Promise<CasualtySyncResult> {
      if (running || !wanted()) return 'skipped';
      running = true;
      try {
        if (!(await isDue())) return 'skipped';
        lastAttemptAt = now();
        const { text, counts } = await fetchAnswer();
        await insert({
          series: GAZA_SERIES,
          source: TECH_FOR_PALESTINE_SOURCE,
          ...counts,
          payloadHash: createHash('sha256').update(text).digest('hex'),
        });
        return 'stored';
      } catch (error) {
        logger.warn('[CasualtySync] Could not store a snapshot; the last one keeps being served', {
          error,
        });
        return 'failed';
      } finally {
        running = false;
      }
    },
  };
}

/** The leader-gated job that runs {@link createCasualtySync} now and every half hour. */
export function createCasualtySyncJob(sync = createCasualtySync()) {
  let interval: ReturnType<typeof setInterval> | null = null;

  return {
    start(): void {
      if (interval) return;
      void sync.syncIfDue();
      interval = setInterval(() => void sync.syncIfDue(), CASUALTY_SYNC_CHECK_INTERVAL_MS);
      interval.unref?.();
      logger.info('[CasualtySyncJob] started (leader-gated casualty snapshots)');
    },
    stop(): void {
      if (interval) clearInterval(interval);
      interval = null;
    },
  };
}

export const casualtySyncJob = createCasualtySyncJob();
