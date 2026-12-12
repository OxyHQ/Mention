import { adultSafetyFixture } from './helpers/adultSafety';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';

/**
 * `feed.controller.ts` wires the FeedTuner's `hideSensitive` preference from the
 * viewer's OWN stored sensitive-content opt-in (`context.showSensitiveContent`,
 * already resolved this request by `loadViewerFeedContext` from
 * `userSettings.privacy.showSensitiveContent`) — `hideSensitive: !context.showSensitiveContent`
 * — instead of the previous hardcoded `false`, which meant `filterSensitiveContent`
 * could never trigger regardless of what the viewer preferred.
 *
 * The engine (and its own unconditional `safety` pool filter) is mocked here so
 * the response can carry a sensitive post straight into `response.slices`, which
 * is the only way to observe the tuner's OWN behavior in isolation from the
 * engine-level filter that already exists for every real feed definition.
 */

const engineRun = vi.fn();
vi.mock('../mtn/feed/engine/FeedEngine', () => ({
  feedEngine: {
    run: (...args: unknown[]) => engineRun(...args),
  },
}));

vi.mock('../runtime/oxyClient', () => ({
  getRuntimeOxyClient: () => ({
    getBlockedUsers: vi.fn(async () => []),
    getRestrictedUsers: vi.fn(async () => []),
    getUserFollowing: vi.fn(async () => ({ data: [] })),
    getUserFollowers: vi.fn(async () => ({ data: [] })),
  }),
}));
vi.mock('../mtn/UserPrivacyManager', () => ({
  UserPrivacyManager: {
    loadPrivacyState: vi.fn(async () => ({
      blockedUserIds: new Set<string>(),
      mutedUserIds: new Set<string>(),
      restrictedUserIds: new Set<string>(),
      excludedUserIds: new Set<string>(),
    })),
  },
}));
vi.mock('../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => ({ safety: adultSafetyFixture() }),
  createScopedOxyClient: vi.fn((_req?: unknown): unknown => undefined),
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
    read: vi.fn(async () => null),
    readStale: vi.fn(async () => null),
    write: vi.fn(async () => undefined),
    buildKey: vi.fn(() => 'anon-key'),
    claimBuild: vi.fn(() => ({ role: 'lead' as const, settle: vi.fn() })),
  },
}));
vi.mock('../connectors/federatedProfileSync', () => ({
  federatedProfileSync: {
    syncOnProfileView: vi.fn(async () => false),
    refreshOnProfileView: vi.fn(),
  },
}));

import { closePostgres, connectPostgres, getDb } from '../db/postgres';
import { userSettings } from '../db/schema/userProfile';
import { ensureUserSettings, updateUserSettings } from '../db/userProfile/userSettingsRepository';
import { mtnFeedController } from '../mtn/controllers/feed.controller';
import { federatedProfileSync } from '../connectors/federatedProfileSync';

