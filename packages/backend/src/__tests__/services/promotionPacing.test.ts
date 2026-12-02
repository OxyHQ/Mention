import { describe, expect, it } from 'bun:test';
import {
  dailyBudgetMicros,
  isAheadOfSchedule,
  promotionMultiplier,
  scheduledSpendMicros,
} from '../../services/monetization/promotion/pacing';
import { promotionMultiplierFor } from '../../services/feed/ranking/signals/promotion';

const config = { drainDays: 3, pacingFloorShare: 0.05, maxMultiplier: 3, aheadSlackShare: 0.1 };
const midnight = new Date('2026-12-01T00:00:00Z');
const at = (hours: number) => new Date(midnight.getTime() + hours * 3_600_000);
/** A pot that held 900 at the start of the day, so today's budget is 300. */
const progress = (spentTodayMicros: number) => ({
  remainingMicros: 900 - spentTodayMicros,
  spentTodayMicros,
});

describe('boost pacing', () => {
  it('spends a pot over drainDays: the day budget is a share of what the pot held when the day began', () => {
    expect(dailyBudgetMicros(progress(0), config)).toBe(300);
    expect(dailyBudgetMicros(progress(120), config)).toBe(300);
  });

  it('schedules a linear spend over the UTC day, floored so the start of the day is not on pace at zero', () => {
    expect(scheduledSpendMicros(progress(0), at(12), config)).toBe(150);
    expect(scheduledSpendMicros(progress(0), at(0), config)).toBe(15);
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
  it('is neutral for posts without eligible paid weight', () => {
    expect(promotionMultiplierFor(new Map(), 'ordinary-post')).toBe(1);
  });

  it('applies the weight from the promotion source to that post only', () => {
    const promotions = new Map([['promoted-post', { multiplier: 2.5 }]]);
    expect(promotionMultiplierFor(promotions, 'promoted-post')).toBe(2.5);
    expect(promotionMultiplierFor(promotions, 'ordinary-post')).toBe(1);
  });
});
