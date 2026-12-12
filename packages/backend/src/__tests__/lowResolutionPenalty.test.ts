import { describe, expect, it } from 'vitest';
import { GIF_LIKE_MAX_EDGE_PX, MtnConfig } from '@mention/shared-types';
import { lowResolutionPenalty, videoShortEdgePx } from '../services/feed/ranking/signals/optIn';
import type { RankablePost } from '../services/feed/ranking/signalContext';

const TIERS = MtnConfig.ranking.optInSignals.lowResolutionPenalty.tiers;

function post(media: unknown[] | null | undefined): RankablePost {
  return { id: 'p', content: { media } };
}

function video(width: number | null, height: number | null): Record<string, unknown> {
  return { type: 'video', width, height };
}

describe('lowResolutionPenalty', () => {
  it('reads the short edge, whatever the orientation', () => {
    expect(videoShortEdgePx(post([video(1280, 720)]))).toBe(720);
    expect(videoShortEdgePx(post([video(720, 1280)]))).toBe(720);
  });

  it('is neutral at 480p and above', () => {
    expect(lowResolutionPenalty(post([video(854, 480)]))).toBe(1);
    expect(lowResolutionPenalty(post([video(1080, 1920)]))).toBe(1);
  });

  it('applies the first tier the short edge is under', () => {
    expect(lowResolutionPenalty(post([video(720, 406)]))).toBe(TIERS[1].multiplier);
    expect(lowResolutionPenalty(post([video(640, 360)]))).toBe(TIERS[1].multiplier);
    expect(lowResolutionPenalty(post([video(568, 320)]))).toBe(TIERS[0].multiplier);
    expect(TIERS[0].multiplier).toBeLessThan(TIERS[1].multiplier);
    expect(TIERS[1].multiplier).toBeLessThan(1);
  });

  it('starts above the GIF-like edge: a smaller video is never recommended at all', () => {
    expect(TIERS[0].belowPx).toBeGreaterThan(GIF_LIKE_MAX_EDGE_PX);
  });

  it('judges a post by its sharpest video', () => {
    expect(lowResolutionPenalty(post([video(426, 240), video(1920, 1080)]))).toBe(1);
  });

  it('never guesses: no stored dimensions, no penalty', () => {
    expect(lowResolutionPenalty(post([video(null, null)]))).toBe(1);
    expect(lowResolutionPenalty(post([video(640, null)]))).toBe(1);
    expect(lowResolutionPenalty(post([video(0, 0)]))).toBe(1);
    expect(lowResolutionPenalty(post([{ type: 'video' }]))).toBe(1);
    expect(videoShortEdgePx(post([{ type: 'video' }]))).toBeUndefined();
  });

  it('ignores images and posts without media', () => {
    expect(lowResolutionPenalty(post([{ type: 'image', width: 320, height: 240 }]))).toBe(1);
    expect(lowResolutionPenalty(post([]))).toBe(1);
    expect(lowResolutionPenalty(post(null))).toBe(1);
    expect(lowResolutionPenalty({ id: 'no-content' })).toBe(1);
  });
});
