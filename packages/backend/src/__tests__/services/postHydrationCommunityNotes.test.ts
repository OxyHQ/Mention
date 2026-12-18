vi.mock('../../services/monetization/promotion/disclosure', () => ({
  discloseBoosts: async () => {},
}));
vi.mock('../../db/posts/postSafetyRepository', () => ({
  loadPostSafetyAssessments: vi.fn(async () => new Map()),
}));
import { adultSafetyFixture } from '../helpers/adultSafety';
import { lookupManyOf } from '../helpers/oxyLookup';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { CachedUserSummary } from '../../services/accounts/userSummaryCache';

/**
 * The note a reader sees under a post, put there by hydration.
 *
 * Three things have to hold, and none of them is visible from the note service
 * on its own:
 *
 *   1. The note is attached to the post it is about, by subject id.
 *   2. A caller that just WROTE the post asks about nothing —
 *      `includeCommunityNotes: false` is the difference between a post creation
 *      that costs a CrowdSource round trip and one that does not.
 *   3. A lookup that fails leaves the page exactly as it was. A feed without
 *      notes is the feed everyone had before notes existed; a feed that 500s
 *      because CrowdSource is down is not.
 */

const AUTHOR_OXY_ID = 'oxy-author';
const VIEWER_ID = `oxy-viewer-${randomUUID()}`;
const POST_ID = '650000000000000000000042';

const { getUsersByIds, loadShownNotes } = vi.hoisted(() => ({
  getUsersByIds: vi.fn(),
  loadShownNotes: vi.fn(async () => new Map()),
}));

vi.mock('../../services/moderation/communityNotes/CommunityNotesService', () => ({
  loadShownNotes,
}));

vi.mock('../../runtime/oxyClient', () => ({
  getRuntimeOxyClient: () => ({
    getUserFollowing: vi.fn(async () => ({ following: [] })),
    getUserFollowers: vi.fn(async () => ({ followers: [] })),
    getUserById: vi.fn(),
  }),
}));

vi.mock('../../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => ({
    safety: adultSafetyFixture(),
    getUsersByIds,
    users: { lookupMany: lookupManyOf((ids: string[]) => getUsersByIds(ids)) },
    getClarityDocuments: vi.fn(async () => ({})),
    getFileDownloadUrl: (id: string) => `https://cdn.test/${id}`,
  }),
}));

vi.mock('../../utils/privacyHelpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/privacyHelpers')>()),
  getBlockedUserIds: vi.fn(async () => []),
  getRestrictedUserIds: vi.fn(async () => []),
}));

const cacheStore = new Map<string, CachedUserSummary>();
vi.mock('../../services/accounts/userSummaryCache', () => ({
  mget: vi.fn(async (ids: string[]) => {
    const hits = new Map<string, CachedUserSummary>();
    for (const id of ids) {
      const hit = cacheStore.get(id);
      if (hit) hits.set(id, hit);
    }
    return hits;
  }),
  mset: vi.fn(async (entries: Map<string, CachedUserSummary>) => {
    for (const [id, value] of entries) cacheStore.set(id, value);
  }),
}));

import { randomUUID } from 'node:crypto';

import '../helpers/mockPublicAuthors';
import { PostHydrationService } from '../../services/posts/PostHydrationService';

const note = {
  id: 'n1',
  text: 'This clip is from 2019.',
  sourceUrls: ['https://example.org/source'],
  status: 'shown' as const,
  createdAt: '2026-09-18T00:00:00.000Z',
};

function makePostRow() {
  return {
    _id: POST_ID,
    oxyUserId: AUTHOR_OXY_ID,
    authorship: [{ oxyUserId: AUTHOR_OXY_ID, role: 'owner', status: 'accepted' }],
    type: 'post',
    content: { text: 'hello world' },
    stats: { likesCount: 0, boostsCount: 0, commentsCount: 0, viewsCount: 0 },
    metadata: { createdAt: new Date('2024-01-01T00:00:00Z') },
    createdAt: new Date('2024-01-01T00:00:00Z'),
    visibility: 'public',
    hashtags: [],
    mentions: [],
  };
}

