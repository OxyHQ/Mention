import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, or, sql, type SQL } from 'drizzle-orm';

/**
 * A `Delete` from a post's own network, against real rows: it takes back what
 * arrived from there and nothing a person here wrote, and it reaches the legacy
 * rows stored with no actor URI without walking `posts`.
 */

const mocks = vi.hoisted(() => ({
  lookupMany: vi.fn(),
  invalidatePost: vi.fn(),
  purgePostPages: vi.fn(),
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
  outboxSyncService: { syncOutboxPosts: vi.fn() },
}));
vi.mock('../../../services/webshell/postPageEdgePurge', () => ({
  purgePostPages: mocks.purgePostPages,
}));
vi.mock('../../../services/posts/postDetailCache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/posts/postDetailCache')>()),
  invalidate: mocks.invalidatePost,
}));

import { PostType } from '@mention/shared-types';
import { actorlessPostOfActorSql } from '../../../connectors/activitypub/helpers';
import { inboxProcessingService } from '../../../connectors/activitypub/inbox.service';
import { postMatchesFederatedObjectSql } from '../../../connectors/shared/upstreamPostKey';
import type { PostRecordInput } from '../../../db/posts/postRecord';
import { deliveredByActorSql } from '../../../db/posts/postTransportCopyRepository';
import { closePostgres, connectPostgres, getDb } from '../../../db/postgres';
import { postTransportCopies } from '../../../db/schema/postContent';
import { posts } from '../../../db/schema/posts';
import { scansOfPosts } from '../../helpers/queryPlans';
import {
  clearFederationScope,
  federationScope,
  seedActor,
  seedFollow,
  seedPost,
} from '../../helpers/federationFixtures';

const scope = federationScope('origin-deletion');
const AUTHOR_URI = `${scope.origin}/users/bob`;
const OTHER_URI = `${scope.origin}/users/carol`;
const AUTHOR = scope.user('bob');
const REMOTE_REPLIER = scope.user('carol');
const LOCAL = scope.user('alice');
const MOVED_HERE = scope.user('moved');
const NOTE = `${AUTHOR_URI}/statuses/1`;

/** What Oxy says each account with an actor row is. */
const OXY_TYPES = new Map([
  [AUTHOR, 'federated'],
  [REMOTE_REPLIER, 'federated'],
  [MOVED_HERE, 'local'],
]);

function remoteDelete(object: string, actor = AUTHOR_URI) {
  return {
    id: `${object}#delete`,
    type: 'Delete',
    actor,
    object: { id: object, type: 'Tombstone' },
  };
}

const deliver = (object: string, actor = AUTHOR_URI) =>
  inboxProcessingService.processInboxActivity(remoteDelete(object, actor), actor);

async function row(id: string) {
  const [found] = await getDb()
    .select({
      parentPostId: posts.parentPostId,
      isReply: posts.isReply,
      comments: posts.statsCommentsCount,
    })
    .from(posts)
    .where(eq(posts.id, id));
  return found;
}

const remotePost = (overrides: Partial<PostRecordInput> = {}, note = NOTE) =>
  seedPost(scope, {
    oxyUserId: AUTHOR,
    federation: { activityId: note, actorUri: AUTHOR_URI },
    ...overrides,
  });

const remoteReply = (parentPostId: string, name = 'r1') =>
  seedPost(scope, {
    oxyUserId: REMOTE_REPLIER,
    parentPostId,
    federation: { activityId: `${OTHER_URI}/statuses/${name}`, actorUri: OTHER_URI },
  });

const localReply = (parentPostId: string) => seedPost(scope, { oxyUserId: LOCAL, parentPostId });

const localBoost = (boostOf: string, name: string) =>
  seedPost(scope, {
    oxyUserId: scope.user(name),
    type: PostType.REPOST,
    content: {},
    boostOf,
  });

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(async () => {
  await clearFederationScope(scope);
  mocks.invalidatePost.mockReset();
  mocks.purgePostPages.mockReset();
  mocks.lookupMany.mockReset();
  mocks.lookupMany.mockImplementation(async (ids: string[]) => ({
    found: ids.flatMap((id) => (OXY_TYPES.has(id) ? [{ id, type: OXY_TYPES.get(id) }] : [])),
    missing: [],
    failed: [],
  }));
  await seedActor(scope, { username: 'bob', uri: AUTHOR_URI, oxyUserId: AUTHOR });
  await seedActor(scope, { username: 'carol', uri: OTHER_URI, oxyUserId: REMOTE_REPLIER });
});

afterEach(async () => {
  await clearFederationScope(scope);
});

afterAll(async () => {
  await closePostgres();
});

