// This domain fixture already replaces Oxy identity. Community notes are a
// separate network boundary.
vi.mock('../../services/moderation/crowdSourceClient', () => ({
  getCrowdSourceClient: () => ({ communityNotes: { shown: async () => [] } }),
}));
import { adultSafetyFixture } from '../helpers/adultSafety';
/**
 * Every timeline served outside `/feed/mtn` applies the same per-viewer
 * sensitive gate, over real rows and real hydration: a viewer who has not opted
 * in is served neither someone else's sensitive post nor a post that embeds one,
 * whichever signal flagged it, and keeps everything of their own.
 */

import express from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { encodeChronoCursor } from '../../utils/chronoCursor';

vi.mock('../../utils/oxyHelpers', () => ({
  createScopedOxyClient: () => ({ follows: { following: vi.fn(async () => []) } }),
  callerOxyUser: () => undefined,
  callerAccountAccess: () => undefined,
  getServiceOxyClient: () => ({
    safety: adultSafetyFixture(),
    users: { getMany: vi.fn(async () => []) },
    assets: { publicUrl: (id: string) => `https://cdn.test/${id}` },
    getClarityDocuments: vi.fn(async () => ({})),
  }),
}));
vi.mock('../../runtime/oxyClient', () => ({
  getRuntimeOxyClient: () => ({
    users: { get: vi.fn(async () => null) },
    follows: { following: vi.fn(async () => []), followers: vi.fn(async () => []) },
  }),
}));
vi.mock('../../utils/privacyHelpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/privacyHelpers')>()),
  getBlockedUserIds: vi.fn(async () => []),
  getRestrictedUserIds: vi.fn(async () => []),
}));
vi.mock('../../connectors/activitypub/constants', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../connectors/activitypub/constants')>()),
  FEDERATION_ENABLED: true,
}));
// The hashtag's search verdict (`hashtagVerdict.ts`) reads the web shell's cache; its rules are the web shell suite's.
vi.mock('../../services/webshell/hashtagVerdict', () => ({
  hashtagVerdict: vi.fn(async () => 'indexed'),
}));
vi.mock('../../services/accounts/userSummaryCache', () => ({
  mget: vi.fn(async () => new Map()),
  mset: vi.fn(async () => undefined),
}));
// The custom feed's own engine run is another suite's subject: it answers with
// the seeded posts, hydrated for real, so the ROUTE's gate is what is measured.
const mocks = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock('../../mtn/feed/engine/FeedEngine', () => ({ feedEngine: { run: mocks.run } }));
vi.mock('../../mtn/feed/feedContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../mtn/feed/feedContext')>()),
  loadViewerFeedContext: vi.fn(async (viewerId?: string) => ({ currentUserId: viewerId })),
}));

import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { accountListMembers, accountLists } from '../../db/schema/lists';
import { customFeeds } from '../../db/schema/feeds';
import { userSettings } from '../../db/schema/userProfile';
import { loadPostRecords } from '../../db/posts/postRepository';
import type { PostRecordInput } from '../../db/posts/postRecord';
import { postHydrationService } from '../../services/posts/PostHydrationService';
import { getPostsByHashtag, getPostsByTopic } from '../../controllers/posts/readPosts';
import { feedController } from '../../controllers/feed.controller';
import listRoutes from '../../routes/lists';
import connectorRoutes from '../../connectors/connectors.routes';
import {
  getNearbyPosts,
  getNearbyPostsBothLocations,
  getPostsInArea,
} from '../../controllers/posts/geo';
import { getPosts } from '../../controllers/posts/readPosts';
import { posts } from '../../db/schema/posts';
import { clearFederationScope, federationScope, seedActor } from '../helpers/federationFixtures';
import customFeedsRoutes from '../../routes/customFeeds.routes';
import { clearPostScope, postScope, seedPost } from '../helpers/postFixtures';

const scope = postScope('timeline-sensitive-gate');
const AUTHOR = scope.user('author');
const VIEWER = `viewer-${randomUUID()}`;
const TAG = `gate${randomUUID().replace(/-/g, '').slice(0, 12)}`;

