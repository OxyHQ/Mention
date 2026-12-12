import { describe, expect, it } from 'bun:test';

import {
  forYouDefinition,
  resolvePhase2bSignals,
  videosDefinition,
} from '../mtn/feed/definitions/presets';

const BASE_SIGNAL_COUNT = 9;

describe('resolvePhase2bSignals', () => {
  it('is the Phase 5 subset', () => {
    const ids = resolvePhase2bSignals().map((ref) => ref.module);
    expect(ids).toEqual([
      'penalizeSeen',
      'coldStartBoost',
      'socialProof',
      'noveltyBoost',
      'verifiedBoost',
      'localBoost',
      'languageMismatchPenalty',
      'starterPackBoost',
    ]);
  });
});

describe('preset definitions include Phase 2b signals', () => {
  it('forYouDefinition signals include the Phase 5 default subset at module load', () => {
    const ids = forYouDefinition.signals.map((ref) => ref.module);
    expect(ids).toContain('penalizeSeen');
    expect(ids).toContain('coldStartBoost');
    expect(ids).toContain('socialProof');
    expect(ids).toContain('noveltyBoost');
    expect(ids).toContain('verifiedBoost');
    expect(ids).toContain('localBoost');
    expect(ids).toContain('languageMismatchPenalty');
    expect(ids).toContain('starterPackBoost');
    // `mediaBoost` / `dwellTime` are OPTIONAL — never in the default set.
    expect(ids).not.toContain('mediaBoost');
    expect(ids).not.toContain('dwellTime');
    expect(forYouDefinition.signals.length).toBeGreaterThanOrEqual(BASE_SIGNAL_COUNT + 8);
  });

  /**
   * Videos carries the SAME shared set as For You, plus its video-surface
   * signals. Asserted as "For You's set, then the video signals" rather than as
   * set equality, so a Phase 2b module that stops reaching Videos still goes red —
   * the property this guards — while the deliberate differences are named.
   *
   * No `portraitBoost`: a request reads one orientation's lane (Clips `portrait`,
   * Watch `landscape`), so there is no mix of orientations for it to order.
   */
  it('videosDefinition retains shared signals plus video-surface signals, without ForYou bell priority', () => {
    const forYouIds = forYouDefinition.signals.map((ref) => ref.module);
    const videoIds = videosDefinition.signals.map((ref) => ref.module);
    expect(videoIds).toEqual([
      // The For You-only bell priority.
      ...forYouIds.filter((id) => id !== 'activitySubscriptionBoost'),
      'dwellTime',
      'videoRetention',
      'videoDurationMatch',
      'lowResolutionPenalty',
    ]);
    expect(forYouIds).toContain('weightedTopicAffinity');
    expect(forYouIds).toContain('activitySubscriptionBoost');
    expect(videoIds).not.toContain('activitySubscriptionBoost');
    expect(videoIds).not.toContain('promotion');
    expect(videoIds).not.toContain('portraitBoost');
  });
});
