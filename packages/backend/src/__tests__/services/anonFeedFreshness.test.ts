import { describe, expect, it } from 'vitest';
import {
  ANON_FRESH_MS,
  ANON_KEEP_SECONDS,
  anonFreshMsFor,
  anonKeepSecondsFor,
} from '../../services/feed/anonFeedFreshness';
import { TRENDING_PHOTO_POOL_TTL_MS } from '../../mtn/feed/engine/sources/photoSources';

describe('anonFreshMsFor', () => {
  it('keeps Explore, whose build reads ~45,000 blocks, fresh longer than the default', () => {
    expect(anonFreshMsFor('explore')).toBe(5 * 60 * 1000);
    expect(anonFreshMsFor('explore')).toBeGreaterThan(ANON_FRESH_MS);
  });

  it('keeps photos fresh as long as their trending pool is kept', () => {
    expect(anonFreshMsFor('photos')).toBe(TRENDING_PHOTO_POOL_TTL_MS);
  });

  it('leaves every other descriptor on the default window', () => {
    for (const descriptor of ['for_you', 'media', 'videos', 'author|u1', 'hashtag|news']) {
      expect(anonFreshMsFor(descriptor)).toBe(ANON_FRESH_MS);
    }
  });
});

describe('anonKeepSecondsFor', () => {
  it("keeps Explore's first page a day, so a language nobody read for 15 minutes is never empty", () => {
    expect(anonKeepSecondsFor('explore', undefined)).toBe(24 * 60 * 60);
  });

  it("keeps an Explore cursor page, which belongs to one reader's session, only the default time", () => {
    expect(anonKeepSecondsFor('explore', 'cursor-1')).toBe(ANON_KEEP_SECONDS);
  });

  it('keeps results for catalogue heads only and retries empty scans promptly', () => {
    expect(anonKeepSecondsFor('topic|biology', undefined, 2)).toBe(3600);
    expect(anonFreshMsFor('topic|biology')).toBe(ANON_FRESH_MS);
    expect(anonKeepSecondsFor('topic|physics', undefined, 0)).toBe(15);
    expect(anonKeepSecondsFor('topic|biology', 'cursor', 2)).toBe(ANON_KEEP_SECONDS);
    expect(anonKeepSecondsFor('topic|some-new-tag', undefined, 2)).toBe(ANON_KEEP_SECONDS);
  });

  it('keeps every other page the default time, still far longer than it is fresh', () => {
    for (const descriptor of ['for_you', 'media', 'videos', 'author|u1', 'hashtag|news']) {
      expect(anonKeepSecondsFor(descriptor, undefined)).toBe(ANON_KEEP_SECONDS);
    }
    expect(ANON_KEEP_SECONDS * 1000).toBeGreaterThan(anonFreshMsFor('explore'));
  });
});
