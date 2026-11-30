import { describe, expect, it } from 'bun:test';
import {
  dailyBudgetFair,
  isAheadOfSchedule,
  promotionMultiplier,
  scheduledSpendFair,
} from '../../services/monetization/promotion/pacing';
import { promotionSignal } from '../../services/feed/ranking/signals/promotion';

const config = { drainDays: 3, pacingFloorShare: 0.05, maxMultiplier: 3, aheadSlackShare: 0.1 };
const midnight = new Date('2026-12-01T00:00:00Z');
const at = (hours: number) => new Date(midnight.getTime() + hours * 3_600_000);
/** A pot that held 900 at the start of the day, so today's budget is 300. */
const progress = (spentTodayFair: number) => ({
  remainingFair: 900 - spentTodayFair,
  spentTodayFair,
});

describe('boost pacing', () => {
  it('spends a pot over drainDays: the day budget is a share of what the pot held when the day began', () => {
    expect(dailyBudgetFair(progress(0), config)).toBe(300);
    expect(dailyBudgetFair(progress(120), config)).toBe(300);
  });

  it('schedules a linear spend over the UTC day, floored so the start of the day is not on pace at zero', () => {
    expect(scheduledSpendFair(progress(0), at(12), config)).toBe(150);
    expect(scheduledSpendFair(progress(0), at(0), config)).toBe(15);
  });

  it('lifts a post that is behind its schedule, to the ceiling, and not at all when on pace', () => {
    expect(promotionMultiplier(progress(0), at(12), config)).toBe(3);
    expect(promotionMultiplier(progress(75), at(12), config)).toBe(2);
    expect(promotionMultiplier(progress(150), at(12), config)).toBe(1);
    expect(promotionMultiplier(progress(270), at(12), config)).toBe(1);
  });

  it('sits a post out once it is well ahead of its schedule, and brings it back as the day catches up', () => {
    expect(isAheadOfSchedule(progress(179), at(12), config)).toBe(false);
    expect(isAheadOfSchedule(progress(180), at(12), config)).toBe(true);
    expect(isAheadOfSchedule(progress(180), at(18), config)).toBe(false);
  });
});

describe('promotion signal', () => {
  const enabled = { enabledSignals: new Set(['promotion']) } as never;
  const disabled = { enabledSignals: new Set<string>() } as never;

  it('is neutral for an unpromoted post, and for a feed that did not enable it', () => {
    expect(promotionSignal.score({}, enabled)).toBe(1);
    expect(promotionSignal.score({ promotionBoost: 2.5 }, disabled)).toBe(1);
  });

  it('applies the multiplier the source attached when the feed enabled it', () => {
    expect(promotionSignal.score({ promotionBoost: 2.5 }, enabled)).toBe(2.5);
  });
});
