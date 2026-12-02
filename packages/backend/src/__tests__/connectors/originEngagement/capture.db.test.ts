/**
 * The import capture, against real rows: what each mode does, which payloads are
 * believed, and that every import road hands over the totals it already holds
 * without a request of its own.
 */

import { Readable } from 'node:stream';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  xrpcGet: vi.fn(),
  create: vi.fn(),
  signedFetch: vi.fn(),
  safeFetch: vi.fn(),
  fetchXTimelinePage: vi.fn(),
}));

vi.mock('../../../connectors/atproto/xrpcClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../connectors/atproto/xrpcClient')>()),
  xrpcGet: mocks.xrpcGet,
}));
vi.mock('../../../connectors/atproto/profile.mapper', () => ({
  fetchAndUpsertAtprotoProfile: vi.fn(async () => null),
}));
// Who owns a post a removal or an edit names (`isAccountHere`).
vi.mock('../../../utils/oxyUserLookup', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../utils/oxyUserLookup')>()),
  lookupOxyUsers: async (ids: string[]) => ({
    found: ids.map((id) => ({ id, type: 'federated' })),
    missing: [],
    failed: [],
  }),
}));
vi.mock('../../../services/serviceRegistry', () => ({
  getPostCreator: () => ({ create: mocks.create }),
  registerPostCreator: vi.fn(),
  registerPostFederator: vi.fn(),
  getPostFederator: vi.fn(),
}));
vi.mock('../../../connectors/activitypub/xTimeline', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../connectors/activitypub/xTimeline')>()),
  fetchXTimelinePage: mocks.fetchXTimelinePage,
}));
vi.mock('../../../connectors/activitypub/helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../connectors/activitypub/helpers')>()),
  signedFetch: mocks.signedFetch,
}));
vi.mock('@oxy.so/core/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@oxy.so/core/server')>()),
  safeFetch: mocks.safeFetch,
}));

import { eq } from 'drizzle-orm';
import { storeNoteExtras } from '../../../connectors/activitypub/apNotePost';
import { inboxProcessingService } from '../../../connectors/activitypub/inbox.service';
import { outboxSyncService } from '../../../connectors/activitypub/outbox.service';
import { bridgeActorUri, bridgeStatusUri } from '../../../connectors/activitypub/xTimeline';
import { importPostViews } from '../../../connectors/atproto/post.mapper';
import {
  captureOriginTotals,
  MAX_PENDING_CAPTURES,
  originCaptureIdle,
  resetOriginCapture,
} from '../../../connectors/originEngagement/capture';
import { config } from '../../../config';
import { closePostgres, connectPostgres, getDb } from '../../../db/postgres';
import { postOriginEngagement } from '../../../db/schema/engagement';
import type { PostRecordInput } from '../../../db/posts/postRecord';
import { metrics } from '../../../utils/metrics';
import {
  clearFederationScope,
  federationScope,
  seedActor,
  seedPost,
} from '../../helpers/federationFixtures';
import { recordedMetricsText } from '../../helpers/recordedMetrics';

const scope = federationScope('origin-totals-capture');
const configured = config.federation.originTotals;

const seeded = (activityId: string, overrides: Partial<PostRecordInput> = {}) =>
  seedPost(scope, { federation: { activityId }, ...overrides });

async function rowOf(postId: string) {
  const [row] = await getDb()
    .select()
    .from(postOriginEngagement)
    .where(eq(postOriginEngagement.postId, postId));
  return row;
}

/** The capture starts a macrotask after it is asked. */
async function written(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
  await originCaptureIdle();
}

const unique = () => `${Date.now()}${Math.floor(Math.random() * 100_000)}`;
const noteUri = () => `${scope.origin}/users/bob/statuses/${unique()}`;

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(() => {
  config.federation.originTotals = 'enforce';
  resetOriginCapture();
  metrics.reset();
});

afterEach(async () => {
  await originCaptureIdle();
  config.federation.originTotals = configured;
  for (const mock of Object.values(mocks)) mock.mockReset();
  await clearFederationScope(scope);
});

afterAll(async () => {
  await closePostgres();
});

