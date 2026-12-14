import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The `app.bsky.feed.post` Jetstream handler against real `posts` rows: a create
 * by a followed account is imported by its AT-URI (the import seam is mocked —
 * it is the AppView), a create by anyone else is not, and a delete removes the
 * stored post through the federated deletion cascade, whoever wrote it.
 */

const mocks = vi.hoisted(() => ({ importPostsByUri: vi.fn(), lookupOxyUsers: vi.fn() }));

// Who owns a post a delete names (`isAccountHere`).
vi.mock('../../../utils/oxyUserLookup', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../utils/oxyUserLookup')>()),
  lookupOxyUsers: mocks.lookupOxyUsers,
}));
/** Oxy's answer: every account asked about, as `type`. */
const accountsAre = (type: 'federated' | 'local') =>
  mocks.lookupOxyUsers.mockImplementation(async (ids: string[]) => ({
    found: ids.map((id) => ({ id, type })),
    missing: [],
    failed: [],
  }));

vi.mock('../../../connectors/atproto/post.mapper', () => ({
  importPostsByUri: mocks.importPostsByUri,
}));

import { eq } from 'drizzle-orm';
import { config } from '../../../config';
import { createPostJetstreamHandler } from '../../../connectors/atproto/jetstream/postHandler';
import type { JetstreamCommit } from '../../../connectors/atproto/jetstream/protocol';
import { closePostgres, connectPostgres, getDb } from '../../../db/postgres';
import { posts } from '../../../db/schema/posts';
import {
  clearFederationScope,
  federationScope,
  readActor,
  seedActor,
  seedFollow,
  seedPost,
} from '../../helpers/federationFixtures';

const scope = federationScope('jetstream-post-handler');
const FOLLOWED = 'did:plc:jetstreamfollowed000000000';
const STRANGER = 'did:plc:jetstreamstranger00000000';

function commit(did: string, operation: 'create' | 'delete', rkey: string): JetstreamCommit {
  return {
    did,
    collection: 'app.bsky.feed.post',
    rkey,
    operation,
    uri: `at://${did}/app.bsky.feed.post/${rkey}`,
    cursor: 1,
    ...(operation === 'create' ? { record: { $type: 'app.bsky.feed.post' }, cid: 'bafy' } : {}),
  };
}

beforeAll(async () => {
  await connectPostgres();
});

const configured = config.federation.followedPollBackoff;

beforeEach(async () => {
  vi.clearAllMocks();
  config.federation.followedPollBackoff = configured;
  mocks.importPostsByUri.mockResolvedValue({
    created: 1,
    createdUris: [],
    missed: [],
    unhydrated: [],
  });
  accountsAre('federated');
  await clearFederationScope(scope, [FOLLOWED]);
});

afterAll(async () => {
  config.federation.followedPollBackoff = configured;
  await clearFederationScope(scope, [FOLLOWED]);
  await closePostgres();
});

