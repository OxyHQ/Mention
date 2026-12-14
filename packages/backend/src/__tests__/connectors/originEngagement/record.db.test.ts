/**
 * What an observation of an origin writes to `post_origin_engagement`, against
 * REAL Postgres rows: the creation obligations (legacy mirrored likes marked
 * before the post is locked, local likes counted under the lock), writing only on
 * change, never erasing a known total, and the invariant that `local_likes`
 * stays right while likes move beside it.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const oxy = vi.hoisted(() => ({ lookupMany: vi.fn(), sharing: vi.fn() }));

vi.mock('../../../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => ({ users: { lookupMany: oxy.lookupMany } }),
}));
vi.mock('../../../services/federation/fediverseSharing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/federation/fediverseSharing')>()),
  isFediverseSharingEnabled: oxy.sharing,
}));

import { PostType } from '@mention/shared-types';
import { and, eq, sql } from 'drizzle-orm';
import {
  createOriginRow,
  MAX_MISS_COUNT,
  recordOriginMiss,
} from '../../../db/posts/originEngagementRepository';
import { closePostgres, connectPostgres, getDb } from '../../../db/postgres';
import { likes, postOriginEngagement } from '../../../db/schema/engagement';
import { actorKeyPairs, federatedFollows } from '../../../db/schema/federation';
import { BRIDGY_FED_BOT_ACTOR_URI } from '../../../connectors/shared/bridgyActor';
import { posts } from '../../../db/schema/posts';
import type { OriginCounts } from '../../../connectors/originEngagement/counts';
import {
  DELIVERY_GRACE_MS,
  type OriginObservation,
  recordOriginTotals,
} from '../../../connectors/originEngagement/record';
import { deletePostRecord } from '../../../db/posts/postRepository';
import { removeAccountLikes } from '../../../services/engagement/accountRelationshipRemoval';
import {
  materializeEngagementTombstone,
  likePostCommand,
  unlikePostCommand,
} from '../../../services/engagement/PostEngagementCommandService';
import {
  clearFederationScope,
  federationScope,
  seedActor,
  seedFollow,
  seedPost,
} from '../../helpers/federationFixtures';

const scope = federationScope('origin-totals-record');
const ALICE = scope.user('alice');
const BOB = scope.user('bob');
const CARLA = scope.user('carla');
/** Accounts with a remote actor row that Oxy calls federated. */
const REMOTE = scope.user('remote');
const REMOTE_TOO = scope.user('remote-too');
const HOUR = 60 * 60_000;

async function seedImported(createdAt = new Date()): Promise<string> {
  const post = await seedPost(scope, {
    federation: { activityId: `${scope.origin}/notes/${Math.random().toString(36).slice(2)}` },
    createdAt,
  });
  return post.id;
}

/** A like row as it was stored before `provenance`, with its counter. */
async function legacyLike(postId: string, userId: string, value = 1): Promise<void> {
  await getDb()
    .insert(likes)
    .values({ postId, userId, value, createdAt: new Date(0), updatedAt: new Date(0) });
  if (value === 1) {
    await getDb()
      .update(posts)
      .set({ statsLikesCount: sql`${posts.statsLikesCount} + 1` })
      .where(eq(posts.id, postId));
  }
}

function observe(
  postId: string,
  counts: OriginCounts,
  overrides: Partial<OriginObservation> = {},
): OriginObservation {
  return {
    postId,
    source: 'atproto',
    counts,
    observedAt: new Date(),
    createdAt: new Date(),
    via: 'view',
    ...overrides,
  };
}

const record = async (observation: OriginObservation) =>
  (await recordOriginTotals([observation]))[0].result;

async function rowOf(postId: string) {
  const [row] = await getDb()
    .select()
    .from(postOriginEngagement)
    .where(eq(postOriginEngagement.postId, postId));
  return row;
}

/** The row's physical version: unchanged means nothing was written. */
async function versionOf(postId: string): Promise<string> {
  const [row] = await getDb().execute<{ version: string }>(sql`
    select xmin::text || ':' || ctid::text as version from post_origin_engagement
    where post_id = ${postId}
  `);
  return String(row?.version);
}

