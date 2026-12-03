/**
 * How hard a boosted post is pushed right now, from what its pot has spent today
 * against what it may spend today. Pure: the lifecycle job and the feed source
 * both read it, and a test can hold every case.
 *
 * A pot is meant to last `drainDays`, so the day's budget is a share of what the
 * pot held when the day began. The schedule within the day is linear: by now the
 * post should have spent `budget * (elapsed share of the UTC day)`. Behind it,
 * the post is lifted in the ranking up to a ceiling; on pace, not at all; well
 * ahead of it, the post sits out until the schedule catches up.
 */

import type { MtnConfig } from '@mention/shared-types';

type PromotionConfig = typeof MtnConfig.promotion;

const DAY_MS = 24 * 60 * 60 * 1000;

/** What pacing reads of a pot. */
export interface PotProgress {
  /** Millionths of a euro still in the pot. */
  remainingMicros: number;
  /** Millionths of a euro spent since the start of the UTC day. */
  spentTodayMicros: number;
}

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

/** What the post may spend today: what the pot held at the start of the day, over `drainDays`. */
export function dailyBudgetMicros(
  progress: PotProgress,
  config: Pick<PromotionConfig, 'drainDays'>,
): number {
  return (progress.remainingMicros + progress.spentTodayMicros) / config.drainDays;
}

/** The spend the post should have reached by `now`, floored so the start of the day is not "on pace" at zero. */
export function scheduledSpendMicros(
  progress: PotProgress,
  now: Date,
  config: Pick<PromotionConfig, 'drainDays' | 'pacingFloorShare'>,
): number {
  const budget = dailyBudgetMicros(progress, config);
  const elapsed = clamp01((now.getTime() % DAY_MS) / DAY_MS);
  return Math.max(budget * elapsed, budget * config.pacingFloorShare);
}

/**
 * The rank multiplier: `1` when on pace or ahead, rising to `maxMultiplier` when
 * nothing has been spent against a schedule that expects something.
 */
export function promotionMultiplier(
  progress: PotProgress,
  now: Date,
  config: Pick<PromotionConfig, 'drainDays' | 'pacingFloorShare' | 'maxMultiplier'>,
): number {
  const scheduled = scheduledSpendMicros(progress, now, config);
  const pace = scheduled > 0 ? progress.spentTodayMicros / scheduled : 1;
  return 1 + (config.maxMultiplier - 1) * clamp01(1 - pace);
}

/** Whether the post has spent so far past its schedule that it should sit out. */
export function isAheadOfSchedule(
  progress: PotProgress,
  now: Date,
  config: Pick<PromotionConfig, 'drainDays' | 'pacingFloorShare' | 'aheadSlackShare'>,
): boolean {
  const scheduled = scheduledSpendMicros(progress, now, config);
  return (
    progress.spentTodayMicros >=
    scheduled + dailyBudgetMicros(progress, config) * config.aheadSlackShare
  );
}
