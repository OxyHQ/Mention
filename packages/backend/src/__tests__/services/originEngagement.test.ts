/**
 * `post_origin_engagement` and `likes.provenance`, against REAL Postgres rows:
 * what the migrations created, which vote is marked as mirrored, and that
 * `local_likes` follows exactly the upvotes made on Mention, through every writer
 * of `likes` and beside a row being created.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';

import { closePostgres, connectPostgres, type Database, type Transaction } from '../../db/postgres';
import { likes, postOriginEngagement } from '../../db/schema/engagement';
import { posts } from '../../db/schema/posts';
import { moveOriginLocalLikes } from '../../db/posts/originEngagementRepository';
import { assertPostsSafeToDelete } from '../../scripts/lib/adminDeletionPreflight';
import { removeAccountLikes } from '../../services/engagement/accountRelationshipRemoval';
import {
  materializeEngagementRelationship,
  materializeEngagementTombstone,
  removeVoteCommand,
  votePostCommand,
} from '../../services/engagement/PostEngagementCommandService';

const PREFIX = 'oxy-origin-engagement-';
const ALICE = `${PREFIX}alice`;
const BOB = `${PREFIX}bob`;
const CARLA = `${PREFIX}carla`;

/** What an observation of the origin wrote. No writer of `likes` may change it. */
const OBSERVED = {
  source: 'activitypub' as const,
  likes: 100,
  reposts: 40,
  replies: 7,
  quotes: null,
  includedLikes: 2,
  includedReposts: 1,
  observedAt: new Date('2026-11-01T00:00:00.000Z'),
  missCount: 0,
};

let db: Database;
const createdPostIds: string[] = [];

async function seedPost(): Promise<string> {
  const [post] = await db
    .insert(posts)
    .values({ oxyUserId: `${PREFIX}author` })
    .returning({ id: posts.id });
  if (!post) throw new Error('Failed to seed a post');
  createdPostIds.push(post.id);
  return post.id;
}

/** A post whose origin has been read, with the local count a creator found. */
async function seedObservedPost(localLikes = 0): Promise<string> {
  const postId = await seedPost();
  await db.insert(postOriginEngagement).values({ postId, ...OBSERVED, localLikes });
  return postId;
}

async function originRow(postId: string) {
  const [row] = await db
    .select()
    .from(postOriginEngagement)
    .where(eq(postOriginEngagement.postId, postId));
  return row;
}

async function localLikes(postId: string): Promise<number | undefined> {
  return (await originRow(postId))?.localLikes;
}

/** Everything but `local_likes` is still what the observation wrote. */
async function expectTotalsUntouched(postId: string): Promise<void> {
  expect(await originRow(postId)).toMatchObject(OBSERVED);
}

async function provenanceOf(postId: string, userId: string): Promise<string | null | undefined> {
  const [row] = await db
    .select({ provenance: likes.provenance })
    .from(likes)
    .where(and(eq(likes.postId, postId), eq(likes.userId, userId)));
  return row?.provenance;
}

async function storedLikes(postId: string): Promise<number> {
  const [row] = await db
    .select({ likes: posts.statsLikesCount })
    .from(posts)
    .where(eq(posts.id, postId));
  return row?.likes ?? -1;
}

/**
 * Create the origin row the way the repository's module comment requires, holding
 * the post's lock while `contender` starts and is seen waiting for it.
 */
async function createRowWhile(postId: string, contender: () => Promise<unknown>): Promise<void> {
  let contending: Promise<unknown> | undefined;
  await db.transaction(async (tx: Transaction) => {
    await tx.execute(sql`select id from posts where id = ${postId} for no key update`);
    const [holder] = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
    contending = contender();
    await vi.waitFor(
      async () => {
        // Blocked by THIS transaction: other files share the database.
        const [row] = await db.execute<{ waiting: number }>(sql`
          select count(*)::int as waiting from pg_stat_activity
          where ${Number(holder?.pid)} = any(pg_blocking_pids(pid))
        `);
        expect(Number(row?.waiting)).toBeGreaterThan(0);
      },
      { timeout: 10_000, interval: 10 },
    );
    const local = await tx
      .select({ id: likes.id })
      .from(likes)
      .where(and(eq(likes.postId, postId), eq(likes.value, 1), isNull(likes.provenance)));
    await tx.insert(postOriginEngagement).values({ postId, ...OBSERVED, localLikes: local.length });
  });
  await contending;
}

