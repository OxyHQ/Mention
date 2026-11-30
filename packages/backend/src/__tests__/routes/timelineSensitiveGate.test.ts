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

describe('a post’s quotes', () => {
  it('are not emptied by the sensitive post the reader opened', async () => {
    expect(await served(`/feed/quotes/${ids.classified}`, 'items')).toEqual([
      'ownQuote',
      'quoteOfClassified',
    ]);
  });
});
