/**
 * The engagement write times are `Sources/MentionFeedRules/EngagementWrites.bloom`, read by TS through
 * `stores/engagementInvalidation`, its facade, and by Android directly. These pin the store's rules a
 * `.bloom` reader relies on, and that a write made on the store itself reaches the query client the
 * facade wired.
 */
import { queryClient } from '@/lib/queryClient';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import {
  EngagementWrites$$shared as store,
  EngagementWrites$changed,
  EngagementWrites$isStale,
  engagementKind,
} from '@/Sources/MentionFeedRules/EngagementWrites.bloom';
import {
  engagementKindForFeed,
  invalidateEngagementLists,
  isFeedCacheStale,
  resetEngagementInvalidation,
} from '../engagementInvalidation';

const VIEWER_ID = 'viewer-a';

const wasInvalidated = (key: readonly unknown[]) =>
  queryClient.getQueryState(key)?.isInvalidated === true;

describe('the EngagementWrites store behind the facade', () => {
  beforeEach(() => {
    resetEngagementInvalidation();
    queryClient.clear();
  });

  afterAll(() => {
    queryClient.clear();
  });

  it("maps a feed to the engagement that changes it, only for the viewer's own lists", () => {
    expect(engagementKind('saved', undefined, undefined)).toBe('save');
    expect(engagementKind('likes', VIEWER_ID, VIEWER_ID)).toBe('like');
    expect(engagementKind('reposts', VIEWER_ID, VIEWER_ID)).toBe('repost');
    expect(engagementKind('likes', 'someone-else', VIEWER_ID)).toBeUndefined();
    expect(engagementKind('likes', undefined, undefined)).toBeUndefined();
    expect(engagementKind('likes', '', '')).toBeUndefined();
    expect(engagementKind('posts', VIEWER_ID, VIEWER_ID)).toBeUndefined();
    // The facade keeps its `null` for "no engagement".
    expect(engagementKindForFeed('posts', VIEWER_ID, VIEWER_ID)).toBeNull();
    expect(engagementKindForFeed('likes', VIEWER_ID, VIEWER_ID)).toBe('like');
  });

  it('a save made on the store, as a .bloom caller makes it, invalidates the saved screen only', () => {
    const saved = viewerQueryKeys.savedPosts(VIEWER_ID, '', null);
    const unrelated = viewerQueryKeys.scheduledPosts(VIEWER_ID);
    for (const key of [saved, unrelated]) queryClient.setQueryData(key, []);

    EngagementWrites$changed(store, 'like');
    EngagementWrites$changed(store, 'repost');
    expect(wasInvalidated(saved)).toBe(false);

    EngagementWrites$changed(store, 'save');
    expect(wasInvalidated(saved)).toBe(true);
    expect(wasInvalidated(unrelated)).toBe(false);
  });

  it('dates each kind on its own, inclusively', () => {
    const before = Date.now() - 1;
    invalidateEngagementLists('like');
    const likedAt = store.likedAt;

    expect(EngagementWrites$isStale(store, 'like', before)).toBe(true);
    // Inclusive: a cache retained in the write's own millisecond cannot be known to show it.
    expect(EngagementWrites$isStale(store, 'like', likedAt)).toBe(true);
    expect(EngagementWrites$isStale(store, 'like', likedAt + 1)).toBe(false);
    expect(EngagementWrites$isStale(store, 'repost', before)).toBe(false);
    expect(EngagementWrites$isStale(store, 'save', before)).toBe(false);

    expect(isFeedCacheStale('likes', VIEWER_ID, VIEWER_ID, before)).toBe(true);
    expect(isFeedCacheStale('likes', 'someone-else', VIEWER_ID, before)).toBe(false);
    expect(isFeedCacheStale('reposts', VIEWER_ID, VIEWER_ID, before)).toBe(false);
  });

  it('a reset makes every retained cache current again', () => {
    invalidateEngagementLists('like');
    invalidateEngagementLists('repost');
    invalidateEngagementLists('save');

    resetEngagementInvalidation();

    expect(store.likedAt).toBe(0);
    expect(isFeedCacheStale('likes', VIEWER_ID, VIEWER_ID, 1)).toBe(false);
    expect(isFeedCacheStale('reposts', VIEWER_ID, VIEWER_ID, 1)).toBe(false);
    expect(isFeedCacheStale('saved', undefined, VIEWER_ID, 1)).toBe(false);
  });
});