let viewerId: string | undefined;
const app = express();
app.use((req, _res, next) => {
  (req as typeof req & { user?: { id: string } }).user = viewerId ? { id: viewerId } : undefined;
  req.headers.authorization = viewerId ? 'Bearer test-viewer-session' : undefined;
  (req as { accessToken?: string }).accessToken = viewerId ? 'test-viewer-session' : undefined;
  next();
});
app.get('/posts/hashtag/:hashtag', getPostsByHashtag);
app.get('/posts/topic/:topic', getPostsByTopic);
app.get('/feed/quotes/:postId', feedController.getQuotesFeed.bind(feedController));
app.get('/feed/user/:userId/pinned', feedController.getPinnedPost.bind(feedController));
app.use('/lists', listRoutes);
app.use('/feeds', customFeedsRoutes);
app.use('/federation', connectorRoutes);
app.get('/posts', getPosts);
app.get('/posts/nearby', getNearbyPosts);
app.get('/posts/nearby-all', getNearbyPostsBothLocations);
app.get('/posts/in-area', getPostsInArea);

/** A point no other suite's fixtures sit on, so a radius read finds only these. */
const LAT = -49.3312;
const LNG = 69.3481;
const remote = federationScope('timeline-gate');
let actorUri: string;
/** The pinned post of each of these accounts. */
const PINNED_FLAGGED = scope.user('pinned-flagged');
const PINNED_EMBEDDING = scope.user('pinned-embedding');

let listId: string;
let feedId: string;
/** Seeded ids by what each is. */
const ids: Record<string, string> = {};

async function seed(name: string, overrides: Partial<PostRecordInput> = {}) {
  const owner = (overrides.oxyUserId ?? AUTHOR) as string;
  const record = await seedPost(scope, {
    oxyUserId: owner,
    authorship: [{ oxyUserId: owner, role: 'owner', status: 'accepted' }],
    hashtags: [TAG],
    postClassification: { topics: [TAG] },
    content: { variants: [{ source: 'author', text: name, tag: 'en' }] },
    ...overrides,
  });
  ids[name] = record.id;
  return record.id;
}