async function likeOf(postId: string, userId: string) {
  const [row] = await getDb()
    .select({ provenance: likes.provenance, updatedAt: likes.updatedAt })
    .from(likes)
    .where(and(eq(likes.postId, postId), eq(likes.userId, userId)));
  return row;
}

async function countedLocalLikes(postId: string): Promise<number> {
  const [row] = await getDb().execute<{ count: number }>(sql`
    select count(*)::int as count from likes
    where post_id = ${postId} and value = 1 and provenance is null
  `);
  return Number(row?.count);
}

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(async () => {
  oxy.sharing.mockResolvedValue(true);
  oxy.lookupMany.mockImplementation(async (ids: string[]) => ({
    found: ids.map((id) => ({
      id,
      type: id === REMOTE || id === REMOTE_TOO ? 'federated' : 'local',
    })),
    missing: [],
    failed: [],
  }));
  await seedActor(scope, { username: 'remote', oxyUserId: REMOTE });
  await seedActor(scope, { username: 'remote-too', oxyUserId: REMOTE_TOO });
});

afterEach(async () => {
  await clearFederationScope(scope);
  oxy.sharing.mockReset();
  oxy.lookupMany.mockReset();
});

afterAll(async () => {
  await closePostgres();
});

describe('creating a row', () => {
  it('marks legacy mirrored likes and counts the ones made here', async () => {
    const postId = await seedImported();
    await legacyLike(postId, REMOTE);
    await legacyLike(postId, ALICE);
    await legacyLike(postId, BOB, -1);

    await expect(record(observe(postId, { likes: 50, replies: 2 }))).resolves.toBe('created');

    expect(await rowOf(postId)).toMatchObject({
      source: 'atproto',
      likes: 50,
      reposts: null,
      replies: 2,
      quotes: null,
      localLikes: 1,
      includedLikes: 0,
      includedReposts: 0,
      missCount: 0,
    });
    expect(await likeOf(postId, REMOTE)).toEqual({ provenance: 'origin', updatedAt: new Date(0) });
    expect((await likeOf(postId, ALICE))?.provenance).toBeNull();
    // Asked about the likers from before mirrored votes were marked, outside any lock.
    expect(oxy.lookupMany).toHaveBeenCalledTimes(1);
    expect([...oxy.lookupMany.mock.calls[0][0]].sort()).toEqual([ALICE, REMOTE].sort());
  });

  it.each([
    [
      'Oxy cannot answer for a liker',
      async (ids: string[]) => ({ found: [], missing: [], failed: ids }),
    ],
    [
      'the read throws',
      async () => {
        throw new Error('down');
      },
    ],
  ])('writes nothing when %s', async (_label, answer) => {
    const postId = await seedImported();
    await legacyLike(postId, REMOTE);
    oxy.lookupMany.mockImplementation(answer);

    await expect(record(observe(postId, { likes: 50 }))).resolves.toBe('deferred');

    expect(await rowOf(postId)).toBeUndefined();
    expect((await likeOf(postId, REMOTE))?.provenance).toBeNull();
  });

  it('starts no row for totals of zero, or none at all', async () => {
    const postId = await seedImported();
    await expect(record(observe(postId, { likes: 0, reposts: 0 }))).resolves.toBe('empty');
    await expect(record(observe(postId, {}))).resolves.toBe('empty');
    expect(await rowOf(postId)).toBeUndefined();
  });

  it('answers gone for a deleted post', async () => {
    const postId = await seedImported();
    await deletePostRecord(postId, undefined);
    await expect(record(observe(postId, { likes: 1 }))).resolves.toBe('gone');
  });

  it('takes a like it marks off a row another creator counted it in', async () => {
    const postId = await seedImported();
    await legacyLike(postId, REMOTE);
    await legacyLike(postId, ALICE);
    await getDb()
      .insert(postOriginEngagement)
      .values({ postId, source: 'atproto', likes: 1, localLikes: 2, observedAt: new Date(0) });

    await expect(
      createOriginRow(
        {
          postId,
          source: 'atproto',
          counts: { likes: 9 },
          included: { likes: 0, reposts: 0 },
          observedAt: new Date(),
        },
        [REMOTE],
      ),
    ).resolves.toBe('updated');

    expect(await rowOf(postId)).toMatchObject({ likes: 9, localLikes: 1 });
  });
});

