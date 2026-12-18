import { lookupManyOf } from '../helpers/oxyLookup';
// This domain fixture already replaces Oxy identity. Community notes are a
// separate network boundary; the workload transport has its own real HTTP gate.
vi.mock('../../services/moderation/crowdSourceClient', () => ({
  getCrowdSourceClient: () => ({ communityNotes: { shown: async () => [] } }),
}));
import { adultSafetyFixture } from '../helpers/adultSafety';
/**
 * What ONE hydration costs the database, measured rather than reasoned about.
 *
 * `db/queryMetrics.ts` times every statement and labels it by primary table, so
 * a hydration's round trips can be counted by table from the metrics registry.
 * That is the only way to state the thing this file is about: hydration is a
 * batched fan-out of a dozen `buildXMap` helpers, and a duplicate read inside it
 * is invisible in the response, invisible in wall clock at forty seeded rows,
 * and invisible to every other test in the suite.
 *
 * Three specific things are pinned.
 *
 * **`user_settings` is read exactly ONCE.** It used to be read twice: the post
 * authors' privacy columns near the top of `buildViewerContext`, and the
 * VIEWER's own four counter flags a few hundred lines below. The second read is
 * gone — nothing consumed its result, and the flags belong to a post's AUTHOR
 * (see `engagementCountPrivacy.ts`), so a viewer-side copy of them could not
 * have been correct if anything had. This assertion is what stops it coming
 * back, because re-adding it breaks no behaviour.
 *
 * **Viewer interactions share one statement.** The same batch returns the
 * viewer's likes, bookmarks and reposts.
 *
 * **The total, for the coldest case.** Every summary here is a cache MISS (the
 * user-summary cache is a per-test map, cleared immediately before the measured
 * call), which is the shape the efficiency programme measured and the ceiling a
 * warm request stays under. It is a BUDGET, not a law of nature: a genuinely
 * new read on this path should change the number here in the same commit, with
 * the breakdown below saying what it is and why it belongs.
 *
 * The rows are real — a real `posts` row, real `user_settings` rows, a real
 * pool. A mocked repository answers whatever it was told to and would count a
 * query that never happened.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CachedUserSummary } from '../../services/accounts/userSummaryCache';

const { getUsersByIds, cacheStore } = vi.hoisted(() => ({
  getUsersByIds: vi.fn(),
  cacheStore: new Map<string, CachedUserSummary>(),
}));

// Oxy owns identity and is a remote service, so it stays mocked. Everything
// Mention stores is real.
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

/**
 * A per-test user-summary cache, so "cold" is a state this file CHOOSES rather
 * than one it inherits from whether the shared Redis mock happens to be ready.
 * The count below is the cold one; clearing it before the measured call is what
 * makes the two starter-pack fills real.
 */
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

import { eq, inArray } from 'drizzle-orm';
import { PostType } from '@mention/shared-types';
import { config } from '../../config';
import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { bookmarks, likes } from '../../db/schema/engagement';
import { userSettings, federatedActors } from '../../db/schema';
import { clearPostScope, postScope, seedPost, seedPosts } from '../helpers/postFixtures';
import { PostHydrationService } from '../../services/posts/PostHydrationService';
import { metrics } from '../../utils/metrics';
import { captureHydrationRevisions } from '../../services/posts/hydrationRevisions';
import { revalidateAnonymousFeed } from '../../services/feed/revalidateAnonymousFeed';

const scope = postScope('statement-budget');
const AUTHOR_ID = scope.user('author');
const VIEWER_ID = scope.user('viewer');

/**
 * Statements the instrumentation timed, by primary table.
 *
 * Read from the registry's recorded series rather than a private field: the
 * count of `db_query_duration_ms` IS the number of statements observed under
 * those labels, and it is the same series production publishes.
 */
async function statementsByTable(): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (const { labels, count } of metrics.getSeries('db_query_duration_ms')) {
    counts.set(labels.table, (counts.get(labels.table) ?? 0) + count);
  }
  return counts;
}

/**
 * Instrumentation is OFF by default under test (a slow-query `warn` must not
 * decide whether a suite is green), and the client is patched ONCE at connect
 * time — so the flag has to be set before `connectPostgres()`, not inside a
 * case. Flipping it afterwards leaves an unpatched pool and a green test
 * measuring nothing.
 */
