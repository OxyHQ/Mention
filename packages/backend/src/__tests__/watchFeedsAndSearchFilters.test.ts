/**
 * Subscriptions (`following_videos`), a channel's videos sorted (`author|<id>|videos&sort=`), and
 * `GET /search`'s video filters, as definitions and parsed input. Their queries run against
 * Postgres in `watchFeedsAndSearch.db.test.ts`.
 */

import { describe, expect, it } from 'bun:test';
import { resolveDefinition } from '../mtn/feed/definitions/resolveDefinition';
import {
  LONG_VIDEO_FROM_SEC,
  SHORT_VIDEO_UNDER_SEC,
  UPLOAD_DATE_SPAN_MS,
  VideoSearchFilterError,
  decodeViewsCursor,
  encodeViewsCursor,
  parseVideoSearchFilters,
} from '../services/search/videoSearchFilters';

describe('Subscriptions (following_videos)', () => {
  it('is the chronological Following timeline narrowed to videos', async () => {
    const following = await resolveDefinition('following');
    const subscriptions = await resolveDefinition('following_videos');
    expect(subscriptions?.id).toBe('following_videos');
    expect(subscriptions?.mode).toBe('chronological');
    expect(subscriptions?.sources).toEqual([
      { module: 'following', enabled: true, params: { timeline: true, videoOnly: true } },
    ]);
    expect(subscriptions?.filters.map((ref) => ref.module)).toEqual([
      ...(following?.filters.map((ref) => ref.module) ?? []),
      'videoOnly',
    ]);
  });

  it('is served to a protected viewer, being chronological', async () => {
    const def = await resolveDefinition('following_videos', { feedProfile: 'protected' });
    expect(def?.mode).toBe('chronological');
  });
});

describe('Saved videos (saved_videos)', () => {
  it("is the viewer's bookmarks narrowed to videos, in bookmark order", async () => {
    const saved = await resolveDefinition('saved');
    const videos = await resolveDefinition('saved_videos');
    expect(videos?.id).toBe('saved_videos');
    expect(videos?.execution.ordered).toBe(true);
    expect(videos?.sources).toEqual([
      { module: 'saved', enabled: true, params: { videoOnly: true } },
    ]);
    expect(videos?.filters.map((ref) => ref.module)).toEqual([
      ...(saved?.filters.map((ref) => ref.module) ?? []),
      'videoOnly',
    ]);
  });
});

describe("a channel's videos sorted", () => {
  it('keeps the newest-first tab for recent and for no sort', async () => {
    const plain = await resolveDefinition('author|a1|videos');
    const recent = await resolveDefinition('author|a1|videos', { authorVideoSort: 'recent' });
    expect(recent).toEqual(plain);
    expect(plain?.execution?.ordered).toBeUndefined();
  });

  it('pages popular and oldest in order with their own cursor', async () => {
    for (const sort of ['popular', 'oldest'] as const) {
      const def = await resolveDefinition('author|a1|videos', { authorVideoSort: sort });
      expect(def?.id).toBe(`author|a1|videos|${sort}`);
      expect(def?.execution).toEqual({ ordered: true, hydrateMaxDepth: 1 });
      expect(def?.sources[0]?.params).toEqual({
        authorId: 'a1',
        filter: 'videos',
        videoSort: sort,
      });
    }
  });

  it('ignores the sort on every other tab', async () => {
    const posts = await resolveDefinition('author|a1|posts', { authorVideoSort: 'popular' });
    expect(posts?.id).toBe('author|a1');
  });
});

describe('search video filters', () => {
  it('reads every filter, vertical included as portrait', () => {
    expect(
      parseVideoSearchFilters({
        duration: 'long',
        uploadDate: 'week',
        sort: 'views',
        orientation: 'portrait',
      }),
    ).toEqual({ duration: 'long', uploadDate: 'week', sort: 'views', orientation: 'vertical' });
    expect(parseVideoSearchFilters({})).toEqual({
      duration: undefined,
      uploadDate: undefined,
      sort: 'relevance',
      orientation: undefined,
    });
  });

  it('refuses a value outside its set', () => {
    expect(() => parseVideoSearchFilters({ duration: 'tiny' })).toThrow(VideoSearchFilterError);
    expect(() => parseVideoSearchFilters({ sort: 'likes' })).toThrow(VideoSearchFilterError);
    expect(() => parseVideoSearchFilters({ uploadDate: ['week'] })).toThrow(VideoSearchFilterError);
    expect(() => parseVideoSearchFilters({ orientation: 'square' })).toThrow(
      VideoSearchFilterError,
    );
  });

  it('states the bounds the roadmap names', () => {
    expect(SHORT_VIDEO_UNDER_SEC).toBe(240);
    expect(LONG_VIDEO_FROM_SEC).toBe(1200);
    expect(UPLOAD_DATE_SPAN_MS.hour).toBe(3_600_000);
    expect(UPLOAD_DATE_SPAN_MS.today).toBe(86_400_000);
  });

  it('round-trips a views cursor and refuses anything else', () => {
    const cursor = encodeViewsCursor({ views: 42, id: 'post-1' });
    expect(decodeViewsCursor(cursor)).toEqual({ views: 42, id: 'post-1' });
    expect(decodeViewsCursor('1700000000000:post-1')).toBeUndefined();
    expect(decodeViewsCursor('sv1.not-json')).toBeUndefined();
    expect(
      decodeViewsCursor(`sv1.${Buffer.from('{"v":-1,"i":"x"}').toString('base64url')}`),
    ).toBeUndefined();
  });
});