describe('which legacy likes were made here', () => {
  /** Oxy lists no archived or restricted account: neither found nor failed. */
  const listsOnly = (here: readonly string[]) =>
    oxy.lookupMany.mockImplementation(async (ids: string[]) => ({
      found: ids.filter((id) => here.includes(id)).map((id) => ({ id, type: 'local' })),
      missing: ids.filter((id) => !here.includes(id)),
      failed: [],
    }));

  it('takes an account Oxy does not list as mirrored, with or without an actor row', async () => {
    const postId = await seedImported();
    // A gone remote actor still held, and one whose actor row is gone too.
    await legacyLike(postId, REMOTE);
    await legacyLike(postId, scope.user('purged'));
    await legacyLike(postId, ALICE);
    listsOnly([ALICE]);

    await expect(record(observe(postId, { likes: 50 }))).resolves.toBe('created');

    expect((await rowOf(postId))?.localLikes).toBe(1);
    expect((await likeOf(postId, REMOTE))?.provenance).toBe('origin');
    expect((await likeOf(postId, scope.user('purged')))?.provenance).toBe('origin');
    expect((await likeOf(postId, ALICE))?.provenance).toBeNull();
  });

  it.each([
    [
      'a signing key of ours',
      async (userId: string) => {
        await getDb()
          .insert(actorKeyPairs)
          .values({
            oxyUserId: userId,
            publicKeyPem: 'pem',
            keyId: `${scope.origin}/key/${userId}`,
          });
      },
    ],
    [
      'a follow edge held as the local side',
      async (userId: string) => {
        await seedFollow(scope, {
          localUserId: userId,
          remoteActorUri: `${scope.origin}/users/remote`,
          direction: 'outbound',
        });
      },
    ],
  ])('keeps an unlisted account with %s as made here', async (_label, leave) => {
    const postId = await seedImported();
    const restricted = scope.user('restricted');
    await legacyLike(postId, restricted);
    await leave(restricted);
    listsOnly([]);

    await record(observe(postId, { likes: 50 }));

    expect((await rowOf(postId))?.localLikes).toBe(1);
    expect((await likeOf(postId, restricted))?.provenance).toBeNull();
    await getDb().delete(actorKeyPairs).where(eq(actorKeyPairs.oxyUserId, restricted));
    await getDb().delete(federatedFollows).where(eq(federatedFollows.localUserId, restricted));
  });

  it('asks nothing about, and never marks, a vote made since mirrored ones are marked', async () => {
    const postId = await seedImported();
    await likePostCommand({ userId: ALICE, postId });
    listsOnly([]);

    await record(observe(postId, { likes: 50 }));

    expect(oxy.lookupMany).not.toHaveBeenCalled();
    expect((await rowOf(postId))?.localLikes).toBe(1);
    // Even a caller naming the account cannot mark it.
    await createOriginRow(
      {
        postId,
        source: 'atproto',
        counts: { likes: 51 },
        included: { likes: 0, reposts: 0 },
        observedAt: new Date(),
      },
      [ALICE],
    );
    expect((await likeOf(postId, ALICE))?.provenance).toBeNull();
    expect((await rowOf(postId))?.localLikes).toBe(1);
  });
});

