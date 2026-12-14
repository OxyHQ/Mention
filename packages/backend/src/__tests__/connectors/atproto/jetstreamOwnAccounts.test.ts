import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * What Jetstream does with commits about OUR Bluesky accounts (docs/bluesky-native.md#inbound):
 * replies, quotes and mentions imported and notified, likes, reposts and follows
 * of our records and DIDs stored and notified (a stranger resolved for it), our
 * own writes skipped, everything idempotent on the record URI, and nothing at
 * all while we have no account. The stores, Oxy and the AppView are mocked; the
 * filters, the handlers and the glue are real.
 */

const mocks = vi.hoisted(() => ({
  importPostsByUri: vi.fn(),
  findStoredAtprotoPosts: vi.fn(),
  importAtprotoRepost: vi.fn(),
  fetchAndUpsertAtprotoProfile: vi.fn(),
  findActorByUri: vi.fn(),
  requestAtprotoCatchUp: vi.fn(),
  upsertInboundAtprotoFollow: vi.fn(),
  findInboundAtprotoFollowsByRecord: vi.fn(),
  deleteFollowById: vi.fn(),
  isBannedFromCommunity: vi.fn(),
  bridgeFollowEdge: vi.fn(),
  notifyOwner: vi.fn(),
  notifyMentioned: vi.fn(),
  notifyFollow: vi.fn(),
  materialize: vi.fn(),
  tombstone: vi.fn(),
  adoptRepostSighting: vi.fn(),
  upsertRemoteFollowEdges: vi.fn(),
  deleteRemoteFollowEdgesByRecordKeys: vi.fn(),
  postRows: [] as unknown[],
  dbReads: 0,
}));

vi.mock('../../../connectors/atproto/post.mapper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../connectors/atproto/post.mapper')>()),
  importPostsByUri: mocks.importPostsByUri,
  findStoredAtprotoPosts: mocks.findStoredAtprotoPosts,
  importAtprotoRepost: mocks.importAtprotoRepost,
}));
vi.mock('../../../connectors/atproto/profile.mapper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../connectors/atproto/profile.mapper')>()),
  fetchAndUpsertAtprotoProfile: mocks.fetchAndUpsertAtprotoProfile,
}));
vi.mock('../../../db/federation/actorRepository', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../db/federation/actorRepository')>()),
  findActorByUri: mocks.findActorByUri,
  requestAtprotoCatchUp: mocks.requestAtprotoCatchUp,
}));
vi.mock('../../../db/federation/followRepository', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../db/federation/followRepository')>()),
  upsertInboundAtprotoFollow: mocks.upsertInboundAtprotoFollow,
  findInboundAtprotoFollowsByRecord: mocks.findInboundAtprotoFollowsByRecord,
  deleteFollowById: mocks.deleteFollowById,
}));
vi.mock('../../../db/communities/communityBanRepository', () => ({
  isBannedFromCommunity: mocks.isBannedFromCommunity,
}));
vi.mock('../../../connectors/activitypub/followBridge', () => ({
  bridgeFollowEdge: mocks.bridgeFollowEdge,
}));
vi.mock('../../../connectors/shared/inboundNotifications', () => ({
  notifyLocalPostOwnerOfEngagement: mocks.notifyOwner,
  notifyLocalMentionedUsers: mocks.notifyMentioned,
  notifyLocalUserOfFollow: mocks.notifyFollow,
}));
vi.mock('../../../services/engagement/PostEngagementCommandService', () => ({
  materializeEngagementRelationship: mocks.materialize,
  materializeEngagementTombstone: mocks.tombstone,
}));
vi.mock('../../../connectors/atproto/engagementImport', () => ({
  adoptRepostSighting: mocks.adoptRepostSighting,
}));
vi.mock('../../../db/federation/remoteGraphRepository', () => ({
  findCrawledFollowingSources: async () => new Set<string>(),
  upsertRemoteFollowEdges: mocks.upsertRemoteFollowEdges,
  deleteRemoteFollowEdgesByRecordKeys: mocks.deleteRemoteFollowEdgesByRecordKeys,
}));
// The created posts the glue reads back to notify about (`notifyOwnAccountsOfPosts`).
vi.mock('../../../db/postgres', () => ({
  getDb: () => ({
    select: () => ({
      from: () => ({
        where: async () => {
          mocks.dbReads += 1;
          return mocks.postRows;
        },
      }),
    }),
  }),
}));

