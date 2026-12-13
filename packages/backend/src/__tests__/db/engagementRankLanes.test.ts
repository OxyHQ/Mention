/**
 * The engagement-rank side table is switched per lane (`db/posts/engagementRankScan.ts`).
 *
 * Measured on production on 2026-11-30 (#2119): `popular` and `popularMedia`
 * returned identical pages and got much faster on the side table, while
 * `popularVideos` was identical but slower on some pages, and the trending lane
 * and `topReplies` were not measured there. So the side table is on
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

const ALL_LANES: EngagementRankLane[] = [
  'popular',
  'popularMedia',
  'popularVideos',
  'trending',
  'topReplies',
  'photos',
];

afterEach(() => {
  setEngagementRankTableLanesForTests(null);
});

describe('the side table is read per lane', () => {
  it('is on for popular and popularMedia only', () => {
    expect([...ENGAGEMENT_RANK_TABLE_LANES].sort()).toEqual(['popular', 'popularMedia']);
  });

  it('only those lanes read it', () => {
    expect(ALL_LANES.filter(readsEngagementRankTable)).toEqual(['popular', 'popularMedia']);
  });

  it('the test seam widens, or empties, the lanes', () => {
    setEngagementRankTableLanesForTests(ALL_LANES);
    expect(ALL_LANES.filter(readsEngagementRankTable)).toEqual(ALL_LANES);
    setEngagementRankTableLanesForTests([]);
    expect(ALL_LANES.filter(readsEngagementRankTable)).toEqual([]);
  });
});