describe('updating a row', () => {
  async function seeded(createdAt = new Date()) {
    const postId = await seedImported(createdAt);
    await record(
      observe(
        postId,
        { likes: 10, reposts: 4 },
        { createdAt, observedAt: new Date(Date.now() - 2 * HOUR) },
      ),
    );
    return postId;
  }

  it('writes nothing for the same totals', async () => {
    const postId = await seeded();
    const before = await versionOf(postId);
    await expect(record(observe(postId, { likes: 10, reposts: 4 }))).resolves.toBe('unchanged');
    await expect(record(observe(postId, {}))).resolves.toBe('unchanged');
    expect(await versionOf(postId)).toBe(before);
  });

  it('keeps a total an observation does not carry, and leaves local likes alone', async () => {
    const postId = await seeded();
    await likePostCommand({ userId: ALICE, postId });

    await expect(record(observe(postId, { likes: 12 }))).resolves.toBe('updated');

    expect(await rowOf(postId)).toMatchObject({ likes: 12, reposts: 4, localLikes: 1 });
  });

  it('ignores an observation older than the stored one', async () => {
    const postId = await seeded();
    await expect(record(observe(postId, { likes: 1 }, { observedAt: new Date(0) }))).resolves.toBe(
      'unchanged',
    );
    expect(await rowOf(postId)).toMatchObject({ likes: 10 });
  });

  it('rewrites from imports at most once per interval, unless a total is new', async () => {
    const postId = await seeded();
    await expect(record(observe(postId, { likes: 11 }, { via: 'import' }))).resolves.toBe(
      'throttled',
    );
    await expect(
      record(observe(postId, { likes: 11, replies: 3 }, { via: 'import' })),
    ).resolves.toBe('updated');
    await expect(
      record(
        observe(
          postId,
          { likes: 20 },
          { via: 'import', observedAt: new Date(Date.now() + 7 * HOUR) },
        ),
      ),
    ).resolves.toBe('updated');
    expect(await rowOf(postId)).toMatchObject({ likes: 20, reposts: 4, replies: 3 });
  });

  it('counts misses up to a ceiling, erases nothing, and a read resets them', async () => {
    const postId = await seeded();
    for (let index = 0; index < MAX_MISS_COUNT; index += 1) await recordOriginMiss(postId);
    const atCeiling = await versionOf(postId);
    await recordOriginMiss(postId);
    expect(await versionOf(postId)).toBe(atCeiling);
    expect(await rowOf(postId)).toMatchObject({ likes: 10, reposts: 4, missCount: MAX_MISS_COUNT });

    await expect(record(observe(postId, { likes: 10, reposts: 4 }))).resolves.toBe('updated');
    expect((await rowOf(postId))?.missCount).toBe(0);
  });
});

describe('what an ActivityPub total already includes', () => {
  const later = () => new Date(Date.now() + DELIVERY_GRACE_MS + 1_000);

  async function engaged(): Promise<string> {
    const postId = await seedImported();
    await likePostCommand({ userId: ALICE, postId });
    await likePostCommand({ userId: BOB, postId });
    // A downvote stored before they were retired: never included in a total.
    await getDb().insert(likes).values({ userId: CARLA, postId, value: -1 });
    await seedPost(scope, {
      oxyUserId: ALICE,
      type: PostType.REPOST,
      boostOf: postId,
      content: { text: '' },
    });
    return postId;
  }

  it('is what Mention had time to send, from accounts that share', async () => {
    const postId = await engaged();
    oxy.sharing.mockImplementation(async (id: string) => id !== BOB);

    await record(
      observe(postId, { likes: 30, reposts: 5 }, { source: 'activitypub', observedAt: later() }),
    );

    expect(await rowOf(postId)).toMatchObject({
      localLikes: 2,
      includedLikes: 1,
      includedReposts: 1,
    });
  });

  it('leaves out what was done too recently to have arrived', async () => {
    const postId = await engaged();
    await record(observe(postId, { likes: 30, reposts: 5 }, { source: 'activitypub' }));
    expect(await rowOf(postId)).toMatchObject({ includedLikes: 0, includedReposts: 0 });
  });

  it('is nothing on a network Mention sends nothing to', async () => {
    const postId = await engaged();
    await record(observe(postId, { likes: 30, reposts: 5 }, { observedAt: later() }));
    expect(await rowOf(postId)).toMatchObject({ includedLikes: 0, includedReposts: 0 });
  });

  it('moves with the total it describes, and never alone', async () => {
    const postId = await engaged();
    await record(
      observe(postId, { likes: 30, reposts: 5 }, { source: 'activitypub', observedAt: later() }),
    );
    await unlikePostCommand({ userId: BOB, postId });

    // The reposts alone: what is known about likes stays together.
    await record(
      observe(
        postId,
        { reposts: 6 },
        { source: 'activitypub', observedAt: new Date(later().getTime() + 1_000) },
      ),
    );
    expect(await rowOf(postId)).toMatchObject({ likes: 30, includedLikes: 2, localLikes: 1 });

    await record(
      observe(
        postId,
        { likes: 29 },
        { source: 'activitypub', observedAt: new Date(later().getTime() + 2_000) },
      ),
    );
    expect(await rowOf(postId)).toMatchObject({ likes: 29, includedLikes: 1, localLikes: 1 });
  });
});