beforeAll(async () => {
  await connectPostgres();
  await seed('plain');
  // Posts that are only embedded: no tag, and an author on no list here.
  const hidden = { oxyUserId: scope.user('quoted'), hashtags: [], postClassification: {} };
  const classified = await seed('classified', {
    ...hidden,
    postClassification: { sensitive: true },
  });
  const hashtagged = await seed('hashtagged', { ...hidden, hashtags: ['nsfw'] });
  const flaggedAtOrigin = await seed('origin', {
    ...hidden,
    federation: { activityId: `https://remote.test/${TAG}`, sensitive: true },
  });
  await seed('flagged', { metadata: { isSensitive: true } });
  await seed('quoteOfClassified', { quoteOf: classified });
  await seed('quoteOfHashtagged', { quoteOf: hashtagged });
  await seed('quoteOfOrigin', { quoteOf: flaggedAtOrigin });
  await seed('ownSensitive', { oxyUserId: VIEWER, metadata: { isSensitive: true } });
  await seed('ownQuote', { oxyUserId: VIEWER, quoteOf: classified });

  const [list] = await getDb()
    .insert(accountLists)
    .values({ ownerOxyUserId: AUTHOR, title: TAG, isPublic: true })
    .returning({ id: accountLists.id });
  listId = list.id;
  await getDb()
    .insert(accountListMembers)
    .values([AUTHOR, VIEWER].map((oxyUserId, position) => ({ listId, oxyUserId, position })));
  const [feed] = await getDb()
    .insert(customFeeds)
    .values({ ownerOxyUserId: AUTHOR, title: TAG, isPublic: true })
    .returning({ id: customFeeds.id });
  feedId = feed.id;

  // Everything seeded so far also sits on one spot of the map.
  await getDb()
    .update(posts)
    .set({ contentLocationLatitude: LAT, contentLocationLongitude: LNG })
    .where(inArray(posts.id, Object.values(ids)));

  const actor = await seedActor(remote);
  actorUri = actor.uri;
  const fromActor = (name: string) => ({
    oxyUserId: scope.user('remote'),
    hashtags: [],
    postClassification: {},
    federation: { activityId: `${actorUri}/statuses/${name}` },
  });
  await seed('actorPlain', fromActor('plain'));
  await seed('actorFlagged', { ...fromActor('flagged'), metadata: { isSensitive: true } });
  await seed('actorQuote', { ...fromActor('quote'), quoteOf: classified });

  // A quote flagged for itself, on no timeline here: only the quotes list has it.
  await seed('flaggedQuote', {
    oxyUserId: scope.user('quoted'),
    hashtags: [],
    postClassification: {},
    metadata: { isSensitive: true },
    quoteOf: classified,
  });

  const pinned = { hashtags: [], postClassification: {} };
  await seed('pinnedFlagged', {
    ...pinned,
    oxyUserId: PINNED_FLAGGED,
    metadata: { isPinned: true, isSensitive: true },
  });
  await seed('pinnedEmbedding', {
    ...pinned,
    oxyUserId: PINNED_EMBEDDING,
    metadata: { isPinned: true },
    quoteOf: classified,
  });

  mocks.run.mockImplementation(async (_definition, context: { currentUserId?: string }) => {
    const records = await loadPostRecords(Object.values(ids));
    const items = await postHydrationService.hydratePosts(records, {
      viewerId: context.currentUserId,
      safetyRequester: { accessToken: context.currentUserId ? 'test-viewer-session' : null },
      maxDepth: 1,
    });
    return {
      slices: [],
      items: items.filter((item) => item.metadata.hashtags?.includes(TAG)),
      hasMore: false,
      totalCount: items.length,
    };
  });
});

afterEach(async () => {
  viewerId = undefined;
  await getDb()
    .delete(userSettings)
    .where(inArray(userSettings.oxyUserId, [VIEWER]));
});

afterAll(async () => {
  await getDb()
    .delete(accountLists)
    .where(inArray(accountLists.id, [listId]));
  await getDb()
    .delete(customFeeds)
    .where(inArray(customFeeds.id, [feedId]));
  await clearPostScope(scope);
  await clearFederationScope(remote);
  await closePostgres();
});

/** The seeded names a response served, sorted. */
async function served(path: string, key: 'items' | 'posts'): Promise<string[]> {
  const res = await request(app).get(path).expect(200);
  const shown = new Set(
    (res.body[key] as Array<{ id: string; data?: { id: string } }>).map((entry) => entry.id),
  );
  return Object.keys(ids)
    .filter((name) => shown.has(ids[name]))
    .sort();
}

const TIMELINES: Array<[string, () => string, 'items' | 'posts']> = [
  ['a hashtag', () => `/posts/hashtag/${TAG}`, 'items'],
  ['a topic', () => `/posts/topic/${TAG}`, 'posts'],
  ['a list', () => `/lists/${listId}/timeline?limit=50`, 'items'],
  ['a custom feed', () => `/feeds/${feedId}/timeline`, 'items'],
];

describe.each(TIMELINES)('the timeline of %s', (_label, path, key) => {
  it('serves a signed-out reader no sensitive post, direct or embedded', async () => {
    expect(await served(path(), key)).toEqual(['plain']);
  });

  it('serves a viewer without the opt-in their own posts too', async () => {
    viewerId = VIEWER;

    expect(await served(path(), key)).toEqual(['ownQuote', 'ownSensitive', 'plain']);
  });

  it('serves everything to a viewer who opted in', async () => {
    viewerId = VIEWER;
    await getDb()
      .insert(userSettings)
      .values({ oxyUserId: VIEWER, privacyShowSensitiveContent: true });

    expect(await served(path(), key)).toEqual(
      [
        'flagged',
        'ownQuote',
        'ownSensitive',
        'plain',
        'quoteOfClassified',
        'quoteOfHashtagged',
        'quoteOfOrigin',
      ].sort(),
    );
  });
});

