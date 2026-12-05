import {
  LaneEdits,
  LaneEdits$changed,
  LaneEdits$isStale,
  LaneEdits$reset,
} from '@/Sources/MentionFeedRules/LaneEdits.bloom';

/**
 * `LaneEdits.bloom` is the record behind `stores/laneInvalidation` (whose suite pins the
 * reach of each write through the facade). This one pins the record itself: the exact
 * boundaries the TS module had (both stamps exclusive: a cache retained in the write's
 * own millisecond counts as current), the two kinds kept apart, and the order of a write.
 */

const NOW = 1_700_000_000_000;
const VIEWER = 'viewer-1';

describe('the lane edits record', () => {
  // Bloom's `Date.now` reads `new Date()`, so the test moves the system clock.
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('stamps each kind on its own', () => {
    const edits = new LaneEdits();
    LaneEdits$changed(edits, 'mute');
    expect(edits.mutedAt).toBe(NOW);
    expect(edits.assignedAt).toBe(0);
    jest.setSystemTime(NOW + 5);
    LaneEdits$changed(edits, 'assignment');
    expect(edits.assignedAt).toBe(NOW + 5);
    expect(edits.mutedAt).toBe(NOW);
  });

  it('keeps a mute exclusive: a cache retained in its millisecond is current', () => {
    const edits = new LaneEdits();
    LaneEdits$changed(edits, 'mute');
    expect(LaneEdits$isStale(edits, 'other', VIEWER, undefined, NOW - 1)).toBe(true);
    expect(LaneEdits$isStale(edits, 'other', VIEWER, undefined, NOW)).toBe(false);
  });

  it('keeps an assignment exclusive, and to the viewer’s own profile and lane tabs', () => {
    const edits = new LaneEdits();
    LaneEdits$changed(edits, 'assignment');
    expect(LaneEdits$isStale(edits, VIEWER, VIEWER, undefined, NOW - 1)).toBe(true);
    expect(LaneEdits$isStale(edits, VIEWER, VIEWER, undefined, NOW)).toBe(false);
    expect(LaneEdits$isStale(edits, undefined, VIEWER, 'lane-1', NOW - 1)).toBe(true);
    // An empty lane filter is no lane tab, and an empty viewer is no "own" profile.
    expect(LaneEdits$isStale(edits, VIEWER, VIEWER, '', NOW - 1)).toBe(true);
    expect(LaneEdits$isStale(edits, 'other', VIEWER, '', NOW - 1)).toBe(false);
    expect(LaneEdits$isStale(edits, '', '', undefined, NOW - 1)).toBe(false);
  });

  it('records the write before it invalidates the lane collections', () => {
    const edits = new LaneEdits();
    let seenAt = -1;
    edits.invalidateLanes = () => {
      seenAt = edits.mutedAt;
    };
    LaneEdits$changed(edits, 'mute');
    expect(seenAt).toBe(NOW);
  });

  it('forgets both kinds on reset', () => {
    const edits = new LaneEdits();
    LaneEdits$changed(edits, 'mute');
    LaneEdits$changed(edits, 'assignment');
    LaneEdits$reset(edits);
    expect(LaneEdits$isStale(edits, VIEWER, VIEWER, 'lane-1', 0)).toBe(false);
  });
});