beforeAll(async () => {
  db = await connectPostgres();
});

afterEach(async () => {
  if (createdPostIds.length > 0) {
    await db.delete(posts).where(inArray(posts.id, createdPostIds.splice(0)));
  }
});

afterAll(async () => {
  await closePostgres();
});

describe('what the migrations created', () => {
  it('leaves room for HOT updates: fillfactor 80 and no index but the primary key', async () => {
    const [table] = await db.execute<{ options: string[] }>(sql`
      select reloptions as options from pg_class where oid = 'post_origin_engagement'::regclass
    `);
    expect(table?.options).toContain('fillfactor=80');
    const indexes = await db.execute<{ indexname: string }>(sql`
      select indexname from pg_indexes where tablename = 'post_origin_engagement'
    `);
    expect(indexes.map((index) => index.indexname)).toEqual(['post_origin_engagement_pkey']);
  });

  it('adds no trigger or index on posts for it', async () => {
    const rows = await db.execute<{ name: string }>(sql`
      select tgname as name from pg_trigger
      where tgrelid = 'posts'::regclass and tgname ilike '%origin_engagement%'
      union all
      select indexname from pg_indexes
      where tablename = 'posts' and indexdef ilike '%origin_engagement%'
    `);
    expect([...rows]).toEqual([]);
  });

  it('leaves both checks validated', async () => {
    const checks = await db.execute<{ name: string; validated: boolean }>(sql`
      select conname as name, convalidated as validated from pg_constraint
      where conname in ('likes_provenance_check', 'post_origin_engagement_counts_check')
      order by conname
    `);
    expect([...checks]).toEqual([
      { name: 'likes_provenance_check', validated: true },
      { name: 'post_origin_engagement_counts_check', validated: true },
    ]);
  });

  it('keeps an unknown total NULL and refuses a negative one or an unknown source', async () => {
    const postId = await seedPost();
    await db.insert(postOriginEngagement).values({ postId, source: 'x', observedAt: new Date() });
    expect(await originRow(postId)).toMatchObject({
      likes: null,
      reposts: null,
      replies: null,
      quotes: null,
      includedLikes: 0,
      includedReposts: 0,
      localLikes: 0,
      missCount: 0,
    });

    const set = (values: Partial<typeof postOriginEngagement.$inferInsert>) =>
      db.update(postOriginEngagement).set(values).where(eq(postOriginEngagement.postId, postId));
    await expect(set({ likes: -1 })).rejects.toThrow();
    await expect(set({ quotes: -1 })).rejects.toThrow();
    await expect(set({ localLikes: -1 })).rejects.toThrow();
    await expect(set({ source: 'other' as 'x' })).rejects.toThrow();
    await expect(
      db.insert(likes).values({ postId, userId: ALICE, provenance: 'elsewhere' as 'origin' }),
    ).rejects.toThrow();
  });

  it('removes the row with its post', async () => {
    const postId = await seedObservedPost();

    await db.delete(posts).where(eq(posts.id, postId));

    expect(await originRow(postId)).toBeUndefined();
  });
});

describe('the deletion preflight', () => {
  it('refuses a post with an origin row until a caller says the cascade may take it', async () => {
    const postId = await seedObservedPost();

    await expect(assertPostsSafeToDelete('origin-test', [{ id: postId }])).rejects.toThrow(
      'post_origin_engagement.post_id',
    );
    await expect(
      assertPostsSafeToDelete('origin-test', [{ id: postId }], {
        removedByCascade: ['post_origin_engagement.post_id'],
      }),
    ).resolves.toBeUndefined();
  });
});

