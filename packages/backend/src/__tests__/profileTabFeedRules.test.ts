import { adultSafetyFixture } from './helpers/adultSafety';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A profile's own tabs (`author|<id>|<filter>`, a lane's `lane|<id>`) are a list the viewer opened on purpose, so they follow X's rule:
 * the viewer's mutes, muted words and muted lanes thin their timelines, search and notifications, never a profile. A block still removes
 * the blocked account's posts, and a signed-in adult is sent a sensitive post flagged, for the app's cover, while signed out and for a
 * protected minor it stays withheld. A timeline (`following`) is the contrast: every one of those rules still applies there.
 *
 * The engine and the privacy loader are mocked; the tuner pipeline is the real one, so a muted word is matched as it is in production.
 */

const engineRun = vi.fn(
  async (_definition?: unknown, _context?: Record<string, unknown>): Promise<unknown> => ({
    slices: [],
    items: [],
    hasMore: false,
    totalCount: 0,
  }),
);
vi.mock('../mtn/feed/engine/FeedEngine', () => ({
  feedEngine: { run: (...a: unknown[]) => engineRun(...(a as [])) },
}));

vi.mock('../runtime/oxyClient', () => ({
  getRuntimeOxyClient: () => ({
    getBlockedUsers: vi.fn(async () => []),
    getRestrictedUsers: vi.fn(async () => []),
    getUserFollowing: vi.fn(async () => ({ data: [] })),
    getUserFollowers: vi.fn(async () => ({ data: [] })),
    getMutualUserIds: vi.fn(async () => []),
  }),
}));

const MUTED = 'mutedAuthor';
const BLOCKED = 'blockedAuthor';
const AUTHOR = 'profileAuthor';

const privacy = vi.hoisted(() => ({
  loadPrivacyState: vi.fn(async () => ({
    blockedUserIds: new Set<string>(['blockedAuthor']),
    mutedUserIds: new Set<string>(['mutedAuthor']),
    restrictedUserIds: new Set<string>(),
    excludedUserIds: new Set<string>(['blockedAuthor', 'mutedAuthor']),
  })),
}));
vi.mock('../mtn/UserPrivacyManager', async (importOriginal) => {
  const { UserPrivacyManager } = await importOriginal<typeof import('../mtn/UserPrivacyManager')>();
  return {
    UserPrivacyManager: {
      loadPrivacyState: privacy.loadPrivacyState,
      excludesPost: UserPrivacyManager.excludesPost,
    },
  };
});

vi.mock('../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => ({ safety: adultSafetyFixture() }),
  createScopedOxyClient: vi.fn((_req?: unknown): unknown => ({
    getBlockedUsers: vi.fn(async () => []),
    getRestrictedUsers: vi.fn(async () => []),
    getUserFollowing: vi.fn(async () => []),
    getUserFollowers: vi.fn(async () => []),
    follows: {
      following: vi.fn(async () => ({ data: [] })),
      followers: vi.fn(async () => ({ data: [] })),
    },
  })),
}));
vi.mock('../services/accounts/ListSubscriptionService', () => ({
  listSubscriptionService: { getSubscribedListMemberIds: vi.fn(async () => []) },
}));
vi.mock('../services/feed/laneVisibility', () => ({
  ownerHasProfileAffectingLane: vi.fn(async () => false),
}));
vi.mock('../services/feed/UserPreferenceService', () => ({
  userPreferenceService: {
    getUserBehavior: vi.fn(async () => undefined),
    getTopRegion: vi.fn(() => undefined),
  },
}));
vi.mock('../services/feed/anonFeedCache', () => ({
  anonFeedCache: {
    read: vi.fn(async (): Promise<unknown> => null),
    readStale: vi.fn(async (): Promise<unknown> => null),
    write: vi.fn(async (): Promise<void> => undefined),
    buildKey: vi.fn((): string => 'anon-key'),
    claimBuild: vi.fn(() => ({ role: 'lead' as const, settle: vi.fn() })),
  },
}));
vi.mock('../connectors/federatedProfileSync', () => ({
  federatedProfileSync: {
    syncOnProfileView: vi.fn(async () => false),
    refreshOnProfileView: vi.fn(),
  },
}));
// The viewer muted the word "faircoin" everywhere, and a lane.
vi.mock('../services/moderation/safety/viewerSafety', () => ({
  loadMuteWords: vi.fn(async () => [
    { value: 'faircoin', targets: ['content'], actorTarget: 'all' },
  ]),
  loadShowSensitiveContent: vi.fn(async () => false),
  loadMutedLaneIds: vi.fn(async () => ['muted-lane']),
}));

import {
  excludedAuthorsFor,
  isProfileTabFeed,
  mtnFeedController,
} from '../mtn/controllers/feed.controller';

