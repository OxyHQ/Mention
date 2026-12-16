import { lookupManyOf } from '../helpers/oxyLookup';
// Community notes are a separate network boundary; this file is about who may be served a post.
vi.mock('../../services/moderation/crowdSourceClient', () => ({
  getCrowdSourceClient: () => ({ communityNotes: { shown: async () => [] } }),
}));
import { adultSafetyFixture } from '../helpers/adultSafety';
/**
 * A post a `geo_restrict` directive withholds in a country is refused to EVERY reader there (its
 * owner included), by hydration (so every feed and list that hydrates drops it) and by the access
 * check the single-post endpoints use, and to nobody else: another country, an unproven country
 * and a lifted restriction all serve it.
 *
 * Real rows and a real hydration; only Oxy (identity, safety) is faked, as in the statement-budget
 * suite this scaffolding follows.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';

const { getUsersByIds } = vi.hoisted(() => ({ getUsersByIds: vi.fn() }));

vi.mock('../../runtime/oxyClient', () => ({
  getRuntimeOxyClient: () => ({
    users: { get: vi.fn() },
    follows: { following: vi.fn(async () => []), followers: vi.fn(async () => []) },
  }),
}));
vi.mock('../../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => ({
    safety: adultSafetyFixture(),
    users: {
      getMany: getUsersByIds,
      lookupMany: lookupManyOf((ids: string[]) => getUsersByIds(ids)),
    },
    assets: { publicUrl: (id: string) => `https://cdn.test/${id}` },
    getClarityDocuments: vi.fn(async () => ({})),
  }),
}));
vi.mock('../../utils/privacyHelpers', () => ({
  getBlockedUserIds: vi.fn(async () => []),
  getRestrictedUserIds: vi.fn(async () => []),
  extractFollowingIds: vi.fn(() => []),
  extractFollowersIds: vi.fn(() => []),
}));

import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import {
  appliedModerationDirectives,
  postGeoRestrictions,
} from '../../db/schema/moderationDirectives';
import { PostHydrationService } from '../../services/posts/PostHydrationService';
import { clearPostScope, postScope, seedPost } from '../helpers/postFixtures';

const scope = postScope('post-geo-gate');
const OWNER = scope.user('owner');
const READER = scope.user('reader');
const directiveIds: string[] = [];

/** A `geo_restrict` directive in force on the post, as the poller leaves it. */
async function restrictIn(postId: string, countries: string[]): Promise<string> {
  const id = `${scope.name}-${directiveIds.length}`;
  directiveIds.push(id);
  await getDb().insert(appliedModerationDirectives).values({
    id,
    action: 'geo_restrict',
    entityType: 'post',
    entityId: postId,
    outcome: 'applied',
  });
  await getDb().insert(postGeoRestrictions).values({ postId, countries, directiveId: id });
  return id;
}

function oxyClient() {
  return {
    users: {
      getMany: getUsersByIds,
      lookupMany: lookupManyOf((ids: string[]) => getUsersByIds(ids)),
      me: async () => ({ id: READER }),
    },
    getClarityDocuments: vi.fn(async () => ({})),
    assets: { publicUrl: (id: string) => `https://cdn.test/${id}` },
  } as never;
}

/** The posts a reader in `country` (undefined: no proven country) is shown. */
async function shownTo(viewerId: string, country: string | undefined, posts: object[]) {
  const hydrated = await new PostHydrationService().hydratePosts(posts, {
    safetyRequester: { accessToken: 'test-viewer-session' },
    viewerId,
    maxDepth: 0,
    oxyClient: oxyClient(),
    ...(country ? { catalogReader: { country } } : {}),
  });
  return hydrated.map((post) => post.id);
}

beforeAll(async () => {
  await connectPostgres();
  getUsersByIds.mockImplementation(async (ids: string[]) =>
    ids.map((id) => ({ id, username: id, name: { displayName: id }, badges: [], verified: false })),
  );
});

afterEach(async () => {
  await clearPostScope(scope);
  if (directiveIds.length)
    await getDb()
      .delete(appliedModerationDirectives)
      .where(inArray(appliedModerationDirectives.id, directiveIds.splice(0)));
});

afterAll(async () => {
  await closePostgres();
});

describe('the geo gate', () => {
  it('withholds a restricted post from everyone in its countries, owner included, and from nobody else', async () => {
    const restricted = await seedPost(scope, { oxyUserId: OWNER });
    const other = await seedPost(scope, { oxyUserId: OWNER });
    const directiveId = await restrictIn(restricted.id, ['DE']);
    const batch = [restricted, other];

    // DE: the restricted one is gone from a batch that keeps the other, for a reader and for the owner.
    expect(await shownTo(READER, 'DE', batch)).toEqual([other.id]);
    expect(await shownTo(OWNER, 'DE', batch)).toEqual([other.id]);
    // The single-post access check refuses it like a post that is not there.
    const service = new PostHydrationService();
    const access = (viewerId: string, country: string | undefined) =>
      service.canViewerReadPostId(restricted.id, viewerId, {
        safetyRequester: { accessToken: 'test-viewer-session' },
        oxyClient: oxyClient(),
        ...(country ? { catalogReader: { country } } : {}),
      });
    expect(await access(READER, 'DE')).toBe(false);
    expect(await access(OWNER, 'DE')).toBe(false);

    // Elsewhere, and where the country is not proven, it is served: a restriction is territorial.
    expect(await shownTo(READER, 'FR', batch)).toHaveLength(2);
    expect(await shownTo(READER, undefined, batch)).toHaveLength(2);
    expect(await access(READER, 'FR')).toBe(true);
    expect(await access(READER, undefined)).toBe(true);

    // Lifted (the directive's restore): served in DE again.
    await getDb()
      .update(postGeoRestrictions)
      .set({ liftedAt: new Date() })
      .where(eq(postGeoRestrictions.directiveId, directiveId));
    expect(await shownTo(READER, 'DE', batch)).toHaveLength(2);
    expect(await access(OWNER, 'DE')).toBe(true);
  });
});