describe('capture modes', () => {
  it('measures by default and writes nothing', () => {
    expect(configured).toBe('shadow');
  });

  it.each(['off', 'shadow'] as const)('writes no row when %s', async (mode) => {
    config.federation.originTotals = mode;
    const uri = noteUri();
    const post = await seeded(uri);

    captureOriginTotals('activitypub', [{ objectUri: uri, counts: { likes: 3 }, post: 'new' }]);
    await written();

    expect(await rowOf(post.id)).toBeUndefined();
    const counted = recordedMetricsText().includes('result="would_record"');
    expect(counted).toBe(mode === 'shadow');
  });

  it('writes the totals of a stored post, merging two payloads about it', async () => {
    const uri = noteUri();
    const post = await seeded(uri);

    captureOriginTotals('activitypub', [{ objectUri: uri, counts: { likes: 3 } }]);
    captureOriginTotals('activitypub', [{ objectUri: uri, counts: { replies: 2 } }]);
    await written();

    expect(await rowOf(post.id)).toMatchObject({
      source: 'activitypub',
      likes: 3,
      replies: 2,
      reposts: null,
    });
  });

  it.each([
    ['followers only', { visibility: 'followers_only' as const }],
    ['a draft', { status: 'draft' as const }],
  ])('keeps nothing about a post that is %s', async (_label, overrides) => {
    const uri = noteUri();
    const post = await seeded(uri, overrides);
    captureOriginTotals('activitypub', [{ objectUri: uri, counts: { likes: 3 } }]);
    await written();
    expect(await rowOf(post.id)).toBeUndefined();
  });

  it("does not take a mirror's own numbers", async () => {
    const uri = bridgeStatusUri('nasa', unique());
    const post = await seeded(uri);
    captureOriginTotals('activitypub', [{ objectUri: uri, counts: { likes: 3 } }]);
    await written();
    expect(await rowOf(post.id)).toBeUndefined();
  });

  it('holds a bounded queue', async () => {
    captureOriginTotals(
      'activitypub',
      Array.from({ length: MAX_PENDING_CAPTURES + 5 }, (_, index) => ({
        objectUri: `${scope.origin}/unheld/${index}`,
        counts: { likes: 1 },
      })),
    );
    expect(recordedMetricsText()).toContain('result="dropped"');
    resetOriginCapture();
    await written();
  });
});