let previousInstrumentationSetting = false;

beforeAll(async () => {
  previousInstrumentationSetting = config.postgres.queryMetricsEnabled;
  config.postgres.queryMetricsEnabled = true;
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
  config.postgres.queryMetricsEnabled = previousInstrumentationSetting;
});

beforeEach(async () => {
  cacheStore.clear();
  getUsersByIds.mockReset();
  getUsersByIds.mockImplementation(async (ids: string[]) =>
    ids.map((id) => ({ id, username: id, name: { displayName: id }, badges: [], verified: false })),
  );
  await getDb()
    .insert(userSettings)
    .values({ oxyUserId: AUTHOR_ID, privacyProfileVisibility: 'public' })
    .onConflictDoUpdate({
      target: userSettings.oxyUserId,
      set: { privacyProfileVisibility: 'public', privacyHideLikeCounts: false },
    });
});

afterEach(async () => {
  await clearPostScope(scope);
  await getDb()
    .delete(userSettings)
    .where(inArray(userSettings.oxyUserId, [AUTHOR_ID, VIEWER_ID]));
});

function hydrate(posts: object[]) {
  return new PostHydrationService().hydratePosts(posts, {
    safetyRequester: { accessToken: 'test-viewer-session' },
    viewerId: VIEWER_ID,
    maxDepth: 2,
    oxyClient: {
      users: {
        getMany: getUsersByIds,
        lookupMany: lookupManyOf((ids: string[]) => getUsersByIds(ids)),
        me: async () => ({ id: VIEWER_ID }),
      },
      getClarityDocuments: vi.fn(async () => ({})),
      assets: { publicUrl: (id: string) => `https://cdn.test/${id}` },
    } as never,
  });
}

describe('one hydration reads user_settings once', () => {
  it('reads it ONCE for a viewer who is not the author', async () => {
    const post = await seedPost(scope, { oxyUserId: AUTHOR_ID });

    metrics.reset();
    const result = await hydrate([post]);

    expect(result).toHaveLength(1);
    expect((await statementsByTable()).get('user_settings')).toBe(1);
  });

  it('reads it ONCE when the viewer IS the author', async () => {
    const post = await seedPost(scope, { oxyUserId: VIEWER_ID });

    metrics.reset();
    const result = await hydrate([post]);

    expect(result).toHaveLength(1);
    expect((await statementsByTable()).get('user_settings')).toBe(1);
  });

  it('still hides an author-hidden like count from that ONE read', async () => {
    // The half of the read that survives has to keep working: an author who
    // hides like counts hides them from everyone, and this is where the DTO
    // learns that.
    await getDb()
      .update(userSettings)
      .set({ privacyHideLikeCounts: true })
      .where(eq(userSettings.oxyUserId, AUTHOR_ID));
    const post = await seedPost(scope, { oxyUserId: AUTHOR_ID });

    metrics.reset();
    const [hydrated] = await hydrate([post]);

    expect(hydrated?.engagement?.likes).toBeNull();
    expect((await statementsByTable()).get('user_settings')).toBe(1);
  });

  it('still withholds a private-profile author’s post from that ONE read', async () => {
    // The other half: profile visibility is a separate setting from the post's,
    // and dropping the post is the only thing enforcing it here.
    await getDb()
      .update(userSettings)
      .set({ privacyProfileVisibility: 'private' })
      .where(eq(userSettings.oxyUserId, AUTHOR_ID));
    const post = await seedPost(scope, { oxyUserId: AUTHOR_ID });

    metrics.reset();
    const result = await hydrate([post]);

    expect(result).toHaveLength(0);
    expect((await statementsByTable()).get('user_settings')).toBe(1);
  });
});

