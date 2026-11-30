/**
 * Looking at a post while its lists are read, against real rows and the real
 * deletion and edit paths: only an origin that says the post is gone removes it,
 * the replies people here wrote stay, and anything uncertain changes nothing.
 * The network is mocked where it leaves the process, and the claim is a Redis
 * script (`limits.redis.test.ts`).
 */

import { Readable } from 'node:stream';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  lookupMany: vi.fn(),
  claim: vi.fn(),
  signedFetch: vi.fn(),
  safeFetch: vi.fn(),
  xrpcGet: vi.fn(),
  didDocument: vi.fn(),
  capture: vi.fn(),
  stores: [] as Map<string, unknown>[],
}));

vi.mock('../../../connectors/activitypub/crypto', () => ({
  getPublicKey: vi.fn(),
  signViaOxy: vi.fn(),
  signRequest: vi.fn(),
}));
vi.mock('../../../utils/oxyHelpers', () => ({
  getServiceOxyClient: vi.fn(() => ({ users: { lookupMany: mocks.lookupMany } })),
}));
vi.mock('../../../connectors/activitypub/outbox.service', () => ({
  outboxSyncService: { syncOutboxPosts: vi.fn(), ensureQuotedNote: vi.fn() },
}));
vi.mock('../../../services/webshell/postPageEdgePurge', () => ({ purgePostPages: vi.fn() }));
vi.mock('@oxy.so/core/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@oxy.so/core/server')>()),
  safeFetch: mocks.safeFetch,
}));
vi.mock('../../../connectors/activitypub/helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../connectors/activitypub/helpers')>()),
  signedFetch: mocks.signedFetch,
}));
vi.mock('../../../connectors/atproto/xrpcClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../connectors/atproto/xrpcClient')>()),
  xrpcGet: mocks.xrpcGet,
}));
vi.mock('../../../connectors/atproto/identityResolver', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../connectors/atproto/identityResolver')>()),
  resolveDidDocument: mocks.didDocument,
}));
vi.mock('../../../connectors/originEngagement/limits', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../connectors/originEngagement/limits')>()),
  claimOriginReads: mocks.claim,
  releaseOriginClaims: vi.fn(),
  backOffOriginHost: vi.fn(),
}));
vi.mock('../../../connectors/originEngagement/capture', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../connectors/originEngagement/capture')>()),
  captureOriginTotals: mocks.capture,
}));
vi.mock('../../../utils/cache', async (importOriginal) => {
  const { createMemoryCache } = await import('../../helpers/memoryCache');
  return {
    ...(await importOriginal<typeof import('../../../utils/cache')>()),
    createCache: () => {
      const store = new Map<string, unknown>();
      mocks.stores.push(store);
      return createMemoryCache(store);
    },
  };
});

import { eq } from 'drizzle-orm';
import { config } from '../../../config';
import { XrpcError } from '../../../connectors/atproto/xrpcClient';
import {
  checkOriginPost,
  originPostChecksIdle,
} from '../../../connectors/originEngagement/postCheck';
import { originTarget } from '../../../connectors/originEngagement/target';
import type { PostRecord, PostRecordInput } from '../../../db/posts/postRecord';
import { loadPostRecord } from '../../../db/posts/postRepository';
import { closePostgres, connectPostgres, getDb } from '../../../db/postgres';
import { posts } from '../../../db/schema/posts';
import {
  clearFederationScope,
  federationScope,
  seedActor,
  seedPost,
} from '../../helpers/federationFixtures';
import { recordedMetricsText } from '../../helpers/recordedMetrics';
import { metrics } from '../../../utils/metrics';

const scope = federationScope('origin-post-check');
const AUTHOR_URI = `${scope.origin}/users/bob`;
const AUTHOR = scope.user('bob');
const LOCAL = scope.user('alice');
const DID = `did:plc:${'k'.repeat(24)}`;
const switches = { ...config.federation };
let sequence = 0;
/** A moment after every post this suite seeds. */
const SOON = new Date(Date.now() + 60_000).toISOString();
const nextSequence = () => {
  sequence += 1;
  return sequence;
};
/** The origin object id a seeded post carries. */
const uriOf = (post: PostRecord) => post.federation?.activityId ?? '';

const noteUri = () => `${AUTHOR_URI}/statuses/${Date.now()}${nextSequence()}`;

const note = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  type: 'Note',
  attributedTo: AUTHOR_URI,
  content: '<p>a post</p>',
  published: '2026-01-01T00:00:00Z',
  to: ['https://www.w3.org/ns/activitystreams#Public'],
  ...extra,
});