describe('a post deleted at its origin', () => {
  it('keeps the replies people here wrote, as replies with no parent', async () => {
    const original = await remotePost();
    const mine = await localReply(original.id);
    const theirs = await remoteReply(original.id);

    await deliver(NOTE);

    expect(await row(original.id)).toBeUndefined();
    expect(await row(theirs.id)).toBeUndefined();
    expect(await row(mine.id)).toMatchObject({ parentPostId: null, isReply: true });
  });

  it('keeps a boost of a kept reply and takes the boosts of the deleted post', async () => {
    const original = await remotePost();
    const mine = await localReply(original.id);
    const ofMine = await localBoost(mine.id, 'fan');
    const ofOriginal = await localBoost(original.id, 'other-fan');

    await deliver(NOTE);

    expect(await row(ofMine.id)).toBeDefined();
    expect(await row(ofOriginal.id)).toBeUndefined();
  });

  it('keeps a local reply to a remote reply that leaves with the post', async () => {
    const original = await remotePost();
    const theirs = await remoteReply(original.id);
    const mine = await localReply(theirs.id);

    await deliver(NOTE);

    expect(await row(theirs.id)).toBeUndefined();
    expect(await row(mine.id)).toMatchObject({ parentPostId: null, isReply: true });
  });

  it('keeps a federated-looking reply whose author is a person here (an adopted account)', async () => {
    await seedActor(scope, { username: 'moved', oxyUserId: MOVED_HERE });
    const original = await remotePost();
    const adopted = await seedPost(scope, {
      oxyUserId: MOVED_HERE,
      parentPostId: original.id,
      federation: {
        activityId: `${scope.origin}/users/moved/statuses/1`,
        actorUri: `${scope.origin}/users/moved`,
      },
    });

    await deliver(NOTE);

    expect(await row(original.id)).toBeUndefined();
    expect(await row(adopted.id)).toMatchObject({ parentPostId: null, isReply: true });
  });

  it('keeps a reply whose author Oxy cannot answer for', async () => {
    // Oxy answers for the post's owner and fails for the replier.
    mocks.lookupMany.mockImplementation(async (ids: string[]) =>
      ids.includes(REMOTE_REPLIER)
        ? { found: [], missing: [], failed: ids }
        : { found: [{ id: AUTHOR, type: 'federated' }], missing: [], failed: [] },
    );
    const original = await remotePost();
    const theirs = await remoteReply(original.id);

    await deliver(NOTE);

    expect(await row(original.id)).toBeUndefined();
    expect(await row(theirs.id)).toMatchObject({ parentPostId: null, isReply: true });
  });

  it("still removes a local author's own replies with their own post", async () => {
    const { deletePostSubtree } = await import('../../../services/posts/PostDeletionCascade');
    const mine = await seedPost(scope, { oxyUserId: LOCAL });
    const other = await seedPost(scope, { oxyUserId: scope.user('friend'), parentPostId: mine.id });

    await deletePostSubtree(mine.id, eq(posts.oxyUserId, LOCAL));

    expect(await row(other.id)).toBeUndefined();
  });

  it('drops the cached copy of every reply that stays', async () => {
    const original = await remotePost();
    const mine = await localReply(original.id);
    const continuation = await seedPost(scope, { oxyUserId: LOCAL, threadId: original.id });

    await deliver(NOTE);

    for (const kept of [mine.id, continuation.id]) {
      expect(mocks.invalidatePost).toHaveBeenCalledWith(kept);
      expect(mocks.purgePostPages).toHaveBeenCalledWith(expect.arrayContaining([kept]), 'delete');
    }
  });
});