describe('a vote made on Mention', () => {
  it('is stored with no provenance and moves local_likes with it', async () => {
    const postId = await seedObservedPost();

    await votePostCommand({ postId, userId: ALICE, value: 1 });
    expect(await provenanceOf(postId, ALICE)).toBeNull();
    expect(await localLikes(postId)).toBe(1);

    // A repeat writes nothing.
    await votePostCommand({ postId, userId: ALICE, value: 1 });
    expect(await localLikes(postId)).toBe(1);

    await votePostCommand({ postId, userId: BOB, value: 1 });
    expect(await localLikes(postId)).toBe(2);

    await removeVoteCommand({ postId, userId: ALICE });
    await removeVoteCommand({ postId, userId: ALICE });
    expect(await localLikes(postId)).toBe(1);
    await expectTotalsUntouched(postId);
  });

  it('counts only upvotes: a downvote, a switch and its removal', async () => {
    const postId = await seedObservedPost();

    await votePostCommand({ postId, userId: ALICE, value: -1 });
    expect(await localLikes(postId)).toBe(0);
    await removeVoteCommand({ postId, userId: ALICE });
    expect(await localLikes(postId)).toBe(0);

    await votePostCommand({ postId, userId: ALICE, value: -1 });
    await votePostCommand({ postId, userId: ALICE, value: 1 });
    expect(await localLikes(postId)).toBe(1);
    await votePostCommand({ postId, userId: ALICE, value: -1 });
    expect(await localLikes(postId)).toBe(0);
    await expectTotalsUntouched(postId);
  });

  it('writes no origin row for a post that has none', async () => {
    const postId = await seedPost();

    await votePostCommand({ postId, userId: ALICE, value: 1 });
    await removeVoteCommand({ postId, userId: ALICE });
    await votePostCommand({ postId, userId: BOB, value: 1 });
    await removeAccountLikes(BOB, 10);

    expect(await originRow(postId)).toBeUndefined();
    expect(await storedLikes(postId)).toBe(0);
  });

  it('counts two concurrent switches of one vote once', async () => {
    const postId = await seedObservedPost();
    await votePostCommand({ postId, userId: ALICE, value: -1 });

    const results = await Promise.all(
      Array.from({ length: 4 }, () => votePostCommand({ postId, userId: ALICE, value: 1 })),
    );

    expect(results.filter((result) => result.changed)).toHaveLength(1);
    expect(await storedLikes(postId)).toBe(1);
    expect(await localLikes(postId)).toBe(1);
  });
});

describe('a vote mirrored from the origin', () => {
  it('is marked as such and leaves local_likes alone, arriving and leaving', async () => {
    const postId = await seedObservedPost();

    await materializeEngagementRelationship({ kind: 'like', userId: ALICE, postId });
    expect(await provenanceOf(postId, ALICE)).toBe('origin');
    expect(await storedLikes(postId)).toBe(1);
    expect(await localLikes(postId)).toBe(0);

    await materializeEngagementTombstone({ kind: 'like', userId: ALICE, postId });
    expect(await storedLikes(postId)).toBe(0);
    expect(await localLikes(postId)).toBe(0);
    await expectTotalsUntouched(postId);
  });

  it('does not repaint a vote already made on Mention', async () => {
    const postId = await seedObservedPost();
    await votePostCommand({ postId, userId: ALICE, value: 1 });

    await materializeEngagementRelationship({ kind: 'like', userId: ALICE, postId });

    expect(await provenanceOf(postId, ALICE)).toBeNull();
    expect(await localLikes(postId)).toBe(1);
  });

  it('stays mirrored when liked again here, and becomes Mention’s when changed here', async () => {
    const postId = await seedObservedPost();
    await materializeEngagementRelationship({ kind: 'like', userId: ALICE, postId });

    await votePostCommand({ postId, userId: ALICE, value: 1 });
    expect(await provenanceOf(postId, ALICE)).toBe('origin');
    expect(await localLikes(postId)).toBe(0);

    await votePostCommand({ postId, userId: ALICE, value: -1 });
    expect(await provenanceOf(postId, ALICE)).toBeNull();
    expect(await localLikes(postId)).toBe(0);

    await votePostCommand({ postId, userId: ALICE, value: 1 });
    expect(await localLikes(postId)).toBe(1);
    // The mirrored vote was withdrawn once: the total holds one Mention now owns.
    expect(await originRow(postId)).toMatchObject({
      ...OBSERVED,
      includedLikes: OBSERVED.includedLikes + 1,
    });
  });

  it('is removed on Mention without moving local_likes', async () => {
    const postId = await seedObservedPost(1);
    await materializeEngagementRelationship({ kind: 'like', userId: ALICE, postId });

    await removeVoteCommand({ postId, userId: ALICE });

    expect(await localLikes(postId)).toBe(1);
    expect((await originRow(postId))?.includedLikes).toBe(OBSERVED.includedLikes + 1);
  });

  it('takes a vote made here off local_likes when the retraction matches one', async () => {
    const postId = await seedObservedPost();
    await votePostCommand({ postId, userId: ALICE, value: 1 });

    await materializeEngagementTombstone({ kind: 'like', userId: ALICE, postId });

    expect(await localLikes(postId)).toBe(0);
    await expectTotalsUntouched(postId);
  });
});