const actorDocument = (extra: Record<string, unknown> = {}) => ({
  id: AUTHOR_URI,
  type: 'Person',
  ...extra,
});

const reply = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/activity+json' },
  });

/** What the object and its author answer to a signed read. */
function origin(
  object: () => Response,
  author: () => Response = () => reply(200, actorDocument()),
) {
  mocks.signedFetch.mockImplementation(async (url: string) =>
    url === AUTHOR_URI ? author() : object(),
  );
}

/** The server's NodeInfo and robots.txt, and what its public status API answers. */
function mastodon(status: { code: number; body: string }, software = 'mastodon') {
  mocks.safeFetch.mockImplementation(async (raw: string) => {
    const url = new URL(raw);
    const send = (code: number, body: string) => ({
      status: code,
      headers: {},
      response: Object.assign(Readable.from([Buffer.from(body)]), { destroy: () => undefined }),
    });
    if (url.pathname === '/.well-known/nodeinfo') {
      return send(
        200,
        JSON.stringify({
          links: [
            {
              rel: 'http://nodeinfo.diaspora.software/ns/schema/2.0',
              href: `${url.origin}/nodeinfo/2.0`,
            },
          ],
        }),
      );
    }
    if (url.pathname === '/nodeinfo/2.0') {
      return send(200, JSON.stringify({ software: { name: software } }));
    }
    if (url.pathname === '/robots.txt') return send(200, '');
    return send(status.code, status.body);
  });
}
const NOT_FOUND = { code: 404, body: '{"error":"Not Found"}' };

async function remotePost(overrides: Partial<PostRecordInput> = {}): Promise<PostRecord> {
  const activityId = noteUri();
  return seedPost(scope, {
    oxyUserId: AUTHOR,
    federation: { activityId, actorUri: AUTHOR_URI },
    ...overrides,
  });
}

const localReply = (parentPostId: string) => seedPost(scope, { oxyUserId: LOCAL, parentPostId });

async function check(post: PostRecord): Promise<void> {
  const record = await loadPostRecord(post.id);
  if (!record) throw new Error('missing post');
  const target = originTarget(record);
  if (!target) throw new Error('missing target');
  checkOriginPost(record, target);
  await originPostChecksIdle();
}

async function parentOf(id: string) {
  const [found] = await getDb()
    .select({ parentPostId: posts.parentPostId, isReply: posts.isReply })
    .from(posts)
    .where(eq(posts.id, id));
  return found;
}

const stored = (id: string) => loadPostRecord(id);

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(async () => {
  config.federation.originPeople = 'enforce';
  config.federation.originChanges = 'enforce';
  metrics.reset();
  for (const store of mocks.stores) store.clear();
  for (const mock of [
    mocks.lookupMany,
    mocks.claim,
    mocks.signedFetch,
    mocks.safeFetch,
    mocks.xrpcGet,
    mocks.didDocument,
    mocks.capture,
  ]) {
    mock.mockReset();
  }
  mocks.claim.mockResolvedValue({ status: 'ok', claimed: [0], claimedAt: 1 });
  mocks.lookupMany.mockImplementation(async (ids: string[]) => ({
    found: ids.flatMap((id) => (id === AUTHOR ? [{ id, type: 'federated' }] : [])),
    missing: [],
    failed: [],
  }));
  await clearFederationScope(scope);
  await seedActor(scope, { username: 'bob', uri: AUTHOR_URI, oxyUserId: AUTHOR });
});

afterEach(async () => {
  await originPostChecksIdle();
  Object.assign(config.federation, switches);
  await clearFederationScope(scope);
});

afterAll(async () => {
  await closePostgres();
});

describe('the switches', () => {
  it.each([
    ['off', 'enforce'],
    ['enforce', 'off'],
    ['enforce', 'shadow'],
  ] as const)('changes %s with people %s reads nothing', async (changes, people) => {
    config.federation.originChanges = changes;
    config.federation.originPeople = people;
    await check(await remotePost());
    expect(mocks.claim).not.toHaveBeenCalled();
    expect(mocks.signedFetch).not.toHaveBeenCalled();
  });

  it('shadow reads the post and only counts what it would remove', async () => {
    config.federation.originChanges = 'shadow';
    const post = await remotePost();
    origin(() => reply(410));

    await check(post);

    expect(await stored(post.id)).toBeDefined();
    expect(recordedMetricsText()).toContain('result="would_delete"');
  });

  it('reads a post once per interval: a refused or spent claim reads nothing', async () => {
    mocks.claim.mockResolvedValue({ status: 'ok', claimed: [], claimedAt: 1 });
    await check(await remotePost());
    mocks.claim.mockResolvedValue({ status: 'host-rate' });
    await check(await remotePost());
    expect(mocks.signedFetch).not.toHaveBeenCalled();
  });
});