import {
  createFollowJetstreamHandler,
  createKnownBlueskyAccounts,
  createLikeJetstreamHandler,
  createRepostJetstreamHandler,
  type KnownBlueskyAccounts,
} from '../../../connectors/atproto/jetstream/engagementHandlers';
import { addressesOwnAccounts } from '../../../connectors/atproto/jetstream/ownAccountInbound';
import {
  createPostJetstreamHandler,
  PostNotIndexedYetError,
} from '../../../connectors/atproto/jetstream/postHandler';
import type { JetstreamCommit } from '../../../connectors/atproto/jetstream/protocol';
import {
  createOwnBlueskyAccounts,
  isOwnRecordUri,
  type OwnBlueskyAccounts,
} from '../../../connectors/atproto/ownAccounts';
import { isAdmissibleBlueskyPost } from '../../../connectors/atproto/postPolicy';
import { ActorResolutionPendingError } from '../../../connectors/shared/ActorResolutionPendingError';

const OWN = 'did:plc:ownaccount00000000000000a';
const OWNER = 'oxy-owner';
const STRANGER = 'did:plc:stranger0000000000000000a';
const KNOWN = 'did:plc:knownaccount000000000000a';
const OUR_POST = `at://${OWN}/app.bsky.feed.post/ours`;
const LOCAL_POST = 'local-post-1';

const LIKE = 'app.bsky.feed.like';
const REPOST = 'app.bsky.feed.repost';
const FOLLOW = 'app.bsky.graph.follow';
const POST = 'app.bsky.feed.post';

function commit(
  did: string,
  collection: string,
  operation: 'create' | 'delete',
  rkey: string,
  record?: unknown,
): JetstreamCommit {
  return {
    did,
    collection,
    rkey,
    operation,
    record,
    uri: `at://${did}/${collection}/${rkey}`,
    cursor: 1,
  };
}

const ownSet = (entries: Array<[string, string]>): OwnBlueskyAccounts =>
  createOwnBlueskyAccounts(async () => entries.map(([did, oxyUserId]) => ({ did, oxyUserId })));
const ours = () => ownSet([[OWN, OWNER]]);
const none = () => ownSet([]);
const known = (): KnownBlueskyAccounts =>
  createKnownBlueskyAccounts(async () => [{ uri: KNOWN, oxyUserId: 'oxy-known' }]);

const replyToOurs = (rkey: string, by = STRANGER) =>
  commit(by, POST, 'create', rkey, {
    $type: POST,
    text: 'hi',
    reply: { parent: { uri: OUR_POST }, root: { uri: OUR_POST } },
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.postRows = [];
  mocks.dbReads = 0;
  mocks.importPostsByUri.mockResolvedValue({
    created: 0,
    createdUris: [],
    missed: [],
    unhydrated: [],
  });
  mocks.findStoredAtprotoPosts.mockImplementation(async (uris: string[]) => {
    const found = new Map<string, { id: string; threadId: null; activityId: string }>();
    for (const uri of uris) {
      if (uri === OUR_POST) found.set(uri, { id: LOCAL_POST, threadId: null, activityId: uri });
    }
    return found;
  });
  mocks.findActorByUri.mockResolvedValue(null);
  mocks.fetchAndUpsertAtprotoProfile.mockImplementation(async (did: string) => ({
    network: 'atproto',
    externalId: did,
    handle: 'stranger.bsky.social',
    federatedUsername: 'stranger.bsky.social@bsky.network',
    instanceDomain: 'bsky.network',
    oxyUserId: 'oxy-stranger',
  }));
  mocks.isBannedFromCommunity.mockResolvedValue(false);
  mocks.materialize.mockResolvedValue({ changed: true });
  mocks.tombstone.mockResolvedValue({ changed: true });
  mocks.importAtprotoRepost.mockResolvedValue(true);
  mocks.upsertInboundAtprotoFollow.mockResolvedValue(true);
  mocks.findInboundAtprotoFollowsByRecord.mockResolvedValue([]);
  mocks.notifyOwner.mockResolvedValue([OWNER]);
});

