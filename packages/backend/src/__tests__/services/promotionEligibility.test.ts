import { describe, expect, it } from 'bun:test';
import { PostType, PostVisibility } from '@mention/shared-types';
import {
  type PromotablePost,
  boostIneligibility,
} from '../../services/monetization/promotion/eligibility';

const post = (overrides: Partial<PromotablePost> = {}): PromotablePost => ({
  oxyUserId: 'oxy-author',
  type: PostType.TEXT,
  visibility: PostVisibility.PUBLIC,
  status: 'published',
  ...overrides,
});

describe('boostIneligibility', () => {
  const open = { buyerIsProtected: false, authorAudienceClosed: false };

  it("lets anyone add to someone else's original, public post", () => {
    expect(boostIneligibility(post({ oxyUserId: 'someone-else' }), open)).toEqual([]);
  });

  it("refuses a repost, a quote or a reply of anything: money would back someone else's words", () => {
    for (const shape of [
      { type: PostType.REPOST },
      { type: PostType.QUOTE },
      { isReply: true },
      { quoteOf: 'p1' },
      { boostOf: 'p1' },
    ] satisfies Partial<PromotablePost>[]) {
      expect(boostIneligibility(post(shape), open)).toEqual(['not-original']);
    }
  });

  it('refuses what is not public and published', () => {
    expect(boostIneligibility(post({ status: 'draft' }), open)).toEqual(['not-published']);
  });

  it('never lets payment widen a content gate', () => {
    expect(boostIneligibility(post({ postClassification: { sensitive: true } }), open)).toEqual([
      'content-restricted',
    ]);
    expect(boostIneligibility(post({ hashtags: ['nsfw'] }), open)).toEqual(['content-restricted']);
    expect(boostIneligibility(post({ federation: { spoilerText: 'cw' } }), open)).toEqual([
      'content-restricted',
    ]);
  });

  it('reports every rule broken, in a stable order', () => {
    expect(
      boostIneligibility(post({ type: PostType.REPOST, status: 'draft' }), {
        ...open,
        buyerIsProtected: true,
      }),
    ).toEqual(['not-original', 'not-published', 'buyer-protected']);
  });

  it('keeps every rule about the post and the contributor', () => {
    expect(boostIneligibility(post({ type: PostType.QUOTE }), open)).toEqual(['not-original']);
    expect(boostIneligibility(post({ visibility: PostVisibility.PRIVATE }), open)).toEqual([
      'not-public',
    ]);
    expect(boostIneligibility(post(), { ...open, authorAudienceClosed: true })).toEqual([
      'audience-closed',
    ]);
    expect(boostIneligibility(post(), { ...open, buyerIsProtected: true })).toEqual([
      'buyer-protected',
    ]);
  });
});