describe('what a Bluesky total already includes', () => {
  const later = () => new Date(Date.now() + DELIVERY_GRACE_MS + 1_000);

  async function engaged(activityId: string): Promise<string> {
    const post = await seedPost(scope, { federation: { activityId } });
    // ALICE follows the bridge's actor, so her likes are carried into Bluesky.
    await seedFollow(scope, {
      localUserId: ALICE,
      remoteActorUri: BRIDGY_FED_BOT_ACTOR_URI,
      direction: 'outbound',
    });
    await likePostCommand({ userId: ALICE, postId: post.id });
    await likePostCommand({ userId: BOB, postId: post.id });
    await seedPost(scope, {
      oxyUserId: ALICE,
      type: PostType.REPOST,
      boostOf: post.id,
      content: { text: '' },
    });
    return post.id;
  }

  afterEach(async () => {
    await getDb()
      .delete(federatedFollows)
      .where(eq(federatedFollows.remoteActorUri, BRIDGY_FED_BOT_ACTOR_URI));
  });

  const rkey = () => Math.random().toString(36).slice(2);

  it('counts what the bridge carried for the accounts bridged through it', async () => {
    const postId = await engaged(
      `https://bsky.brid.gy/convert/ap/at://did:plc:abc/app.bsky.feed.post/${rkey()}`,
    );
    await record(observe(postId, { likes: 30, reposts: 5 }, { observedAt: later() }));
    expect(await rowOf(postId)).toMatchObject({
      source: 'atproto',
      localLikes: 2,
      includedLikes: 1,
      includedReposts: 1,
    });
  });

  it('counts nothing on a post stored from Bluesky itself, which is sent nothing', async () => {
    const postId = await engaged(`at://did:plc:abc/app.bsky.feed.post/${rkey()}`);
    await record(observe(postId, { likes: 30, reposts: 5 }, { observedAt: later() }));
    expect(await rowOf(postId)).toMatchObject({ includedLikes: 0, includedReposts: 0 });
  });
});

describe('a post with very many likes made here', () => {
  it('includes every one of them, not the first thousand', async () => {
    const postId = await seedImported();
    const total = 1_203;
    await getDb()
      .insert(likes)
      .values(
        Array.from({ length: total }, (_, index) => ({
          postId,
          userId: scope.user(`many-${index}`),
          value: 1,
        })),
      );
    await record(
      observe(
        postId,
        { likes: 5_000 },
        { source: 'activitypub', observedAt: new Date(Date.now() + DELIVERY_GRACE_MS + 1_000) },
      ),
    );
    expect(await rowOf(postId)).toMatchObject({ localLikes: total, includedLikes: total });
  });
});