describe('our accounts set', () => {
  it('is read once a minute, shared by concurrent callers, and again after refresh', async () => {
    const load = vi.fn(async () => [{ did: OWN, oxyUserId: OWNER }]);
    const own = createOwnBlueskyAccounts(load);

    const [first, second] = await Promise.all([own(), own()]);
    await own();
    expect(first).toBe(second);
    expect(first.get(OWN)).toBe(OWNER);
    expect(load).toHaveBeenCalledTimes(1);

    own.refresh();
    await own();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('throws on a failed read and reads again on the next call', async () => {
    const load = vi
      .fn<() => Promise<Array<{ did: string; oxyUserId: string }>>>()
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValueOnce([]);
    const own = createOwnBlueskyAccounts(load);

    await expect(own()).rejects.toThrow('db down');
    await expect(own()).resolves.toEqual(new Map());
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('tells our records and the posts addressed to us apart, in memory', () => {
    const own = new Map([[OWN, OWNER]]);
    expect(isOwnRecordUri(OUR_POST, own)).toBe(true);
    expect(isOwnRecordUri(`at://${STRANGER}/app.bsky.feed.post/x`, own)).toBe(false);
    expect(isOwnRecordUri(OUR_POST, new Map())).toBe(false);

    expect(addressesOwnAccounts(replyToOurs('r').record, own)).toBe(true);
    expect(
      addressesOwnAccounts(
        {
          embed: { $type: 'app.bsky.embed.recordWithMedia', record: { record: { uri: OUR_POST } } },
        },
        own,
      ),
    ).toBe(true);
    expect(
      addressesOwnAccounts(
        { facets: [{ features: [{ $type: 'app.bsky.richtext.facet#mention', did: OWN }] }] },
        own,
      ),
    ).toBe(true);
    expect(addressesOwnAccounts({ text: 'unrelated' }, own)).toBe(false);
    expect(addressesOwnAccounts(replyToOurs('r').record, new Map())).toBe(false);
  });
});

describe('with no account of ours (inert)', () => {
  it('imports, resolves, stores and notifies nothing for commits about anyone', async () => {
    const own = none();
    const subject = { subject: { uri: OUR_POST, cid: 'c' } };

    await createPostJetstreamHandler({ followed: async () => new Set(), own }).handle([
      replyToOurs('r'),
    ]);
    await createLikeJetstreamHandler(known(), { own }).handle([
      commit(STRANGER, LIKE, 'create', 'l', subject),
    ]);
    await createRepostJetstreamHandler(known(), { own }).handle([
      commit(STRANGER, REPOST, 'create', 'p', subject),
    ]);
    await createFollowJetstreamHandler(known(), { own }).handle([
      commit(STRANGER, FOLLOW, 'create', 'f', { subject: OWN }),
    ]);

    expect(mocks.importPostsByUri).not.toHaveBeenCalled();
    expect(mocks.findActorByUri).not.toHaveBeenCalled();
    expect(mocks.fetchAndUpsertAtprotoProfile).not.toHaveBeenCalled();
    expect(mocks.materialize).not.toHaveBeenCalled();
    expect(mocks.importAtprotoRepost).not.toHaveBeenCalled();
    expect(mocks.bridgeFollowEdge).not.toHaveBeenCalled();
    expect(mocks.upsertInboundAtprotoFollow).not.toHaveBeenCalled();
    expect(mocks.dbReads).toBe(0);
  });
});

describe('our own commits', () => {
  it('are skipped, even from an account a user follows', async () => {
    const own = ours();
    const ownCreate = commit(OWN, POST, 'create', 'echo', { $type: POST, text: 'mine' });

    await createPostJetstreamHandler({ followed: async () => new Set([OWN]), own }).handle([
      ownCreate,
    ]);
    await createLikeJetstreamHandler(
      createKnownBlueskyAccounts(async () => [{ uri: OWN, oxyUserId: OWNER }]),
      { own },
    ).handle([commit(OWN, LIKE, 'create', 'l', { subject: { uri: OUR_POST } })]);

    expect(mocks.importPostsByUri).not.toHaveBeenCalled();
    expect(mocks.materialize).not.toHaveBeenCalled();
  });
});

describe('posts addressed to our accounts', () => {
  it('imports a stranger’s reply as inbox_mention and notifies the parent owner and the mentioned user', async () => {
    const own = ours();
    const reply = commit(STRANGER, POST, 'create', 'reply', {
      $type: POST,
      text: 'hi @owner',
      reply: { parent: { uri: OUR_POST }, root: { uri: OUR_POST } },
      facets: [{ features: [{ $type: 'app.bsky.richtext.facet#mention', did: OWN }] }],
    });
    mocks.importPostsByUri.mockResolvedValue({
      created: 1,
      createdUris: [reply.uri],
      missed: [],
      unhydrated: [],
    });
    mocks.postRows = [
      {
        id: 'imported-reply',
        uri: reply.uri,
        oxyUserId: 'oxy-stranger',
        parentPostId: LOCAL_POST,
        quoteOf: null,
      },
    ];

    await createPostJetstreamHandler({ followed: async () => new Set(), own }).handle([
      reply,
      commit(STRANGER, POST, 'create', 'unrelated', { $type: POST, text: 'nothing to do with us' }),
    ]);

    expect(mocks.importPostsByUri).toHaveBeenCalledTimes(1);
    expect(mocks.importPostsByUri).toHaveBeenCalledWith([reply.uri], {
      origin: 'inbox_mention',
      admit: isAdmissibleBlueskyPost,
      isDeleted: expect.any(Function),
    });
    expect(mocks.notifyOwner).toHaveBeenCalledWith(
      LOCAL_POST,
      'oxy-stranger',
      'reply',
      'imported-reply',
      'reply',
    );
    expect(mocks.notifyMentioned).toHaveBeenCalledWith(
      [OWNER],
      1,
      'oxy-stranger',
      'imported-reply',
      'reply',
      [OWNER],
    );
  });

  it('notifies a quote, and imports a followed account’s reply once through the followed path', async () => {
    const own = ours();
    const quote = commit(KNOWN, POST, 'create', 'quote', {
      $type: POST,
      embed: { $type: 'app.bsky.embed.record', record: { uri: OUR_POST } },
    });
    mocks.importPostsByUri.mockResolvedValue({
      created: 1,
      createdUris: [quote.uri],
      missed: [],
      unhydrated: [],
    });
    mocks.postRows = [
      { id: 'q', uri: quote.uri, oxyUserId: 'oxy-known', parentPostId: null, quoteOf: LOCAL_POST },
    ];

    await createPostJetstreamHandler({ followed: async () => new Set([KNOWN]), own }).handle([
      quote,
    ]);

    expect(mocks.importPostsByUri).toHaveBeenCalledTimes(1);
    expect(mocks.importPostsByUri).toHaveBeenCalledWith([quote.uri]);
    expect(mocks.notifyOwner).toHaveBeenCalledWith(
      LOCAL_POST,
      'oxy-known',
      'quote',
      LOCAL_POST,
      'post',
    );
    expect(mocks.notifyMentioned).not.toHaveBeenCalled();
  });

  it('notifies nobody for a redelivered post that was already stored', async () => {
    await createPostJetstreamHandler({ followed: async () => new Set(), own: ours() }).handle([
      replyToOurs('again'),
    ]);

    expect(mocks.importPostsByUri).toHaveBeenCalledTimes(1);
    expect(mocks.notifyOwner).not.toHaveBeenCalled();
    expect(mocks.notifyMentioned).not.toHaveBeenCalled();
  });

  it('throws for a post the AppView has not indexed yet, so the consumer tries it again', async () => {
    const reply = replyToOurs('early');
    mocks.importPostsByUri.mockResolvedValue({
      created: 0,
      createdUris: [],
      missed: [reply.uri],
      unhydrated: [reply.uri],
    });

    await expect(
      createPostJetstreamHandler({ followed: async () => new Set(), own: ours() }).handle([reply]),
    ).rejects.toBeInstanceOf(PostNotIndexedYetError);
  });
});

describe('likes and reposts of our records', () => {
  const subject = { subject: { uri: OUR_POST, cid: 'c' } };

  it('stores a stranger’s like under its record URI, notifies once, and its unlike removes it', async () => {
    const own = ours();
    const handler = createLikeJetstreamHandler(known(), { own });
    const like = commit(STRANGER, LIKE, 'create', 'like1', subject);

    await handler.handle([like]);
    expect(mocks.fetchAndUpsertAtprotoProfile).toHaveBeenCalledWith(STRANGER);
    expect(mocks.materialize).toHaveBeenCalledWith({
      kind: 'like',
      relationshipId: like.uri,
      userId: 'oxy-stranger',
      postId: LOCAL_POST,
    });
    expect(mocks.notifyOwner).toHaveBeenCalledWith(
      LOCAL_POST,
      'oxy-stranger',
      'like',
      LOCAL_POST,
      'post',
    );

    // Redelivered: stored already, nobody told twice, nobody resolved twice.
    mocks.materialize.mockResolvedValue({ changed: false });
    await handler.handle([like]);
    expect(mocks.notifyOwner).toHaveBeenCalledTimes(1);
    expect(mocks.fetchAndUpsertAtprotoProfile).toHaveBeenCalledTimes(1);

    // The unlike matches the stranger, remembered as known.
    await handler.handle([commit(STRANGER, LIKE, 'delete', 'like1')]);
    expect(mocks.tombstone).toHaveBeenCalledWith({
      kind: 'like',
      relationshipId: like.uri,
      userId: 'oxy-stranger',
    });
  });

  it('refuses an account Mention suspended', async () => {
    mocks.findActorByUri.mockResolvedValue({ suspended: true, oxyUserId: 'oxy-suspended' });

    await createLikeJetstreamHandler(known(), { own: ours() }).handle([
      commit(STRANGER, LIKE, 'create', 'like2', subject),
    ]);

    expect(mocks.materialize).not.toHaveBeenCalled();
    expect(mocks.notifyOwner).not.toHaveBeenCalled();
  });

  it('stores a known account’s repost of our record as a boost and notifies once', async () => {
    const handler = createRepostJetstreamHandler(known(), { own: ours() });
    const repost = commit(KNOWN, REPOST, 'create', 'rp', subject);

    await handler.handle([repost]);
    expect(mocks.importAtprotoRepost).toHaveBeenCalledWith({
      activityId: repost.uri,
      originalPostId: LOCAL_POST,
      boosterOxyUserId: 'oxy-known',
      boosterDid: KNOWN,
    });
    expect(mocks.adoptRepostSighting).not.toHaveBeenCalled();
    expect(mocks.notifyOwner).toHaveBeenCalledWith(
      LOCAL_POST,
      'oxy-known',
      'boost',
      LOCAL_POST,
      'post',
    );

    mocks.importAtprotoRepost.mockResolvedValue(false);
    await handler.handle([repost]);
    expect(mocks.notifyOwner).toHaveBeenCalledTimes(1);
  });
});

describe('follows of our accounts', () => {
  it('bridges the Oxy edge, stores the inbound follow and notifies once; the unfollow removes it', async () => {
    const handler = createFollowJetstreamHandler(known(), { own: ours() });
    const follow = commit(STRANGER, FOLLOW, 'create', 'f1', { subject: OWN });

    await handler.handle([follow]);
    expect(mocks.bridgeFollowEdge).toHaveBeenCalledWith('oxy-stranger', OWNER, 'follow');
    expect(mocks.upsertInboundAtprotoFollow).toHaveBeenCalledWith(OWNER, STRANGER, follow.uri);
    expect(mocks.notifyFollow).toHaveBeenCalledWith(OWNER, 'oxy-stranger');

    // Redelivered: the row is not new, so no second notification.
    mocks.upsertInboundAtprotoFollow.mockResolvedValue(false);
    await handler.handle([follow]);
    expect(mocks.notifyFollow).toHaveBeenCalledTimes(1);

    mocks.findInboundAtprotoFollowsByRecord.mockResolvedValue([
      { id: 'follow-row', localUserId: OWNER },
    ]);
    await handler.handle([commit(STRANGER, FOLLOW, 'delete', 'f1')]);
    expect(mocks.findInboundAtprotoFollowsByRecord).toHaveBeenCalledWith(STRANGER, follow.uri);
    expect(mocks.bridgeFollowEdge).toHaveBeenLastCalledWith('oxy-stranger', OWNER, 'unfollow');
    expect(mocks.deleteFollowById).toHaveBeenCalledWith('follow-row');
  });

  it('throws while the follower cannot be resolved, so the consumer tries again', async () => {
    mocks.fetchAndUpsertAtprotoProfile.mockResolvedValue(null);

    await expect(
      createFollowJetstreamHandler(known(), { own: ours() }).handle([
        commit(STRANGER, FOLLOW, 'create', 'f2', { subject: OWN }),
      ]),
    ).rejects.toBeInstanceOf(ActorResolutionPendingError);
    expect(mocks.upsertInboundAtprotoFollow).not.toHaveBeenCalled();
  });

  it('writes nothing for a follower a community here banned', async () => {
    mocks.isBannedFromCommunity.mockResolvedValue(true);

    await createFollowJetstreamHandler(known(), { own: ours() }).handle([
      commit(KNOWN, FOLLOW, 'create', 'f3', { subject: OWN }),
    ]);

    expect(mocks.bridgeFollowEdge).not.toHaveBeenCalled();
    expect(mocks.notifyFollow).not.toHaveBeenCalled();
  });
});
