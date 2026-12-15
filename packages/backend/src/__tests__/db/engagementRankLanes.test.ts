/**
 * The engagement-rank side table is switched per lane (`db/posts/engagementRankScan.ts`).
 *
 * Trending is eligible for the side table after a slow, full localized
 * read. Its adaptive choice is exercised by popularEngagementBands.test.ts.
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
  it('allows popular, popularMedia and adaptive trending', () => {
    expect([...ENGAGEMENT_RANK_TABLE_LANES].sort()).toEqual([
      'popular',
      'popularMedia',
      'trending',
    ]);
  });

  it('only those lanes read it', () => {
    expect(ALL_LANES.filter(readsEngagementRankTable)).toEqual([
      'popular',
      'popularMedia',
      'trending',
    ]);
  });

  it('the test seam widens, or empties, the lanes', () => {
    setEngagementRankTableLanesForTests(ALL_LANES);
    expect(ALL_LANES.filter(readsEngagementRankTable)).toEqual(ALL_LANES);
    setEngagementRankTableLanesForTests([]);
    expect(ALL_LANES.filter(readsEngagementRankTable)).toEqual([]);
  });
});