describe('an ActivityPub post gone at its origin', () => {
  it.each([
    ['410 Gone', () => reply(410)],
    ['a Tombstone', (uri: string) => reply(200, { id: uri, type: 'Tombstone' })],
  ])('is removed on %s, and the replies written here stay', async (_, answer) => {
    const post = await remotePost();
    const mine = await localReply(post.id);
    origin(() => answer(uriOf(post)));

    await check(post);

    expect(await stored(post.id)).toBeNull();
    expect(await parentOf(mine.id)).toEqual({ parentPostId: null, isReply: true });
  });

  it.each([
    ['the author answers', () => reply(200, actorDocument())],
    ['the author is gone', () => reply(410)],
  ])('is removed on a Mastodon 404 the public API repeats while %s', async (_, author) => {
    const post = await remotePost();
    const mine = await localReply(post.id);
    origin(() => reply(404), author);
    mastodon(NOT_FOUND);

    await check(post);

    expect(await stored(post.id)).toBeNull();
    expect(await parentOf(mine.id)).toMatchObject({ parentPostId: null });
  });

  const kept: Array<[string, { code: number; body: string }, () => Response, string?]> = [
    [
      'the public API shows the status',
      { code: 200, body: '{"id":"1"}' },
      () => reply(200, actorDocument()),
    ],
    [
      'the public API wants credentials',
      { code: 401, body: '{"error":"x"}' },
      () => reply(200, actorDocument()),
    ],
    [
      'the 404 is not the application',
      { code: 404, body: '<html></html>' },
      () => reply(200, actorDocument()),
    ],
    ['the author is suspended', NOT_FOUND, () => reply(200, actorDocument({ suspended: true }))],
    ['the author is refused to us', NOT_FOUND, () => reply(403)],
    ['the author is missing too', NOT_FOUND, () => reply(404)],
    ['the server is failing', NOT_FOUND, () => reply(500)],
    ['the server is not Mastodon', NOT_FOUND, () => reply(200, actorDocument()), 'akkoma'],
  ];
  it.each(kept)('keeps a 404 when %s', async (_, status, author, software) => {
    const post = await remotePost();
    origin(() => reply(404), author);
    mastodon(status, software);

    await check(post);

    expect(await stored(post.id)).not.toBeNull();
  });

  it('keeps a 404 it cannot afford to confirm, or already confirmed this interval', async () => {
    const post = await remotePost();
    origin(() => reply(404));
    mastodon(NOT_FOUND);
    for (const refused of [{ status: 'allowance' }, { status: 'ok', claimed: [], claimedAt: 1 }]) {
      mocks.claim.mockResolvedValueOnce({ status: 'ok', claimed: [0], claimedAt: 1 });
      mocks.claim.mockResolvedValueOnce(refused);
      await check(post);
    }
    expect(await stored(post.id)).not.toBeNull();
    expect(mocks.safeFetch).not.toHaveBeenCalledWith(
      expect.stringContaining('/api/'),
      expect.anything(),
    );
  });

  it.each([401, 403, 429, 500, 302])('keeps a post answering %s', async (code) => {
    const post = await remotePost();
    origin(() => reply(code));
    await check(post);
    expect(await stored(post.id)).not.toBeNull();
  });

  it('keeps a post with no answer, or an unreadable one', async () => {
    const post = await remotePost();
    mocks.signedFetch.mockRejectedValue(new Error('timeout'));
    await check(post);
    origin(() => reply(200, { id: 'https://else.example/1', type: 'Tombstone' }));
    await check(post);
    expect(await stored(post.id)).not.toBeNull();
  });

  it('keeps a post a person here owns now', async () => {
    mocks.lookupMany.mockImplementation(async (ids: string[]) => ({
      found: ids.map((id) => ({ id, type: 'local' })),
      missing: [],
      failed: [],
    }));
    const post = await remotePost();
    origin(() => reply(410));

    await check(post);

    expect(await stored(post.id)).not.toBeNull();
    expect(recordedMetricsText()).toContain('result="kept"');
  });

  it('asks nothing about a post whose author is not on its server', async () => {
    const post = await seedPost(scope, {
      oxyUserId: AUTHOR,
      federation: { activityId: 'https://elsewhere.example/notes/1', actorUri: AUTHOR_URI },
    });
    await check(post);
    expect(mocks.signedFetch).not.toHaveBeenCalled();
  });
});

