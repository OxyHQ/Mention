/**
 * Writes that nobody waits for: observations gather in memory, one entry per key,
 * and are written together every {@link QUALITY_STORE_LIMITS.flushIntervalMs}.
 *
 * Everything here is a cache of what the judge can work out again, so the answer
 * to any pressure is to DROP: past `maxPending`, past the hourly write budget, or
 * when the write fails. A slow or failed write also rests the writer, longer each
 * time in a row.
 */

import { describeQueryError } from '../../../utils/describeQueryError';
import { logger } from '../../../utils/logger';
import { metrics } from '../../../utils/metrics';
import { QUALITY_STORE_LIMITS } from './limits';

const HOUR_MS = 60 * 60 * 1000;

/** How long to leave a struggling database alone. */
export class Backoff {
  private struggles = 0;
  private until = 0;

  restingForMs(now: number = Date.now()): number {
    return Math.max(0, this.until - now);
  }

  struggled(now: number = Date.now()): void {
    this.struggles += 1;
    const { baseMs, maxMs } = QUALITY_STORE_LIMITS.backoff;
    this.until = now + Math.min(baseMs * 2 ** (this.struggles - 1), maxMs);
  }

  recovered(): void {
    this.struggles = 0;
    this.until = 0;
  }
}

export interface WriteResult {
  /** Rows written or removed. */
  written: number;
  /** Entries that differ from what is held and were left unwritten for lack of room. */
  overBudget: number;
}

export interface WriteBehindOptions<T> {
  table: 'post_quality' | 'account_quality';
  maxPending: number;
  maxWritesPerHour: number;
  /**
   * Compare every entry with what is held and write what differs, `maxRows` rows
   * at most. Entries that change nothing cost no budget.
   */
  write: (entries: ReadonlyMap<string, T>, maxRows: number) => Promise<WriteResult>;
}

export class WriteBehind<T> {
  private readonly pending = new Map<string, T>();
  private readonly backoff = new Backoff();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | undefined;
  private hourStartedAt = 0;
  private writtenThisHour = 0;

  constructor(private readonly options: WriteBehindOptions<T>) {}

  offer(key: string, value: T): void {
    if (this.pending.size >= this.options.maxPending && !this.pending.has(key)) {
      this.dropped(1, 'full');
      return;
    }
    this.pending.set(key, value);
    this.schedule();
  }

  /** Write one batch now, unless resting. Never rejects. */
  flush(): Promise<void> {
    this.running ??= this.writeBatch().finally(() => {
      this.running = undefined;
      if (this.pending.size > 0) this.schedule();
    });
    return this.running;
  }

  /** Tests only: forget what is pending, the budget spent and any rest. */
  reset(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.pending.clear();
    this.backoff.recovered();
    this.hourStartedAt = 0;
    this.writtenThisHour = 0;
  }

  private schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(
      () => {
        this.timer = undefined;
        void this.flush();
      },
      Math.max(QUALITY_STORE_LIMITS.flushIntervalMs, this.backoff.restingForMs()),
    );
    this.timer.unref?.();
  }

  private async writeBatch(): Promise<void> {
    const startedAt = Date.now();
    if (this.pending.size === 0 || this.backoff.restingForMs(startedAt) > 0) return;
    if (startedAt - this.hourStartedAt >= HOUR_MS) {
      this.hourStartedAt = startedAt;
      this.writtenThisHour = 0;
    }
    const room = this.options.maxWritesPerHour - this.writtenThisHour;
    if (room <= 0) {
      this.dropped(this.pending.size, 'budget');
      this.pending.clear();
      return;
    }

    const batch = new Map(this.pending);
    this.pending.clear();
    try {
      const { written, overBudget } = await this.options.write(batch, room);
      this.writtenThisHour += written;
      if (overBudget > 0) this.dropped(overBudget, 'budget');
      if (Date.now() - startedAt > QUALITY_STORE_LIMITS.slowMs) this.backoff.struggled();
      else this.backoff.recovered();
    } catch (error) {
      this.backoff.struggled();
      this.dropped(batch.size, 'failed');
      logger.warn('[Quality] store write failed; batch dropped', {
        table: this.options.table,
        entries: batch.size,
        ...describeQueryError(error),
      });
    }
  }

  private dropped(count: number, reason: 'full' | 'budget' | 'failed'): void {
    metrics.incrementCounter('quality_store_dropped_total', count, {
      table: this.options.table,
      reason,
    });
  }
}
