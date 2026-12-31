/**
 * What triggers the purge of a profile's page: an erasure (the page of an erased account stayed on the edge for over an hour) and any
 * change to the profile (a rename must take the old address off the edge). Every other cache is a seam.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  purgeProfilePages: vi.fn(),
  order: [] as string[],
}));

vi.mock('../../services/webshell/profilePageEdgePurge', () => ({
  purgeProfilePages: mocks.purgeProfilePages,
}));
vi.mock('../../services/userSummaryCache', () => ({ invalidate: vi.fn(async () => undefined) }));
vi.mock('../../services/accounts/userSummaryCache', () => ({
  invalidate: vi.fn(async () => {
    mocks.order.push('userSummary');
  }),
}));
vi.mock('../../services/accounts/profileByHandle', () => ({
  invalidateProfilesByHandle: vi.fn(async () => {
    mocks.order.push('byHandle');
  }),
}));
vi.mock('../../services/federation/fediverseSharing', () => ({
  invalidateFediverseSharing: vi.fn(async () => undefined),
}));
vi.mock('../../services/feed/FeedSeenPostsService', () => ({
  feedSeenPostsService: { clearSeenPosts: vi.fn(async () => undefined) },
}));
vi.mock('../../utils/privacyHelpers', () => ({
  invalidateViewerRelations: vi.fn(async () => undefined),
}));
vi.mock('../../services/feed/viewerRecentTopics', () => ({
  clearRecentTopics: vi.fn(async () => undefined),
}));
vi.mock('../../utils/viewerLanguage', () => ({
  invalidateViewerLanguages: vi.fn(async () => undefined),
}));
vi.mock('../../services/accounts/oxyAuthorVisibilityCache', () => ({
  invalidateOxyAuthorVisibility: vi.fn(async () => {
    mocks.order.push('visibility');
  }),
}));
vi.mock('../../services/watch/videoSignals', () => ({
  forgetViewerVideoSignals: vi.fn(async () => undefined),
}));
vi.mock('../../services/webshell/postPageEdgePurge', () => ({
  scheduleAuthorPostPagePurge: vi.fn(async () => undefined),
}));
vi.mock('../../services/webshell/indexNow', () => ({ queueProfileForIndexNow: vi.fn() }));
vi.mock('../../runtime/oxyClient', () => ({ getRuntimeOxyClient: vi.fn() }));
vi.mock('../../utils/oxyHelpers', () => ({ getServiceOxyClient: vi.fn() }));

import { dropAccountCaches } from '../../services/accounts/accountErasure/erasureCaches';
import { evictCachedUser } from '../../services/accounts/cachedUserEviction';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.order.length = 0;
  mocks.purgeProfilePages.mockImplementation(async () => {
    mocks.order.push('purge');
  });
});

describe('an erased account', () => {
  it('has its profile page purged under the username the event named, whatever else fails', async () => {
    await dropAccountCaches('u1', 'qatest20261231');
    expect(mocks.purgeProfilePages).toHaveBeenCalledWith(
      { oxyUserId: 'u1', usernames: ['qatest20261231'] },
      'account_erased',
    );
  });

  it('still purges by the handles it was read by when the event carried no username', async () => {
    await dropAccountCaches('u1');
    expect(mocks.purgeProfilePages).toHaveBeenCalledWith(
      { oxyUserId: 'u1', usernames: [null] },
      'account_erased',
    );
  });
});

describe('a changed profile', () => {
  it('has its page purged BEFORE the by-handle caches are dropped, which hold the old handle it must find', async () => {
    await evictCachedUser('u1', 'event-1');
    expect(mocks.purgeProfilePages).toHaveBeenCalledWith({ oxyUserId: 'u1' }, 'profile_changed', {
      dedupeKey: 'event-1',
    });
    expect(mocks.order.indexOf('purge')).toBeLessThan(mocks.order.indexOf('byHandle'));
  });
});