interface MockRes {
  statusCode: number;
  body: unknown;
  status: (c: number) => MockRes;
  json: (b: unknown) => MockRes;
}
function makeRes(): MockRes {
  const res: MockRes = {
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
  return res;
}

/** One post-per-slice `SlicedFeedResponse`-shaped payload — only the fields the tuner and `syncFlattenedItemsWithSlices` read. */
function sensitiveAndCleanResponse(): unknown {
  return {
    slices: [
      {
        _sliceKey: 'sensitive-1',
        items: [
          {
            post: { id: 'sensitive-1', user: { id: 'author1' }, metadata: { isSensitive: true } },
            isThreadParent: false,
            isThreadChild: false,
            isThreadLastChild: false,
          },
        ],
        isIncompleteThread: false,
      },
      {
        _sliceKey: 'clean-1',
        items: [
          {
            post: { id: 'clean-1', user: { id: 'author1' }, metadata: { isSensitive: false } },
            isThreadParent: false,
            isThreadChild: false,
            isThreadLastChild: false,
          },
        ],
        isIncompleteThread: false,
      },
    ],
    items: [],
    hasMore: false,
    nextCursor: undefined,
    totalCount: 2,
  };
}

const PREFIX = 'feed-sensitive-tuner';
const created: string[] = [];

/** A viewer id unique to this file: suites share one database and run in parallel. */
function viewer(name: string): string {
  const id = `${PREFIX}-${name}`;
  created.push(id);
  return id;
}

beforeAll(async () => {
  await connectPostgres();
});

afterEach(async () => {
  vi.clearAllMocks();
  while (created.length > 0) {
    const id = created.pop();
    if (id) await getDb().delete(userSettings).where(eq(userSettings.oxyUserId, id));
  }
});

afterAll(async () => {
  await closePostgres();
});

describe('MtnFeedController.getFeed → sensitive content tuner (viewer preference)', () => {
  it('hides a sensitive post for a viewer who explicitly opted OUT (showSensitiveContent: false)', async () => {
    const id = viewer('opted-out');
    await ensureUserSettings(id);
    await updateUserSettings(id, { set: { 'privacy.showSensitiveContent': false } });
    engineRun.mockResolvedValueOnce(sensitiveAndCleanResponse());

    const req = {
      accessToken: 'test-viewer-session',
      query: { descriptor: 'for_you' },
      user: { id },
    } as never;
    const res = makeRes();
    await mtnFeedController.getFeed(req, res as never);

    const body = res.body as { data: { items: Array<{ id: string }> } };
    expect(body.data.items.map((item) => item.id)).toEqual(['clean-1']);
  });

  it('shows a sensitive post for a viewer who explicitly opted IN (showSensitiveContent: true)', async () => {
    const id = viewer('opted-in');
    await ensureUserSettings(id);
    await updateUserSettings(id, { set: { 'privacy.showSensitiveContent': true } });
    engineRun.mockResolvedValueOnce(sensitiveAndCleanResponse());

    const req = {
      accessToken: 'test-viewer-session',
      query: { descriptor: 'for_you' },
      user: { id },
    } as never;
    const res = makeRes();
    await mtnFeedController.getFeed(req, res as never);

    const body = res.body as { data: { items: Array<{ id: string }> } };
    expect(body.data.items.map((item) => item.id).sort()).toEqual(['clean-1', 'sensitive-1']);
  });

  it('fails CLOSED (hides sensitive content) for a viewer who never set the preference — no settings row at all', async () => {
    const id = viewer('never-onboarded');
    // Deliberately no `ensureUserSettings` / `updateUserSettings` call: this
    // viewer has no row, matching an account that has never opened settings.
    engineRun.mockResolvedValueOnce(sensitiveAndCleanResponse());

    const req = {
      accessToken: 'test-viewer-session',
      query: { descriptor: 'for_you' },
      user: { id },
    } as never;
    const res = makeRes();
    await mtnFeedController.getFeed(req, res as never);

    const body = res.body as { data: { items: Array<{ id: string }> } };
    expect(body.data.items.map((item) => item.id)).toEqual(['clean-1']);
  });

  it('fails CLOSED when the settings lookup errors', async () => {
    const id = viewer('load-error');
    await ensureUserSettings(id);
    await updateUserSettings(id, { set: { 'privacy.showSensitiveContent': true } });

    // Simulate the settings read failing mid-request (e.g. a transient DB error)
    // by closing the pool the controller's own `loadFeedPreferences` call will hit,
    // then reconnecting afterward so the rest of the suite is unaffected.
    await closePostgres();
    engineRun.mockResolvedValueOnce(sensitiveAndCleanResponse());

    const req = {
      accessToken: 'test-viewer-session',
      query: { descriptor: 'for_you' },
      user: { id },
    } as never;
    const res = makeRes();
    try {
      await mtnFeedController.getFeed(req, res as never);
    } finally {
      await connectPostgres();
    }

    const body = res.body as { data: { items: Array<{ id: string }> } };
    expect(body.data.items.map((item) => item.id)).toEqual(['clean-1']);
  });

  it('fails CLOSED for an anonymous request (no authenticated viewer at all)', async () => {
    engineRun.mockResolvedValueOnce(sensitiveAndCleanResponse());

    const req = { query: { descriptor: 'for_you' }, user: undefined } as never;
    const res = makeRes();
    await mtnFeedController.getFeed(req, res as never);

    const body = res.body as { data: { items: Array<{ id: string }> } };
    expect(body.data.items.map((item) => item.id)).toEqual(['clean-1']);
  });
});

/** A boost and a quote whose own flags are clean and whose embedded post is flagged. */
function embeddingPosts(): Array<Record<string, unknown>> {
  const clean = { user: { id: 'author1' }, metadata: { isSensitive: false } };
  const flagged = { id: 'original', metadata: { isSensitive: true } };
  return [
    { ...clean, id: 'boost-of-sensitive', repost: { originalPost: flagged } },
    { ...clean, id: 'quote-of-sensitive', quotedPost: flagged, originalPost: flagged },
    { ...clean, id: 'clean-1' },
  ];
}

describe('MtnFeedController.getFeed → a sensitive post embedded in another', () => {
  async function anonymousIds(response: unknown): Promise<string[]> {
    engineRun.mockResolvedValueOnce(response);
    const req = { query: { descriptor: 'for_you' }, user: undefined } as never;
    const res = makeRes();
    await mtnFeedController.getFeed(req, res as never);
    return (res.body as { data: { items: Array<{ id: string }> } }).data.items.map((p) => p.id);
  }

  it('drops a boost and a quote of a sensitive post from a sliced page', async () => {
    const slices = embeddingPosts().map((post) => ({
      _sliceKey: post.id,
      items: [{ post, isThreadParent: false, isThreadChild: false, isThreadLastChild: false }],
      isIncompleteThread: false,
    }));

    expect(await anonymousIds({ slices, items: [], hasMore: false, totalCount: 3 })).toEqual([
      'clean-1',
    ]);
  });

  it('gates a FLAT page too, which has no slices for the tuners to see', async () => {
    const items = [
      ...embeddingPosts(),
      { id: 'sensitive-1', user: { id: 'author1' }, metadata: { isSensitive: true } },
    ];

    expect(await anonymousIds({ slices: [], items, hasMore: false, totalCount: 4 })).toEqual([
      'clean-1',
    ]);
  });
});

describe('MtnFeedController.getFeed → the viewer’s own posts', () => {
  const flagged = { id: 'original', user: { id: 'author1' }, metadata: { isSensitive: true } };
  function ownAndTheirs(me: string) {
    const mine = { user: { id: me }, metadata: { isSensitive: false } };
    return [
      { id: 'my-sensitive', user: { id: me }, metadata: { isSensitive: true } },
      { ...mine, id: 'my-boost', repost: { originalPost: flagged } },
      { ...mine, id: 'my-quote', quotedPost: flagged },
      { ...flagged, id: 'their-sensitive' },
    ];
  }

  // On a timeline: a profile's tab sends a signed-in adult every sensitive post flagged (profileTabFeedRules.test.ts).
  async function idsFor(
    me: string,
    response: unknown,
    descriptor = 'following',
  ): Promise<string[]> {
    engineRun.mockResolvedValueOnce(response);
    const req = {
      accessToken: 'test-viewer-session',
      query: { descriptor },
      user: { id: me },
    } as never;
    const res = makeRes();
    await mtnFeedController.getFeed(req, res as never);
    return (res.body as { data: { items: Array<{ id: string }> } }).data.items.map((p) => p.id);
  }

  it('keeps them on a sliced page without the opt-in', async () => {
    const me = viewer('own-sliced');
    const slices = ownAndTheirs(me).map((post) => ({
      _sliceKey: post.id,
      items: [{ post, isThreadParent: false, isThreadChild: false, isThreadLastChild: false }],
      isIncompleteThread: false,
    }));

    expect(await idsFor(me, { slices, items: [], hasMore: false, totalCount: 4 })).toEqual([
      'my-sensitive',
      'my-boost',
      'my-quote',
    ]);
  });

  it('keeps them on a flat page, such as their bookmarks', async () => {
    const me = viewer('own-flat');

    expect(
      await idsFor(
        me,
        { slices: [], items: ownAndTheirs(me), hasMore: false, totalCount: 4 },
        'saved',
      ),
    ).toEqual(['my-sensitive', 'my-boost', 'my-quote']);
  });
});

describe('MtnFeedController.getFeed → a first page the gate empties', () => {
  it('is not reported as a profile nobody has imported', async () => {
    vi.mocked(federatedProfileSync.syncOnProfileView).mockResolvedValue(true);
    engineRun.mockResolvedValueOnce({
      slices: [],
      items: [{ id: 'only', user: { id: 'author1' }, metadata: { isSensitive: true } }],
      hasMore: true,
      nextCursor: 'next',
      totalCount: 1,
    });
    const req = { query: { descriptor: 'author|author1' }, user: undefined } as never;
    const res = makeRes();
    await mtnFeedController.getFeed(req, res as never);

    const { data } = res.body as {
      data: { items: unknown[]; pending?: boolean; hasMore: boolean; nextCursor?: string };
    };
    expect(data.items).toEqual([]);
    expect(data).toMatchObject({ hasMore: true, nextCursor: 'next' });
    expect(data.pending).toBeUndefined();
    expect(federatedProfileSync.syncOnProfileView).not.toHaveBeenCalled();
    expect(federatedProfileSync.refreshOnProfileView).toHaveBeenCalled();
  });
});