describe('an ActivityPub post edited at its origin', () => {
  const textOf = async (id: string) => (await stored(id))?.content.variants?.[0]?.text;
  const tomorrow = () => new Date(Date.now() + 60_000).toISOString();

  it('is rewritten as an Update would, once, and keeps its replies', async () => {
    const post = await remotePost();
    const mine = await localReply(post.id);
    const uri = uriOf(post);
    const updated = tomorrow();
    origin(() => reply(200, note(uri, { content: '<p>edited there</p>', updated })));

    await check(post);

    expect(await textOf(post.id)).toBe('edited there');
    expect((await stored(post.id))?.isEdited).toBe(true);
    expect(await parentOf(mine.id)).toMatchObject({ parentPostId: post.id });
    expect(mocks.capture).toHaveBeenCalled();
  });

  it('is left alone when the stored body is newer than the edit', async () => {
    const post = await remotePost();
    const uri = uriOf(post);
    origin(() =>
      reply(200, note(uri, { content: '<p>old edit</p>', updated: '2026-01-02T00:00:00Z' })),
    );
    await check(post);
    expect(await textOf(post.id)).toBe('a post');
    expect((await stored(post.id))?.isEdited).toBe(false);
  });

  it.each([
    ['was never edited', {}],
    ['carries an `updated` equal to `published`', { published: SOON, updated: SOON }],
    ['claims an edit in the far future', { updated: '2999-01-01T00:00:00Z' }],
    [
      'is attributed to somebody else',
      {
        updated: new Date(Date.now() + 60_000).toISOString(),
        attributedTo: 'https://x.example/u',
      },
    ],
  ])('is left alone when the object %s', async (_, extra) => {
    const post = await remotePost();
    const uri = uriOf(post);
    origin(() => reply(200, note(uri, { content: '<p>other</p>', ...extra })));
    await check(post);
    expect(await textOf(post.id)).toBe('a post');
  });

  it('is only counted in shadow', async () => {
    config.federation.originChanges = 'shadow';
    const post = await remotePost();
    const uri = uriOf(post);
    origin(() => reply(200, note(uri, { content: '<p>edited there</p>', updated: tomorrow() })));
    await check(post);
    expect(await textOf(post.id)).toBe('a post');
    expect(recordedMetricsText()).toContain('result="would_edit"');
  });
});

describe('a Bluesky post', () => {
  const blueskyPost = () => {
    const activityId = `at://${DID}/app.bsky.feed.post/${Date.now()}${nextSequence()}`;
    return seedPost(scope, { oxyUserId: AUTHOR, federation: { activityId, actorUri: DID } });
  };
  const appView = (listed: boolean, record: () => Promise<unknown>) => {
    mocks.didDocument.mockResolvedValue({
      service: [{ id: '#atproto_pds', serviceEndpoint: 'https://pds.example' }],
    });
    mocks.xrpcGet.mockImplementation(
      async (_host: string, nsid: string, params: { uris?: string[] }) =>
        nsid === 'app.bsky.feed.getPosts'
          ? { posts: listed ? [{ uri: params.uris?.[0], likeCount: 1 }] : [] }
          : record(),
    );
  };
  const refusal = (code?: string) => async () => {
    throw new XrpcError('refused', 400, { code });
  };

  it('is removed when its own repository no longer holds the record', async () => {
    const post = await blueskyPost();
    const mine = await localReply(post.id);
    appView(false, refusal('RecordNotFound'));

    await check(post);

    expect(await stored(post.id)).toBeNull();
    expect(await parentOf(mine.id)).toEqual({ parentPostId: null, isReply: true });
    expect(mocks.xrpcGet).toHaveBeenLastCalledWith(
      'pds.example',
      'com.atproto.repo.getRecord',
      expect.objectContaining({ repo: DID }),
      { attempts: 1 },
    );
  });

  it('is kept while the AppView lists it, and no repository is asked', async () => {
    const post = await blueskyPost();
    appView(true, refusal('RecordNotFound'));
    await check(post);
    expect(await stored(post.id)).not.toBeNull();
    expect(mocks.didDocument).not.toHaveBeenCalled();
    expect(mocks.capture).toHaveBeenCalled();
  });

  it.each([
    ['still holds the record', async () => ({ uri: 'x' })],
    ['cannot find the repository', refusal('InvalidRequest')],
    ['says the account is taken down', refusal('RepoTakendown')],
    ['does not answer', async () => Promise.reject(new XrpcError('timeout'))],
  ])('hidden by the AppView is kept when its repository %s', async (_, record) => {
    const post = await blueskyPost();
    appView(false, record);
    await check(post);
    expect(await stored(post.id)).not.toBeNull();
  });
});