describe('local_likes while likes move beside a row being created', () => {
  /** Rounds of real concurrent transactions: on a loaded runner they outlast the 5 s default. */
  const ROUNDS_TIMEOUT_MS = 30_000;

  it('counts a like whose transaction holds the post while the creator waits', async () => {
    const postId = await seedImported();
    let creating: Promise<unknown> | undefined;
    await getDb().transaction(async (tx) => {
      // A writer of `likes` between its two statements: the row, then the counter.
      await tx.insert(likes).values({ postId, userId: ALICE, value: 1 });
      await tx
        .update(posts)
        .set({ statsLikesCount: sql`${posts.statsLikesCount} + 1` })
        .where(eq(posts.id, postId));
      const [holder] = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
      creating = record(observe(postId, { likes: 40 }));
      await vi.waitFor(
        async () => {
          const [row] = await getDb().execute<{ waiting: number }>(sql`
            select count(*)::int as waiting from pg_stat_activity
            where ${Number(holder?.pid)} = any(pg_blocking_pids(pid))
          `);
          expect(Number(row?.waiting)).toBeGreaterThan(0);
        },
        { timeout: 10_000, interval: 10 },
      );
    });
    await expect(creating).resolves.toBe('created');
    expect((await rowOf(postId))?.localLikes).toBe(1);
  });

  it(
    'stays the number of likes made here',
    async () => {
      for (let round = 0; round < 12; round += 1) {
        const postId = await seedImported();
        await legacyLike(postId, REMOTE);
        await legacyLike(postId, REMOTE_TOO);
        await legacyLike(postId, CARLA);

        await Promise.all([
          record(observe(postId, { likes: 40 })),
          likePostCommand({ userId: ALICE, postId }),
          materializeEngagementTombstone({ kind: 'like', userId: REMOTE, postId }),
          record(observe(postId, { likes: 41 })),
          removeAccountLikes(CARLA, 10),
          likePostCommand({ userId: BOB, postId }),
        ]);

        expect((await rowOf(postId))?.localLikes).toBe(await countedLocalLikes(postId));
        expect(await countedLocalLikes(postId)).toBe(2);
      }
    },
    ROUNDS_TIMEOUT_MS,
  );

  it('waits for a deletion holding the post before it locks any like', async () => {
    const postId = await seedImported();
    await legacyLike(postId, REMOTE);
    let creating: Promise<unknown> | undefined;
    // A deletion's first lock: the post, `for update`. Rolled back, so the post stays.
    await getDb()
      .transaction(async (tx) => {
        await tx.select({ id: posts.id }).from(posts).where(eq(posts.id, postId)).for('update');
        const [holder] = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
        creating = record(observe(postId, { likes: 40 }));
        let waiter = 0;
        await vi.waitFor(
          async () => {
            const [row] = await getDb().execute<{ pid: number | null }>(sql`
              select min(pid) as pid from pg_stat_activity
              where ${Number(holder?.pid)} = any(pg_blocking_pids(pid))
            `);
            waiter = Number(row?.pid);
            expect(waiter).toBeGreaterThan(0);
          },
          { timeout: 10_000, interval: 10 },
        );
        // It is queued on the post holding nothing of `likes`, so the deletion's
        // cascade into `likes` cannot be waiting on it: no deadlock to detect.
        const [held] = await getDb().execute<{ count: number }>(sql`
          select count(*)::int as count from pg_locks
          where pid = ${waiter} and relation = 'likes'::regclass and granted
        `);
        expect(Number(held?.count)).toBe(0);
        tx.rollback();
      })
      .catch((error: unknown) => {
        if (!(error instanceof Error) || !/rollback/i.test(error.message)) throw error;
      });
    await expect(creating).resolves.toBe('created');
    expect(await likeOf(postId, REMOTE)).toEqual({ provenance: 'origin', updatedAt: new Date(0) });
  });

  it(
    'survives the post being deleted beside it',
    async () => {
      for (let round = 0; round < 8; round += 1) {
        const postId = await seedImported();
        await legacyLike(postId, REMOTE);
        const [result] = await Promise.all([
          record(observe(postId, { likes: 40 })),
          deletePostRecord(postId, undefined),
        ]);
        expect(['created', 'gone']).toContain(result);
        expect(await rowOf(postId)).toBeUndefined();
      }
    },
    ROUNDS_TIMEOUT_MS,
  );
});
