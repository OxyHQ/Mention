/**
 * `FEED_ENGAGEMENT_RANKS` is switched per lane (`db/posts/engagementRankScan.ts`).
 *
 * Measured on production on 2026-11-30 (#2119): `popular` and `popularMedia`
 * returned identical pages and got much faster on the side table, while
 * `popularVideos` was identical but slower on some pages, and the trending lane
 * and `topReplies` were not measured there. So the flag turns the side table on
 * for those two lanes only. Every other lane keeps the single query until it is
 * shown to be no slower; adding one changes this test on purpose.
 */

import { afterEach, describe, expect, it } from 'vitest';
import {
  ENGAGEMENT_RANK_TABLE_LANES,
  type EngagementRankLane,
  readsEngagementRankTable,
  setEngagementRankTableLanesForTests,
} from '../../db/posts/engagementRankScan';

const FLAG = 'FEED_ENGAGEMENT_RANKS';
const ALL_LANES: EngagementRankLane[] = [
  'popular',
  'popularMedia',
  'popularVideos',
  'trending',
  'topReplies',
];
const previous = process.env[FLAG];

function setFlag(value: string | undefined): void {
  if (value === undefined) delete process.env[FLAG];
  else process.env[FLAG] = value;
}

afterEach(() => {
  setEngagementRankTableLanesForTests(null);
  setFlag(previous);
});

describe('the side table is read per lane', () => {
  it('is on for popular and popularMedia only', () => {
    expect([...ENGAGEMENT_RANK_TABLE_LANES].sort()).toEqual(['popular', 'popularMedia']);
  });

  it('flag on: only those lanes read it', () => {
    setFlag('on');
    expect(ALL_LANES.filter(readsEngagementRankTable)).toEqual(['popular', 'popularMedia']);
  });

  it.each([undefined, 'off', 'false', '0'])('flag %s: no lane reads it', (value) => {
    setFlag(value);
    expect(ALL_LANES.filter(readsEngagementRankTable)).toEqual([]);
  });

  it('the test seam widens the lanes, and only while the flag is on', () => {
    setEngagementRankTableLanesForTests(ALL_LANES);
    setFlag('on');
    expect(ALL_LANES.filter(readsEngagementRankTable)).toEqual(ALL_LANES);
    setFlag('off');
    expect(ALL_LANES.filter(readsEngagementRankTable)).toEqual([]);
    setEngagementRankTableLanesForTests(null);
    setFlag('on');
    expect(ALL_LANES.filter(readsEngagementRankTable)).toEqual(['popular', 'popularMedia']);
  });
});