interface MockRes {
  statusCode: number;
  body: unknown;
  status: (c: number) => MockRes;
  json: (b: unknown) => MockRes;
}
function makeRes(): MockRes {
  return {
    statusCode: 200,
    body: undefined,
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(b) {
      this.body = b;
      return this;
    },
  };
}

function post(
  id: string,
  authorId: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return { id, user: { id: authorId }, content: { text: id }, metadata: {}, ...extra };
}

/** A page of one-post slices, its flat mirror beside it, as the engine answers a profile's tab. */
function page(posts: Array<Record<string, unknown>>): unknown {
  return {
    slices: posts.map((p) => ({
      _sliceKey: p.id,
      items: [{ post: p, isThreadParent: false, isThreadChild: false, isThreadLastChild: false }],
      isIncompleteThread: false,
    })),
    items: posts,
    hasMore: false,
    totalCount: posts.length,
  };
}

/** A post by the muted account, one carrying the muted word, a sensitive one, one by the blocked account (a repost on the tab), a plain one. */
function profilePage(): unknown {
  return page([
    post('by-muted', MUTED),
    post('muted-word', AUTHOR, { content: { text: 'FairCoin checks the chain' } }),
    post('sensitive', AUTHOR, { metadata: { isSensitive: true } }),
    post('by-blocked', BLOCKED),
    post('plain', AUTHOR),
  ]);
}

async function idsFor(descriptor: string, user?: Record<string, unknown>): Promise<string[]> {
  engineRun.mockResolvedValueOnce(profilePage());
  const req = (
    user
      ? {
          query: { descriptor },
          user,
          headers: { authorization: 'Bearer viewer-token' },
          accessToken: 'viewer-token',
        }
      : { query: { descriptor }, user: undefined }
  ) as never;
  const res = makeRes();
  await mtnFeedController.getFeed(req, res as never);
  const body = res.body as { success: boolean; data: { items: Array<{ id: string }> } };
  expect(body.success).toBe(true);
  return body.data.items.map((item) => item.id);
}

const ADULT = { id: 'viewer1' };

beforeEach(() => {
  engineRun.mockClear();
});

describe('a profile’s tab', () => {
  it('keeps the posts of an account the viewer muted, and those carrying a muted word', async () => {
    expect(await idsFor(`author|${AUTHOR}|posts`, ADULT)).toEqual([
      'by-muted',
      'muted-word',
      'sensitive',
      'plain',
    ]);
  });

  it('applies the same rule to every tab of the profile and to a lane’s tab', async () => {
    for (const descriptor of [
      `author|${AUTHOR}|replies`,
      `author|${AUTHOR}|reposts`,
      `author|${AUTHOR}`,
      'lane|lane1',
    ]) {
      expect(await idsFor(descriptor, ADULT)).toEqual([
        'by-muted',
        'muted-word',
        'sensitive',
        'plain',
      ]);
    }
  });

  it('still removes the account the viewer blocked', async () => {
    expect(await idsFor(`author|${AUTHOR}|posts`, ADULT)).not.toContain('by-blocked');
  });

  it('withholds a sensitive post signed out and from a protected minor', async () => {
    expect(await idsFor(`author|${AUTHOR}|posts`)).not.toContain('sensitive');
    expect(
      await idsFor(`author|${AUTHOR}|posts`, { id: 'viewer1', ageBand: 'teen' }),
    ).not.toContain('sensitive');
  });

  it('hands the engine the blocked accounts only, and no muted lane', async () => {
    await idsFor(`author|${AUTHOR}|posts`, ADULT);
    const context = engineRun.mock.calls[0]?.[1] as {
      excludedAuthorIds?: string[];
      mutedLaneIds?: string[];
    };
    expect(context.excludedAuthorIds).toEqual([BLOCKED]);
    expect(context.mutedLaneIds).toEqual([]);
  });
});

describe('a timeline', () => {
  it('still applies the viewer’s mutes, muted words and sensitive-content choice', async () => {
    expect(await idsFor('following', ADULT)).toEqual(['plain']);
  });
});

describe('isProfileTabFeed / excludedAuthorsFor', () => {
  it('names the profile’s tabs and nothing else', () => {
    expect(isProfileTabFeed(`author|${AUTHOR}|posts`)).toBe(true);
    expect(isProfileTabFeed('lane|lane1')).toBe(true);
    for (const descriptor of [
      'following',
      'for_you',
      'explore',
      'hashtag|fair',
      'list|l1',
      'saved',
    ]) {
      expect(isProfileTabFeed(descriptor)).toBe(false);
    }
  });

  it('excludes the blocked on a profile and the blocked and muted elsewhere', () => {
    const state = {
      blockedUserIds: new Set([BLOCKED]),
      excludedUserIds: new Set([BLOCKED, MUTED]),
    };
    expect([...excludedAuthorsFor(`author|${AUTHOR}|posts`, state)]).toEqual([BLOCKED]);
    expect([...excludedAuthorsFor('following', state)].sort()).toEqual([BLOCKED, MUTED].sort());
  });
});