describe("a hashtag's feed", () => {
  it('says on its first page whether search engines may show the tag, as the web shell does', async () => {
    const first = await request(app).get(`/posts/hashtag/${TAG}`);
    expect(first.body.indexing).toBe('indexed');
    const cursor = encodeChronoCursor(new Date(), ids.plain);
    const next = await request(app).get(
      `/posts/hashtag/${TAG}?cursor=${encodeURIComponent(cursor)}`,
    );
    expect(next.status).toBe(200);
    expect(next.body.indexing).toBeUndefined();
  });
});

describe.each([
  ['nearby', `/posts/nearby?lat=${LAT}&lng=${LNG}&radius=500`],
  ['nearby on either location', `/posts/nearby-all?lat=${LAT}&lng=${LNG}&radius=500`],
  [
    'in an area',
    `/posts/in-area?north=${LAT + 0.01}&south=${LAT - 0.01}&east=${LNG + 0.01}&west=${LNG - 0.01}`,
  ],
])('the posts %s', (_label, path) => {
  it('serve a signed-out reader no sensitive post, direct or embedded', async () => {
    expect(await served(path, 'posts')).toEqual(['plain']);
  });

  it('serve a viewer without the opt-in their own posts too', async () => {
    viewerId = VIEWER;

    expect(await served(path, 'posts')).toEqual(['ownQuote', 'ownSensitive', 'plain']);
  });
});

describe('the posts of a remote actor', () => {
  const path = () => `/federation/actor/posts?uri=${encodeURIComponent(actorUri)}`;

  it('serve a reader without the opt-in no sensitive post, direct or embedded', async () => {
    expect(await served(path(), 'posts')).toEqual(['actorPlain']);
  });

  it('serve everything to a viewer who opted in', async () => {
    viewerId = VIEWER;
    await getDb()
      .insert(userSettings)
      .values({ oxyUserId: VIEWER, privacyShowSensitiveContent: true });

    expect(await served(path(), 'posts')).toEqual(['actorFlagged', 'actorPlain', 'actorQuote']);
  });
});

describe.each([
  ['a sensitive post', PINNED_FLAGGED, 'pinnedFlagged'],
  ['a quote of a sensitive post', PINNED_EMBEDDING, 'pinnedEmbedding'],
])('a pinned %s', (_label, owner, name) => {
  const pinnedFor = async () =>
    (await request(app).get(`/feed/user/${owner}/pinned`).expect(200)).body.item?.id ?? null;

  it('is not served without the opt-in', async () => {
    expect(await pinnedFor()).toBeNull();
    viewerId = VIEWER;
    expect(await pinnedFor()).toBeNull();
  });

  it('is served to its author and to a viewer who opted in', async () => {
    viewerId = owner;
    expect(await pinnedFor()).toBe(ids[name]);

    viewerId = VIEWER;
    await getDb()
      .insert(userSettings)
      .values({ oxyUserId: VIEWER, privacyShowSensitiveContent: true });
    expect(await pinnedFor()).toBe(ids[name]);
  });
});

describe('the public post list', () => {
  it('serves a signed-out reader no sensitive post', async () => {
    // A shared table: only what this suite seeded is judged.
    const res = await request(app).get('/posts?limit=100').expect(200);
    const shown = new Set((res.body.posts as Array<{ id: string }>).map((post) => post.id));

    expect(shown.has(ids.actorPlain)).toBe(true);
    for (const name of ['actorFlagged', 'actorQuote', 'pinnedFlagged', 'pinnedEmbedding'])
      expect(shown.has(ids[name])).toBe(false);
  });
});

describe('a post’s quotes', () => {
  it('are all listed: the reader opened the post and asked for them', async () => {
    expect(await served(`/feed/quotes/${ids.classified}`, 'items')).toEqual([
      'actorQuote',
      'flaggedQuote',
      'ownQuote',
      'pinnedEmbedding',
      'quoteOfClassified',
    ]);
  });
});