describe('Jetstream post handler', () => {
  it('imports followed accounts’ new posts and applies every delete', async () => {
    const stored = await seedPost(scope, {
      oxyUserId: scope.user('stranger'),
      federation: { activityId: `at://${STRANGER}/app.bsky.feed.post/old`, actorUri: STRANGER },
    });
    const handler = createPostJetstreamHandler({
      followed: async () => new Set([FOLLOWED]),
    });

    await handler.handle([
      commit(FOLLOWED, 'create', 'new'),
      commit(STRANGER, 'create', 'ignored'),
      commit(STRANGER, 'delete', 'old'),
      commit(STRANGER, 'delete', 'never-stored'),
    ]);

    expect(mocks.importPostsByUri).toHaveBeenCalledWith([
      `at://${FOLLOWED}/app.bsky.feed.post/new`,
    ]);
    const remaining = await getDb().select().from(posts).where(eq(posts.id, stored.id));
    expect(remaining).toHaveLength(0);
  });

  it('keeps a post a person here owns now, whatever its old repository deletes', async () => {
    accountsAre('local');
    const rkey = 'adopted';
    const stored = await seedPost(scope, {
      oxyUserId: scope.user('moved-here'),
      federation: { activityId: `at://${STRANGER}/app.bsky.feed.post/${rkey}`, actorUri: STRANGER },
    });

    await createPostJetstreamHandler({ followed: async () => new Set<string>() }).handle([
      commit(STRANGER, 'delete', rkey),
    ]);

    expect(await getDb().select().from(posts).where(eq(posts.id, stored.id))).toHaveLength(1);
    expect(mocks.lookupOxyUsers).toHaveBeenCalledTimes(1);
  });

  it('asks again for the batch when Oxy cannot say who owns a post that may be a person’s', async () => {
    mocks.lookupOxyUsers.mockRejectedValue(new Error('oxy down'));
    const rkey = 'unknown-owner';
    const owner = scope.user('unknown-owner');
    // A follow held as the local side: something only an account here has.
    await seedFollow(scope, { localUserId: owner, remoteActorUri: `${scope.origin}/users/other` });
    const stored = await seedPost(scope, {
      oxyUserId: owner,
      federation: { activityId: `at://${STRANGER}/app.bsky.feed.post/${rkey}`, actorUri: STRANGER },
    });
    const handler = createPostJetstreamHandler({ followed: async () => new Set<string>() });

    await expect(handler.handle([commit(STRANGER, 'delete', rkey)])).rejects.toThrow();

    expect(await getDb().select().from(posts).where(eq(posts.id, stored.id))).toHaveLength(1);
  });

  it('asks about the owners of a batch together, not one timeout after another', async () => {
    const rkeys = ['first', 'second', 'third'];
    for (const rkey of rkeys) {
      await seedPost(scope, {
        oxyUserId: scope.user(`owner-${rkey}`),
        federation: {
          activityId: `at://${STRANGER}/app.bsky.feed.post/${rkey}`,
          actorUri: STRANGER,
        },
      });
    }
    const answer = mocks.lookupOxyUsers.getMockImplementation();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    mocks.lookupOxyUsers.mockImplementation(async (...args) => {
      await held;
      return answer?.(...args);
    });

    const handled = createPostJetstreamHandler({ followed: async () => new Set<string>() }).handle(
      rkeys.map((rkey) => commit(STRANGER, 'delete', rkey)),
    );
    await vi.waitFor(() => expect(mocks.lookupOxyUsers).toHaveBeenCalledTimes(rkeys.length));
    release();
    await handled;
  });

  it('puts an account back in the periodic read when its post could not be stored', async () => {
    config.federation.followedPollBackoff = 'enforce';
    const lastRead = new Date();
    await seedActor(scope, {
      protocol: 'atproto',
      uri: FOLLOWED,
      username: 'followed',
      lastOutboxSyncAt: lastRead,
    });
    const created = commit(FOLLOWED, 'create', 'late');
    mocks.importPostsByUri.mockResolvedValue({
      created: 0,
      createdUris: [],
      missed: [created.uri],
      unhydrated: [],
    });

    await createPostJetstreamHandler({ followed: async () => new Set([FOLLOWED]) }).handle([
      created,
    ]);

    expect((await readActor(FOLLOWED))?.lastOutboxSyncAt?.getUTCFullYear()).toBeLessThan(2000);
  });

  it('puts a followed account back in the periodic read when the stream gave up on its post', async () => {
    config.federation.followedPollBackoff = 'enforce';
    await seedActor(scope, {
      protocol: 'atproto',
      uri: FOLLOWED,
      username: 'followed',
      lastOutboxSyncAt: new Date(),
    });
    const handler = createPostJetstreamHandler({ followed: async () => new Set([FOLLOWED]) });

    await handler.skipped?.([
      commit(FOLLOWED, 'create', 'poison'),
      commit(STRANGER, 'create', 'x'),
    ]);

    expect((await readActor(FOLLOWED))?.lastOutboxSyncAt?.getUTCFullYear()).toBeLessThan(2000);
  });
});
