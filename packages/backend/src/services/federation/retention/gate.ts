/**
 * Load control for a retention run: when it may work, how long it rests between
 * batches, and when it gives up.
 */

import { sqlStateOf } from '@oxy.so/db';
import {
  type BackfillWindow,
  isInsideBackfillWindow,
  parseBackfillWindow,
} from '../../../scripts/lib/backfillThrottle';
import { sleep as realSleep } from '../../../utils/sleep';
import { RETENTION_LIMITS } from './limits';

export const DEFAULT_RETENTION_WINDOW = '02-07';
/** Other jobs of the shared database run in this UTC hour: never inside it. */
export const RETENTION_CLOSED_HOUR_UTC = 1;

export type RetentionStopReason =
  | 'window-closed'
  | 'database-slow'
  | 'aborted'
  /** The night's deletion cap is reached. */
  | 'night-cap'
  /** This run read as many posts as it was allowed. */
  | 'scan-cap'
  /** This night asked Oxy as much as it was allowed. */
  | 'oxy-budget'
  /** The community notes written before holds were recorded are not imported yet. */
  | 'backfill-required';

/** The gate stopped the run: work is left; the cursor is where the next run resumes. */
export class RetentionStoppedError extends Error {
  constructor(readonly reason: RetentionStopReason) {
    super(`[retention] stopped by the batch gate: ${reason}`);
    this.name = 'RetentionStoppedError';
  }
}

/**
 * A database error that may pass on its own: connection, rollback, resource, lock
 * and cancelled-statement classes, and the driver's own connection failures.
 */
export function isTransientDatabaseError(error: unknown): boolean {
  return /^(08|40|53|55|57)|^CONNECT/.test(sqlStateOf(error) ?? '');
}

export interface RetentionGate {
  /** Call at the top of every batch: rests, or throws {@link RetentionStoppedError}. */
  beforeBatch(): Promise<void>;
  /** The batch just run failed: it counts as a slow one. */
  failed(): void;
}

/** `HH-HH` in UTC (may wrap midnight) or `always`; unset is {@link DEFAULT_RETENTION_WINDOW}. */
export function parseRetentionWindow(raw: string | undefined): BackfillWindow {
  return parseBackfillWindow(raw?.trim() || DEFAULT_RETENTION_WINDOW);
}

/** Whether batches may run now: inside the window and outside the closed hour. */
export function isRetentionHour(window: BackfillWindow, nowMs: number): boolean {
  return (
    new Date(nowMs).getUTCHours() !== RETENTION_CLOSED_HOUR_UTC &&
    isInsideBackfillWindow(window, nowMs)
  );
}

export interface RetentionGateOptions {
  window: BackfillWindow;
  pauseMs?: number;
  /** A batch slower than this is slow. */
  slowBatchMs?: number;
  /** Stop after this many slow or failed batches in a row. */
  maxConsecutiveSlow?: number;
  backoff?: { baseMs: number; maxMs: number };
  signal?: AbortSignal;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** A sleep that ends early when the signal aborts. */
function abortableSleep(signal: AbortSignal | undefined): (ms: number) => Promise<void> {
  if (!signal) return realSleep;
  return (ms) =>
    new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal.addEventListener('abort', done, { once: true });
    });
}

/**
 * Batches run only inside the window (the run STOPS when it closes). After a fast
 * batch the gate rests at least as long as the batch took; after a slow or failed
 * one it backs off, doubling each time in a row, and stops the run once there
 * have been too many.
 */
export function createRetentionGate(options: RetentionGateOptions): RetentionGate {
  const {
    window,
    pauseMs = RETENTION_LIMITS.pauseMs,
    slowBatchMs = RETENTION_LIMITS.slowBatchMs,
    maxConsecutiveSlow = RETENTION_LIMITS.maxConsecutiveSlow,
    backoff = RETENTION_LIMITS.backoff,
    signal,
    now = Date.now,
  } = options;
  const sleep = options.sleep ?? abortableSleep(signal);
  let startedAt: number | undefined;
  let failed = false;
  let consecutiveSlow = 0;

  const check = (): void => {
    if (signal?.aborted) throw new RetentionStoppedError('aborted');
    if (!isRetentionHour(window, now())) throw new RetentionStoppedError('window-closed');
  };

  return {
    async beforeBatch() {
      let rest = 0;
      if (startedAt !== undefined) {
        const took = now() - startedAt;
        if (failed || took > slowBatchMs) {
          consecutiveSlow += 1;
          if (consecutiveSlow >= maxConsecutiveSlow) {
            throw new RetentionStoppedError('database-slow');
          }
          rest = Math.min(backoff.baseMs * 2 ** (consecutiveSlow - 1), backoff.maxMs);
        } else {
          consecutiveSlow = 0;
          rest = pauseMs > 0 ? Math.max(pauseMs, took) : 0;
        }
      }
      check();
      if (rest > 0) {
        await sleep(rest);
        check();
      }
      failed = false;
      startedAt = now();
    },
    failed() {
      failed = true;
    },
  };
}
