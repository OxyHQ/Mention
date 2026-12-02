/**
 * The displayed engagement count: `max(stored, origin - included + local)`.
 */

import { describe, expect, it } from 'vitest';

import {
  displayedCount,
  displayedEngagement,
  type OriginEngagement,
  type StoredEngagement,
} from '../../services/engagement/displayedEngagement';

const STORED: StoredEngagement = {
  likes: 3,
  reposts: 2,
  federatedReposts: 1,
  replies: 1,
  quotes: 0,
};

const ORIGIN: OriginEngagement = {
  likes: 100,
  reposts: 40,
  replies: 7,
  quotes: 4,
  includedLikes: 0,
  includedReposts: 0,
  localLikes: 0,
};

describe('displayedCount', () => {
  it('shows the stored counter while the origin total is unknown', () => {
    expect(displayedCount(5, null)).toBe(5);
    expect(displayedCount(5, undefined)).toBe(5);
    // Unknown is not zero: what was made here is not added to a missing total.
    expect(displayedCount(5, null, 0, 9)).toBe(5);
  });

  it('shows the origin total when it is the larger one, without adding the two', () => {
    expect(displayedCount(3, 100)).toBe(100);
  });

  it('never shows less than Mention holds', () => {
    expect(displayedCount(3, 0)).toBe(3);
    expect(displayedCount(3, 1, 2, 0)).toBe(3);
  });

  it('adds what was made here and the origin does not count', () => {
    // Bluesky and X are sent nothing: nothing is included.
    expect(displayedCount(2, 100, 0, 2)).toBe(102);
  });

  it('counts once what was made here and the origin already counts', () => {
    // Two likes sent to an ActivityPub origin, whose total of 100 includes both.
    expect(displayedCount(2, 100, 2, 2)).toBe(100);
  });

  it('takes back an included vote that was removed here after the read', () => {
    expect(displayedCount(1, 100, 2, 1)).toBe(99);
  });

  it('adds a vote made here after the read', () => {
    expect(displayedCount(3, 100, 2, 3)).toBe(101);
  });
});

describe('displayedEngagement', () => {
  it('shows the stored counters for a post with no origin row', () => {
    const expected = { likes: 3, reposts: 2, replies: 1, quotes: 0 };
    expect(displayedEngagement(STORED, undefined)).toEqual(expected);
    expect(displayedEngagement(STORED, null)).toEqual(expected);
  });

  it('applies the formula to likes and reposts, and the larger total to replies and quotes', () => {
    expect(
      displayedEngagement(STORED, {
        ...ORIGIN,
        includedLikes: 1,
        includedReposts: 1,
        localLikes: 2,
      }),
    ).toEqual({
      likes: 101,
      // Reposts made here are the stored ones less the federated ones: 2 - 1.
      reposts: 40,
      replies: 7,
      quotes: 4,
    });
  });

  it('derives the reposts made here from the two stored counters', () => {
    expect(
      displayedEngagement({ ...STORED, reposts: 5, federatedReposts: 2 }, ORIGIN).reposts,
    ).toBe(43);
    // A federated counter ahead of the total (drift) subtracts nothing.
    expect(
      displayedEngagement({ ...STORED, reposts: 1, federatedReposts: 4 }, ORIGIN).reposts,
    ).toBe(40);
  });

  it('keeps each unknown total at the stored counter', () => {
    expect(
      displayedEngagement(
        { ...STORED, quotes: 2 },
        { ...ORIGIN, likes: null, reposts: null, replies: null, quotes: null, localLikes: 8 },
      ),
    ).toEqual({ likes: 3, reposts: 2, replies: 1, quotes: 2 });
  });
});