describe('removing every like an account left', () => {
  it('takes only the upvotes made on Mention off local_likes, over several batches', async () => {
    const madeHere = await seedObservedPost();
    const mirrored = await seedObservedPost(3);
    const downvoted = await seedObservedPost(3);
    const withoutRow = await seedPost();
    await votePostCommand({ postId: madeHere, userId: CARLA, value: 1 });
    await votePostCommand({ postId: madeHere, userId: BOB, value: 1 });
    await materializeEngagementRelationship({ kind: 'like', userId: CARLA, postId: mirrored });
    await votePostCommand({ postId: downvoted, userId: CARLA, value: -1 });
    await votePostCommand({ postId: withoutRow, userId: CARLA, value: 1 });

    expect(await removeAccountLikes(CARLA, 3)).toBe(4);
    expect(await removeAccountLikes(CARLA, 3)).toBe(0);

    expect(await localLikes(madeHere)).toBe(1);
    expect(await localLikes(mirrored)).toBe(3);
    expect(await localLikes(downvoted)).toBe(3);
    expect(await originRow(withoutRow)).toBeUndefined();
    expect(await storedLikes(madeHere)).toBe(1);
    await expectTotalsUntouched(madeHere);
  });

  it('moves several posts in one batch', async () => {
    const first = await seedObservedPost();
    const second = await seedObservedPost();
    await votePostCommand({ postId: first, userId: CARLA, value: 1 });
    await votePostCommand({ postId: second, userId: CARLA, value: 1 });

    await removeAccountLikes(CARLA, 100);

    expect(await localLikes(first)).toBe(0);
    expect(await localLikes(second)).toBe(0);
  });
});

describe('local_likes beside a row being created', () => {
  it('counts a like that commits after the creator has counted', async () => {
    const postId = await seedPost();

    await createRowWhile(postId, () => votePostCommand({ postId, userId: ALICE, value: 1 }));

    expect(await localLikes(postId)).toBe(1);
  });

  it('takes back an unlike that commits after the creator has counted', async () => {
    const postId = await seedPost();
    await votePostCommand({ postId, userId: ALICE, value: 1 });

    await createRowWhile(postId, () => removeVoteCommand({ postId, userId: ALICE }));

    expect(await localLikes(postId)).toBe(0);
  });

  it('takes back a bulk removal that commits after the creator has counted', async () => {
    const postId = await seedPost();
    await votePostCommand({ postId, userId: CARLA, value: 1 });

    await createRowWhile(postId, () => removeAccountLikes(CARLA, 10));

    expect(await localLikes(postId)).toBe(0);
  });
});

describe('moveOriginLocalLikes', () => {
  it('never drives the count below zero', async () => {
    const postId = await seedObservedPost(1);

    await db.transaction((tx) => moveOriginLocalLikes([{ postId, delta: -5 }], tx));

    expect(await localLikes(postId)).toBe(0);
  });
});
