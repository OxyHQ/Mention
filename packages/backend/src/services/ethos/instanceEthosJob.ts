/**
 * The daily per-instance Ethos measurement (`./instanceEthos.ts`).
 *
 * Leader-gated (`runtime/schedulers.ts`) and run once per UTC day, in quiet
 * hours only (`WINDOW_UTC`), by the existing scheduler: a tick every few minutes
 * does nothing outside the window or after today's run. It reads the standing
 * jury rulings and a few counts, each under a statement timeout, and replaces
 * `federated_instance_ethos`. A failed run is retried by the next tick of the
 * window. Nothing here depends on Oxy's scoring: the figures are only ever
 * APPLIED when it is on.
 */

import { isInsideBackfillWindow, parseBackfillWindow } from '../../scripts/lib/backfillThrottle';
import { describeQueryError } from '../../utils/describeQueryError';
import { logger } from '../../utils/logger';
import { measureInstances, storeInstanceMeasures } from './instanceEthos';

const WINDOW_UTC = '03-05';
const TICK_MS = 5 * 60 * 1000;
const window = parseBackfillWindow(WINDOW_UTC);

export type InstanceEthosOutcome = 'outside_window' | 'done_today' | 'busy' | 'measured' | 'failed';

export class InstanceEthosJob {
  private interval: ReturnType<typeof setInterval> | undefined;
  private running = false;
  private lastRunDay: number | undefined;

  start(): void {
    if (this.interval) return;
    this.interval = setInterval(() => {
      void this.tick();
    }, TICK_MS);
    this.interval.unref?.();
    logger.info('[InstanceEthosJob] started', { windowUtc: WINDOW_UTC });
  }

  stop(): void {
    if (this.interval) clearInterval(this.interval);
    this.interval = undefined;
  }

  /** Measure, if this is the time and today's run has not happened. Never rejects. */
  async tick(now: number = Date.now()): Promise<InstanceEthosOutcome> {
    if (!isInsideBackfillWindow(window, now)) return 'outside_window';
    const day = Math.floor(now / 86_400_000);
    if (this.lastRunDay === day) return 'done_today';
    if (this.running) return 'busy';
    this.running = true;
    try {
      const measures = await measureInstances(now);
      await storeInstanceMeasures(measures, now);
      this.lastRunDay = day;
      logger.info('[InstanceEthosJob] measured', { instances: measures.length });
      return 'measured';
    } catch (error) {
      logger.warn(
        '[InstanceEthosJob] run failed; the next tick tries again',
        describeQueryError(error),
      );
      return 'failed';
    } finally {
      this.running = false;
    }
  }
}

export const instanceEthosJob = new InstanceEthosJob();