describe('the statement budget for one cold hydration', () => {
  it('costs seven round trips for one post, and the same for twenty', async () => {
    /**
     * The budget, and what each entry is. Change a number here only together
     * with the read that moved it.
     *
     *  `post_safety_assessments` 1 — current revision safety evidence for the complete batch.
     *  `user_settings`        1 — author privacy + profile visibility, batched.
     *  `likes`                1 — viewer interactions, including saves and reposts.
     *  `post_recent_repliers` 1 — the replier-avatar projection.
     *  `starter_pack_members` 1 — the curation aggregation, once per cache-FILL
     *                             of the graph's authors. The viewer's account
     *                             languages are read from their Oxy owner
     *                             profile, not through this cache.
     *  `post_imports`         1 — import provenance ("Originally posted on
     *                             Mastodon") and an imported post's CW label,
     *                             by primary key over the batch. Native posts
     *                             only: a page of federated posts skips it.
     *  `post_boost_ads`       1 — which posts of the batch a Boost is funding,
     *                             and the money behind them: the paid
     *                             disclosure every reader must get.
     *
     * Each read covers the whole batch, which is why twenty posts cost what
     * one does.
     */
    const expected = new Map([
      ['user_settings', 1],
      ['post_safety_assessments', 1],
      ['likes', 1],
      ['post_recent_repliers', 1],
      ['starter_pack_members', 1],
      ['post_imports', 1],
      ['post_boost_ads', 1],
    ]);

    const one = await seedPost(scope, { oxyUserId: AUTHOR_ID });
    metrics.reset();
    await hydrate([one]);
    expect(await statementsByTable()).toEqual(expected);

    // `post_equivalence_members` is DELIBERATELY absent above. A cross-post
    // cluster only ever holds federated variants, so a batch of native posts
    // cannot contain a member and hydration skips the read entirely rather than
    // paying a statement that can only answer "no". The federated case is pinned
    // separately below — without that, this absence would be indistinguishable
    // from the provenance read having quietly stopped happening at all.
    cacheStore.clear();
    const federated = await seedPost(scope, {
      oxyUserId: AUTHOR_ID,
      federation: {
        activityId: `https://threads.net/ap/users/1/statuses/${Date.now()}`,
        actorUri: 'https://threads.net/ap/users/1/',
      },
    });
    metrics.reset();
    await hydrate([federated]);
    expect((await statementsByTable()).get('post_equivalence_members')).toBe(1);
    // ...and the mirror image: an imported post is a NATIVE post, so a batch of
    // federated posts cannot hold one and does not ask.
    expect((await statementsByTable()).get('post_imports')).toBeUndefined();

    cacheStore.clear();
    const many = await seedPosts(scope, Array(20).fill({ oxyUserId: AUTHOR_ID }));
    metrics.reset();
    const hydratedMany = await hydrate(many);

    expect(hydratedMany).toHaveLength(20);
    expect(await statementsByTable()).toEqual(expected);
  });

  it('keeps overlapping viewer flags and filters out interactions from other viewers', async () => {
    const [liked, untouched] = await seedPosts(scope, [{}, {}]);
    await getDb()
      .insert(likes)
      .values([
        { postId: liked.id, userId: VIEWER_ID },
        { postId: untouched.id, userId: AUTHOR_ID },
      ]);
    await getDb()
      .insert(bookmarks)
      .values([
        { postId: liked.id, userId: VIEWER_ID },
        { postId: untouched.id, userId: AUTHOR_ID },
      ]);
    await seedPosts(scope, [
      { oxyUserId: VIEWER_ID, type: PostType.REPOST, boostOf: liked.id, content: { variants: [] } },
      { type: PostType.REPOST, boostOf: untouched.id, content: { variants: [] } },
    ]);

    const hydrated = await hydrate([liked, untouched]);
    expect(hydrated.map(({ viewerState }) => viewerState)).toMatchObject([
      { isLiked: true, isDownvoted: false, isSaved: true, isReposted: true, isBoosted: true },
      { isLiked: false, isDownvoted: false, isSaved: false, isReposted: false, isBoosted: false },
    ]);
  });
});