describe('a Delete of a post a person here owns now', () => {
  /** A post of the signing actor that a Move or a projection re-owned. */
  const ownedBy = (oxyUserId: string) => remotePost({ oxyUserId });

  it('keeps it', async () => {
    const adopted = await ownedBy(MOVED_HERE);

    await deliver(NOTE);

    expect(await row(adopted.id)).toBeDefined();
  });

  it('keeps a legacy row with no actor URI too', async () => {
    const adopted = await seedPost(scope, {
      oxyUserId: MOVED_HERE,
      federation: { activityId: NOTE },
    });

    await deliver(NOTE);

    expect(await row(adopted.id)).toBeDefined();
  });

  const oxyCannotSay = () =>
    mocks.lookupMany.mockResolvedValue({ found: [], missing: [], failed: [AUTHOR] });

  it('is retried, removing nothing, when neither Oxy nor the rows here can settle it', async () => {
    oxyCannotSay();
    // No actor stamped on the row: only Oxy knows whose it is now.
    const legacy = await seedPost(scope, { oxyUserId: AUTHOR, federation: { activityId: NOTE } });

    await expect(deliver(NOTE)).rejects.toThrow(/who owns/);

    expect(await row(legacy.id)).toBeDefined();
  });

  it("is removed on the signer's own stamp when Oxy cannot say and nothing here is local", async () => {
    oxyCannotSay();
    const original = await remotePost();

    await deliver(NOTE);

    expect(await row(original.id)).toBeUndefined();
  });

  it('asks Oxy even for a stamped post of an account with nothing local', async () => {
    // A Move target with no follow edge and no signing key of ours yet.
    const adopted = await remotePost({ oxyUserId: MOVED_HERE });

    await deliver(NOTE);

    expect(mocks.lookupMany).toHaveBeenCalledWith([MOVED_HERE], expect.anything());
    expect(await row(adopted.id)).toBeDefined();
  });

  it("still removes an archived remote account's post, which Oxy lists to nobody", async () => {
    mocks.lookupMany.mockResolvedValue({ found: [], missing: [AUTHOR], failed: [] });
    const original = await remotePost();

    await deliver(NOTE);

    expect(await row(original.id)).toBeUndefined();
  });

  it('keeps a post of an unlisted account that holds follows here', async () => {
    mocks.lookupMany.mockResolvedValue({ found: [], missing: [LOCAL], failed: [] });
    await seedFollow(scope, {
      localUserId: LOCAL,
      remoteActorUri: OTHER_URI,
      direction: 'outbound',
      status: 'accepted',
    });
    const adopted = await ownedBy(LOCAL);

    await deliver(NOTE);

    expect(await row(adopted.id)).toBeDefined();
  });

  it('keeps a post whose owner merged into an account here', async () => {
    mocks.lookupMany.mockResolvedValue({
      found: [{ id: LOCAL, type: 'local' }],
      missing: [],
      failed: [],
    });
    const original = await remotePost();

    await deliver(NOTE);

    expect(await row(original.id)).toBeDefined();
  });
});

describe('a legacy post stored with no actor URI', () => {
  const legacy = (activityId = NOTE) =>
    seedPost(scope, { oxyUserId: AUTHOR, federation: { activityId } });

  it("is deleted by the actor whose path holds the object's id", async () => {
    const post = await legacy();
    const mine = await localReply(post.id);

    await deliver(NOTE);

    expect(await row(post.id)).toBeUndefined();
    expect(await row(mine.id)).toMatchObject({ parentPostId: null, isReply: true });
  });

  it('is not deleted by another actor of the same server', async () => {
    const post = await legacy();

    await deliver(NOTE, OTHER_URI);

    expect(await row(post.id)).toBeDefined();
  });

  it('is not claimed by an actor whose name only prefixes the owner', async () => {
    const note = `${AUTHOR_URI}by/statuses/1`;
    const post = await legacy(note);

    await deliver(note);

    expect(await row(post.id)).toBeDefined();
  });

  it("is not claimed by an actor at the host's root", async () => {
    const post = await legacy();

    await deliver(NOTE, `${scope.origin}/`);

    expect(await row(post.id)).toBeDefined();
    expect(actorlessPostOfActorSql(scope.origin)).toBeUndefined();
  });

  it("is not claimed through a delivered copy when it is outside the signer's path", async () => {
    const note = `${OTHER_URI}/statuses/5`;
    const post = await legacy(note);
    await getDb()
      .insert(postTransportCopies)
      .values({
        objectUri: note,
        postId: post.id,
        actorUri: AUTHOR_URI,
        facts: { text: 'a post', media: [], sensitive: false } as never,
      });

    await deliver(note);

    expect(await row(post.id)).toBeDefined();
  });

  it('leaves a post stamped with another actor to that actor', async () => {
    const post = await remotePost({ federation: { activityId: NOTE, actorUri: OTHER_URI } });

    await deliver(NOTE);

    expect(await row(post.id)).toBeDefined();
  });

  for (const object of [NOTE, 'https://bird.makeup/users/someone/statuses/1234567890']) {
    it(`is matched through an index, never a scan of posts (${new URL(object).hostname})`, async () => {
      const where = sql`${postMatchesFederatedObjectSql(object)} and ${
        or(deliveredByActorSql(AUTHOR_URI), actorlessPostOfActorSql(AUTHOR_URI)) as SQL
      }`;
      const scans = await scansOfPosts(
        sql`select ${posts.id} from ${posts} where ${where} limit 1`,
      );

      expect(scans.length).toBeGreaterThan(0);
      expect(scans).not.toContain('Seq Scan');
    });
  }
});