function makeClient() {
  return {
    getUserFollowing: vi.fn(async () => ({ following: [] })),
    getUserFollowers: vi.fn(async () => ({ followers: [] })),
    getBlockedUsers: vi.fn(async () => []),
    getRestrictedUsers: vi.fn(async () => []),
  };
}

describe('PostHydrationService — community notes', () => {
  let service: PostHydrationService;

  beforeEach(() => {
    cacheStore.clear();
    getUsersByIds.mockReset();
    getUsersByIds.mockResolvedValue([
      {
        id: AUTHOR_OXY_ID,
        username: 'author',
        name: { displayName: 'Author' },
        badges: [],
        verified: false,
      },
    ]);
    loadShownNotes.mockReset();
    loadShownNotes.mockResolvedValue(new Map());
    service = new PostHydrationService();
  });

  it('attaches the shown note to the post it is about', async () => {
    loadShownNotes.mockResolvedValue(new Map([[POST_ID, note]]));

    const [hydrated] = await service.hydratePosts([makePostRow()], {
      safetyRequester: { accessToken: 'test-viewer-session' },
      viewerId: VIEWER_ID,
      oxyClient: makeClient() as never,
    });

    expect(loadShownNotes).toHaveBeenCalledWith([POST_ID]);
    expect(hydrated?.communityNote).toEqual(note);
  });

  it('leaves a post without one alone', async () => {
    const [hydrated] = await service.hydratePosts([makePostRow()], {
      safetyRequester: { accessToken: 'test-viewer-session' },
      viewerId: VIEWER_ID,
      oxyClient: makeClient() as never,
    });

    expect(hydrated).toBeDefined();
    expect(hydrated?.communityNote).toBeUndefined();
  });

  it('asks about nothing when the caller just wrote the post', async () => {
    await service.hydratePosts([makePostRow()], {
      safetyRequester: { accessToken: 'test-viewer-session' },
      viewerId: VIEWER_ID,
      oxyClient: makeClient() as never,
      includeCommunityNotes: false,
    });

    expect(loadShownNotes).not.toHaveBeenCalled();
  });

  it('renders the page unchanged when the lookup answers with nothing', async () => {
    loadShownNotes.mockResolvedValue(new Map());

    const [hydrated] = await service.hydratePosts([makePostRow()], {
      safetyRequester: { accessToken: 'test-viewer-session' },
      viewerId: VIEWER_ID,
      oxyClient: makeClient() as never,
    });

    expect(hydrated?.id).toBe(POST_ID);
    expect(hydrated?.communityNote).toBeUndefined();
  });

  it('asks CrowdSource beside the author lookup, not after the whole hydration', async () => {
    // The author lookup answers only once the notes were asked for (or after a
    // second, so a regression fails instead of hanging). When the notes read
    // waited for the whole hydration, as it did, it started after the lookup.
    const order: string[] = [];
    let notesAsked: () => void = () => undefined;
    const asked = new Promise<void>((resolve) => {
      notesAsked = resolve;
    });
    loadShownNotes.mockImplementation(async () => {
      order.push('notes asked');
      notesAsked();
      return new Map([[POST_ID, note]]);
    });
    getUsersByIds.mockImplementation(async () => {
      await Promise.race([asked, new Promise((resolve) => setTimeout(resolve, 1000))]);
      order.push('authors answered');
      return [
        {
          id: AUTHOR_OXY_ID,
          username: 'author',
          name: { displayName: 'Author' },
          badges: [],
          verified: false,
        },
      ];
    });

    const [hydrated] = await service.hydratePosts([makePostRow()], {
      safetyRequester: { accessToken: 'test-viewer-session' },
      viewerId: VIEWER_ID,
      oxyClient: makeClient() as never,
    });

    expect(order).toEqual(['notes asked', 'authors answered']);
    expect(loadShownNotes).toHaveBeenCalledTimes(1);
    expect(loadShownNotes).toHaveBeenCalledWith([POST_ID]);
    expect(hydrated.communityNote).toEqual(note);
  });
});
