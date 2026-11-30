/**
 * The retention run that happens by itself, once a night.
 *
 * `FEDERATION_RETENTION_NIGHTLY`: `off` (default) does nothing; `shadow` runs it
 * as a dry run, which writes nothing and logs what it would delete from a sample
 * of each deadline's range; `enforce` deletes, at most
 * `FEDERATION_RETENTION_NIGHTLY_MAX_DELETES` posts a night, and refuses until the
 * community-note holds are imported (`./holds.ts`).
 *
 * Leader-gated (`runtime/schedulers.ts`), inside
 * `FEDERATION_RETENTION_NIGHTLY_WINDOW_UTC` and never in the closed hour
 * (`./gate.ts`). One night's counts live in the database (`./night.ts`), so a
 * task that takes over mid-night goes on with what is left of the same caps; a
 * night the database could not carry is not tried again.
 */

import { config } from '../../../config';
import { logger } from '../../../utils/logger';
import { metrics } from '../../../utils/metrics';
import { createRetentionGate, isRetentionHour, parseRetentionWindow } from './gate';
import { haltNight, isNightHalted, nightKey, nightScanned } from './night';
import { nightlyScanLimit, RETENTION_LANES } from './policy';
import { type PostRetentionReport, type PrunePostsOptions, prunePosts } from './prunePosts';

/** How often the job asks whether it is time. */
export const RETENTION_TICK_MS = 5 * 60 * 1000;

export type NightlyOutcome =
  | 'disabled'
  | 'outside_window'
  | 'busy'
  /** Tonight's run has already ended. */
  | 'done'
  | 'halted'
  | 'ran'
  | 'failed';

export type RetentionRun = (options: PrunePostsOptions) => Promise<PostRetentionReport>;

function record(report: PostRetentionReport): void {
  for (const lane of RETENTION_LANES) {
    const { scanned, deletable, deleted, keptBy, ...rest } = report.lanes[lane];
    metrics.incrementCounter('federated_retention_posts_total', scanned, {
      lane,
      outcome: 'scanned',
    });
    metrics.incrementCounter(
      'federated_retention_posts_total',
      report.dryRun ? deletable : deleted,
      { lane, outcome: report.dryRun ? 'would_delete' : 'deleted' },
    );
    // One line per deadline, so a night reads without adding anything up.
    logger.info('[retention] deadline report', {
      dryRun: report.dryRun,
      night: report.night,
      scanned,
      deletable,
      deleted,
      ...rest,
    });
    logger.info('[retention] deadline kept posts by reason', { lane, ...keptBy });
  }
}

export class FederatedRetentionNightlyJob {
  private interval: ReturnType<typeof setInterval> | undefined;
  private running: AbortController | undefined;
  private finished: string | undefined;

  constructor(private readonly run: RetentionRun = prunePosts) {}

  start(): void {
    const { nightly, nightlyMaxDeletes, nightlyWindowUtc } = config.federation.retention;
    if (this.interval || nightly === 'off') return;
    this.interval = setInterval(() => {
      void this.tick();
    }, RETENTION_TICK_MS);
    this.interval.unref?.();
    logger.info('[FederatedRetentionNightlyJob] started', {
      mode: nightly,
      maxDeletes: nightlyMaxDeletes,
      windowUtc: nightlyWindowUtc,
    });
  }

  /** Stop ticking, and end a run in flight at its next batch. */
  stop(): void {
    if (this.interval) clearInterval(this.interval);
    this.interval = undefined;
    this.running?.abort();
  }

  /** Run tonight's retention if this is the time for it. Never rejects. */
  async tick(now: number = Date.now()): Promise<NightlyOutcome> {
    const { nightly, nightlyMaxDeletes, nightlyWindowUtc } = config.federation.retention;
    if (nightly === 'off') return 'disabled';
    const window = parseRetentionWindow(nightlyWindowUtc);
    if (!isRetentionHour(window, now)) return 'outside_window';
    if (this.running) return 'busy';
    const night = nightKey(new Date(now));
    if (this.finished === night) return 'done';

    const controller = new AbortController();
    this.running = controller;
    const dryRun = nightly !== 'enforce';
    try {
      if (!dryRun && (await isNightHalted(night))) return 'halted';
      const scanLimit =
        nightlyScanLimit(nightlyMaxDeletes) - (dryRun ? 0 : await nightScanned(night));
      if (scanLimit <= 0) {
        this.finished = night;
        return 'done';
      }
      // The gate's clock starts at the tick's time, so the run and the tick agree
      // on the hour.
      const began = Date.now();
      const report = await this.run({
        dryRun,
        now: new Date(now),
        maxDeletes: nightlyMaxDeletes,
        scanLimit,
        gate: createRetentionGate({
          window,
          signal: controller.signal,
          now: () => now + (Date.now() - began),
        }),
      });
      record(report);
      const outcome = report.stopped ?? 'completed';
      if (report.stopped === 'backfill-required') {
        logger.error(
          '[FederatedRetentionNightlyJob] deleting nothing: import the community-note holds first',
          { night },
        );
      }
      metrics.incrementCounter('federated_retention_runs_total', 1, { mode: nightly, outcome });
      logger.info('[FederatedRetentionNightlyJob] run ended', {
        mode: nightly,
        night,
        outcome,
        scanned: report.scanned,
        deletable: report.deletable,
        deleted: report.deleted,
      });
      // A run this task was told to end is finished by whoever leads next, and one
      // the closed hour interrupted goes on when its window opens again.
      if (report.stopped === 'aborted' || report.stopped === 'window-closed') return 'ran';
      this.finished = night;
      if (report.stopped === 'database-slow' && !dryRun) await haltNight(night);
      return 'ran';
    } catch (error) {
      // Something no retry of the batch would fix: no more runs tonight.
      this.finished = night;
      metrics.incrementCounter('federated_retention_runs_total', 1, {
        mode: nightly,
        outcome: 'failed',
      });
      logger.error('[FederatedRetentionNightlyJob] run failed', {
        night,
        error: error instanceof Error ? error.name : 'unknown',
      });
      if (!dryRun) await haltNight(night).catch(() => undefined);
      return 'failed';
    } finally {
      this.running = undefined;
    }
  }
}

export const federatedRetentionNightlyJob = new FederatedRetentionNightlyJob();