describe('the statement budget for an anonymous feed cache hit', () => {
  it('checks private authors reached through quotes before building and reusing a public page', async () => {
    await getDb()
      .insert(userSettings)
      .values({ oxyUserId: VIEWER_ID, privacyProfileVisibility: 'private' });
    const original = await seedPost(scope, { oxyUserId: VIEWER_ID });
    const quote = await seedPost(scope, {
      oxyUserId: AUTHOR_ID,
      type: PostType.QUOTE,
      quoteOf: original.id,
    });
    metrics.reset();
    const built = await captureHydrationRevisions(() =>
      new PostHydrationService().hydratePosts([quote], {
        safetyRequester: { accessToken: null },
        maxDepth: 0,
      }),
    );
    expect(built.result).toHaveLength(1);
    expect(built.result[0].quotedPost).toBeFalsy();
    expect(built.result[0].originalPost).toBeFalsy();
    expect(built.result[0].quotedPostUnavailable).toBe(true);
    const statements = await statementsByTable();
    expect(statements.get('user_settings')).toBe(1);
    expect(statements.get('federated_actors')).toBe(1);
    const page = { items: built.result, totalCount: 1, hasMore: false };
    expect(await revalidateAnonymousFeed({ ...built, page })).toBe(page);
  });

  it('honors a new origin sign-in requirement on an already cached quote and its replacement', async () => {
    const original = await seedPost(scope, { oxyUserId: VIEWER_ID });
    const quote = await seedPost(scope, {
      oxyUserId: AUTHOR_ID,
      type: PostType.QUOTE,
      quoteOf: original.id,
    });
    const load = () =>
      new PostHydrationService().hydratePosts([quote], {
        safetyRequester: { accessToken: null },
        maxDepth: 0,
      });
    const built = await captureHydrationRevisions(load);
    expect(built.result[0].quotedPost?.id).toBe(original.id);
    const page = { items: built.result, totalCount: 1, hasMore: false };
    const domain = scope.name + '.remote.example';
    const uri = 'https://' + domain + '/users/hidden';
    await getDb()
      .insert(federatedActors)
      .values({
        uri,
        username: 'hidden',
        domain,
        acct: 'hidden@' + domain,
        networkAcct: 'hidden@' + domain,
        oxyUserId: VIEWER_ID,
        requiresSignIn: true,
        lastFetchedAt: new Date(),
      });
    try {
      const current = await revalidateAnonymousFeed({ ...built, page });
      expect(current.items).toHaveLength(1);
      expect(current.items[0].quotedPostUnavailable).toBe(true);
      expect(current.items[0].originalPost).toBeFalsy();
      expect((await load())[0].quotedPostUnavailable).toBe(true);
    } finally {
      await getDb().delete(federatedActors).where(eq(federatedActors.uri, uri));
    }
  });

  it('re-authorizes an unchanged page from current records without hydrating it again', async () => {
    /**
     * A hit loads the current records of the page's graph (posts, and its ten
     * child tables in ONE statement — `readPostChildTables`, once for the whole
     * graph), the authors' privacy settings and
     * the safety evidence, and asks Oxy for current decisions. A signed-out read
     * also asks `federated_actors` once whether an author hides from signed-out
     * readers at their origin (Bluesky's `!no-unauthenticated`). It does NOT run
     * the hydration pipeline: no `post_recent_repliers`, `starter_pack_members`,
     * `post_imports` and no second or third `posts` level.
     */
    const parent = await seedPost(scope, { oxyUserId: VIEWER_ID });
    const reply = await seedPost(scope, { oxyUserId: AUTHOR_ID, parentPostId: parent.id });
    const built = await captureHydrationRevisions(() =>
      new PostHydrationService().hydratePosts([reply], {
        safetyRequester: { accessToken: null },
        maxDepth: 2,
      }),
    );
    const page = { items: built.result, totalCount: built.result.length, hasMore: false };
    expect(page.items).toHaveLength(1);

    metrics.reset();
    const served = await revalidateAnonymousFeed({ ...built, page });

    expect(served).toBe(page);
    const statements = await statementsByTable();
    expect(statements.get('posts')).toBe(1);
    expect(statements.get('post_recent_repliers')).toBeUndefined();
    expect(statements.get('federated_actors')).toBe(1);
    // posts, the child tables (one statement), user_settings, safety, federated_actors,
    // and post_boost_ads: a Boost bought since the page was kept must be disclosed.
    expect([...statements.values()].reduce((sum, count) => sum + count, 0)).toBe(6);
  });
});