describe('what each import road hands over', () => {
  it('Bluesky views, for a post already held and the one it quotes', async () => {
    const did = 'did:plc:ewvi7nxzyoun6zhxrhs64oiz';
    const uri = `at://${did}/app.bsky.feed.post/${unique()}`;
    const quotedUri = `at://${did}/app.bsky.feed.post/${unique()}`;
    const post = await seeded(uri);
    const quoted = await seeded(quotedUri);

    await importPostViews(
      [
        {
          uri,
          author: { did, handle: 'alice.bsky.social' },
          record: { text: 'hi', createdAt: '2026-01-01T00:00:00.000Z' },
          likeCount: 36_561,
          repostCount: 5_465,
          replyCount: 474,
          quoteCount: 160,
          embed: {
            $type: 'app.bsky.embed.record#view',
            record: {
              $type: 'app.bsky.embed.record#viewRecord',
              uri: quotedUri,
              author: { did },
              value: { text: 'quoted' },
              likeCount: 12,
            } as never,
          },
        },
      ],
      'requested_profile',
    );
    await written();

    expect(await rowOf(post.id)).toMatchObject({
      source: 'atproto',
      likes: 36_561,
      reposts: 5_465,
      replies: 474,
      quotes: 160,
    });
    expect(await rowOf(quoted.id)).toMatchObject({ likes: 12 });
    expect(mocks.xrpcGet).not.toHaveBeenCalled();
  });

  it('an ActivityPub note, once its post is stored', async () => {
    const uri = noteUri();
    const post = await seeded(uri);

    await storeNoteExtras(post.id, {
      linkPreviews: [],
      poll: null,
      params: { federation: { activityId: uri } } as never,
      originTotals: { likes: 146, reposts: 70 },
    });
    await written();

    expect(await rowOf(post.id)).toMatchObject({ likes: 146, reposts: 70, replies: null });
  });

  it('an outbox page, for the notes already held', async () => {
    const actorUri = `${scope.origin}/users/bob`;
    const uri = noteUri();
    const post = await seeded(uri, { federation: { activityId: uri, actorUri } });
    const note = {
      id: uri,
      type: 'Note',
      attributedTo: actorUri,
      content: '<p>held</p>',
      to: ['https://www.w3.org/ns/activitystreams#Public'],
      likes: { type: 'Collection', totalItems: 447 },
      shares: { type: 'Collection', totalItems: 213 },
    };
    mocks.signedFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        type: 'OrderedCollection',
        totalItems: 1,
        orderedItems: [{ id: `${uri}/activity`, type: 'Create', actor: actorUri, object: note }],
      }),
    });

    await outboxSyncService.syncOutboxPostsDetailed({
      uri: actorUri,
      acct: `bob@${scope.domain}`,
      outboxUrl: `${actorUri}/outbox`,
      oxyUserId: post.oxyUserId,
    } as never);
    await written();

    expect(await rowOf(post.id)).toMatchObject({ likes: 447, reposts: 213 });
    expect(mocks.signedFetch).toHaveBeenCalledTimes(1);
  });

  const answering = (routes: Record<string, unknown>) =>
    mocks.safeFetch.mockImplementation(async (url: string) => {
      const { origin, pathname } = new URL(url);
      const body = routes[`${origin}${pathname}`];
      return {
        status: body === undefined ? 404 : 200,
        headers: {},
        finalUrl: url,
        response: Readable.from([Buffer.from(JSON.stringify(body ?? {}))]),
      };
    });

  it('a Mastodon API listing, reply totals included', async () => {
    const origin = `https://api-${unique()}.${scope.domain}`;
    const actorUri = `${origin}/users/alice`;
    const uri = `${actorUri}/statuses/3`;
    const post = await seeded(uri);
    answering({
      [`${origin}/.well-known/nodeinfo`]: {
        links: [
          {
            rel: 'http://nodeinfo.diaspora.software/ns/schema/2.0',
            href: `${origin}/nodeinfo/2.0`,
          },
        ],
      },
      [`${origin}/nodeinfo/2.0`]: { software: { name: 'mastodon' } },
      [`${origin}/api/v1/accounts/lookup`]: { id: '7', uri: actorUri },
      [`${origin}/api/v1/accounts/7/statuses`]: [
        {
          id: '3',
          visibility: 'public',
          uri,
          favourites_count: 8,
          reblogs_count: 2,
          replies_count: 5,
        },
      ],
    });

    await outboxSyncService.syncPublicStatuses(
      { uri: actorUri, acct: `alice@${scope.domain}`, username: 'alice' },
      { limit: 5, importReason: 'requested_profile' },
    );
    await written();

    expect(await rowOf(post.id)).toMatchObject({ likes: 8, reposts: 2, replies: 5 });
    expect(mocks.signedFetch).not.toHaveBeenCalled();
  });

  it('an inbound Update of a post held here', async () => {
    const actor = await seedActor(scope, { username: 'bob', oxyUserId: scope.user('bob') });
    const uri = noteUri();
    const post = await seeded(uri, {
      oxyUserId: scope.user('bob'),
      federation: { activityId: uri, actorUri: actor.uri },
    });

    await inboxProcessingService.processInboxActivity(
      {
        id: `${uri}#updates/1`,
        type: 'Update',
        actor: actor.uri,
        object: {
          id: uri,
          type: 'Note',
          attributedTo: actor.uri,
          content: '<p>edited</p>',
          to: ['https://www.w3.org/ns/activitystreams#Public'],
          likes: { type: 'Collection', totalItems: 19 },
        },
      },
      actor.uri,
    );
    await written();

    expect(await rowOf(post.id)).toMatchObject({ source: 'activitypub', likes: 19 });
  });

  it('reads the totals off a real FxTwitter page, a retweet carrying the original’s', async () => {
    const { fetchXTimelinePage } = await vi.importActual<
      typeof import('../../../connectors/activitypub/xTimeline')
    >('../../../connectors/activitypub/xTimeline');
    answering({
      'https://api.fxtwitter.com/2/profile/nasa/statuses': {
        code: 200,
        results: [
          { id: '2', author: { screen_name: 'nasa' }, likes: 5, reposts: 1, replies: 0 },
          {
            id: '1',
            author: { screen_name: 'esa' },
            reposted_by: { screen_name: 'nasa' },
            likes: 7,
          },
          { id: '0', author: { screen_name: 'nasa' }, likes: 0 },
        ],
      },
    });

    await expect(fetchXTimelinePage('nasa')).resolves.toEqual({
      entries: [
        { kind: 'post', id: '2', reply: false, totals: { likes: 5, reposts: 1, replies: 0 } },
        { kind: 'repost', id: '1', author: 'esa', totals: { likes: 7 } },
        { kind: 'post', id: '0', reply: false },
      ],
    });
  });

  it('an X timeline, for own tweets and the originals it retweets', async () => {
    const handle = `cap${Date.now() % 1_000_000}`;
    const own = unique();
    const original = `${own}7`;
    const ownPost = await seeded(bridgeStatusUri(handle, own));
    const originalPost = await seeded(bridgeStatusUri('someone', original));
    await seeded(`tag:mention.earth,2026:x-history/${handle}/repost/${original}`);
    mocks.fetchXTimelinePage.mockResolvedValue({
      entries: [
        { kind: 'post', id: own, reply: false, totals: { likes: 1_107, reposts: 176 } },
        { kind: 'repost', id: original, author: 'someone', totals: { likes: 661, quotes: 4 } },
      ],
    });
    const actorUri = bridgeActorUri(handle);

    await outboxSyncService.syncOutboxPostsDetailed({
      uri: actorUri,
      acct: `${handle}@bird.makeup`,
      outboxUrl: `${actorUri}/outbox`,
    } as never);
    await written();

    expect(await rowOf(ownPost.id)).toMatchObject({ source: 'x', likes: 1_107, reposts: 176 });
    expect(await rowOf(originalPost.id)).toMatchObject({ source: 'x', likes: 661, quotes: 4 });
  });
});
