/**
 * `repairPostCounters` against real rows: it re-derives the reply and repost
 * counters by the definition the live writes maintain, writes nothing unless told
 * to, resumes where it stopped, and cannot overwrite a count a live write is
 * moving at the same moment.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { PostType, PostVisibility } from '@mention/shared-types';
import { eq, sql } from 'drizzle-orm';

import { findAdminScriptCursor } from '../../db/adminScripts/adminScriptStateRepository';
import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { insertPostRecord } from '../../db/posts/postRepository';
import { posts } from '../../db/schema/posts';
import { clearAdminScriptCursor } from '../../scripts/lib/adminScriptCursor';
import { repairPostCounters } from '../../scripts/repairPostCounters';
import { clearServiceScope, seedPost, serviceScope, trackPost } from '../helpers/serviceFixtures';

const SCRIPT = 'repairPostCounters';
const scope = serviceScope('repair-post-counters');

const root = () => seedPost(scope, { oxyUserId: scope.user('root') });
const reply = (parentPostId: string) =>
  seedPost(scope, { oxyUserId: scope.user('replier'), parentPostId });
const repost = (boostOf: string, label: string, activityId?: string) =>
  seedPost(scope, {
    oxyUserId: scope.user(label),
    type: PostType.REPOST,
    content: {},
    boostOf,
    ...(activityId
      ? { federation: { activityId, actorUri: 'https://remote.example/users/r' } }
      : {}),
  });

async function store(postId: string, comments: number, reposts: number, federated: number) {
  await getDb()
    .update(posts)
    .set({
      statsCommentsCount: comments,
      statsRepostsCount: reposts,
      statsFederatedRepostsCount: federated,
    })
    .where(eq(posts.id, postId));
}

async function readRow(postId: string) {
  const [row] = await getDb()
    .select({
      comments: posts.statsCommentsCount,
      reposts: posts.statsRepostsCount,
      federated: posts.statsFederatedRepostsCount,
      updatedAt: posts.updatedAt,
    })
    .from(posts)
    .where(eq(posts.id, postId));
  return row;
}

/** One post counted too high, one too low, one right: two replies, two reposts each. */
async function seedCorpus() {
  const ids: string[] = [];
  const targets = [];
  for (const label of ['high', 'low', 'right']) {
    const target = await root();
    const rows = [
      await reply(target.id),
      await reply(target.id),
      await repost(target.id, `${label}-native`),
      await repost(target.id, `${label}-remote`, `https://remote.example/a/${randomUUID()}`),
    ];
    targets.push(target.id);
    ids.push(target.id, ...rows.map((row) => row.id));
  }
  const [high, low, right] = targets;
  await store(high, 5, 4, 3);
  await store(low, 0, 1, 0);
  return { ids, high, low, right };
}

beforeAll(async () => {
  await connectPostgres();
});

afterEach(async () => {
  await clearAdminScriptCursor(SCRIPT, 'posts');
  await clearServiceScope(scope);
});

afterAll(async () => {
  await closePostgres();
});

describe('repairPostCounters', () => {
  it('reports the drift by direction and writes nothing by default', async () => {
    const { ids, high, low } = await seedCorpus();

    const result = await repairPostCounters({ postIds: ids });

    expect(result).toMatchObject({
      scanned: ids.length,
      drifted: 2,
      repaired: 0,
      passCompleted: true,
      drift: {
        comments: { over: 1, excess: 3, under: 1, shortfall: 2 },
        reposts: { over: 1, excess: 2, under: 1, shortfall: 1 },
        federatedReposts: { over: 1, excess: 2, under: 1, shortfall: 1 },
      },
    });
    expect(await readRow(high)).toMatchObject({ comments: 5, reposts: 4, federated: 3 });
    expect(await readRow(low)).toMatchObject({ comments: 0, reposts: 1, federated: 0 });
    expect(await findAdminScriptCursor(SCRIPT, 'posts')).toBeNull();
  });

  it('writes the rows’ own numbers, leaves updated_at, and finds nothing a second time', async () => {
    const { ids, high, low, right } = await seedCorpus();
    const before = await Promise.all([high, low, right].map(readRow));

    const first = await repairPostCounters({ postIds: ids, dryRun: false });
    const second = await repairPostCounters({ postIds: ids, dryRun: false });

    expect(first).toMatchObject({ drifted: 2, repaired: 2 });
    expect(second).toMatchObject({ scanned: ids.length, drifted: 0, repaired: 0 });
    for (const [index, id] of [high, low, right].entries()) {
      expect(await readRow(id)).toEqual({
        comments: 2,
        reposts: 2,
        federated: 1,
        updatedAt: before[index].updatedAt,
      });
    }
  });

  it('resumes a live run from its stored cursor, then starts a new pass', async () => {
    const { ids } = await seedCorpus();
    const run = (limit?: number) =>
      repairPostCounters({ postIds: ids, dryRun: false, batchSize: 2, limit });

    const first = await run(4);
    expect(first).toMatchObject({ scanned: 4, passCompleted: false });
    expect(await findAdminScriptCursor(SCRIPT, 'posts')).toMatchObject({
      cursor: [...ids].sort()[3],
      scanned: 4,
    });

    const second = await run();
    expect(second).toMatchObject({ scanned: ids.length - 4, passCompleted: true });
    expect(first.repaired + second.repaired).toBe(2);

    expect(await run()).toMatchObject({ scanned: ids.length, passCompleted: true });
  });

  it('counts a reply that commits while it is repairing the same post', async () => {
    const target = await root();
    await reply(target.id);
    await store(target.id, 7, 0, 0);
    let repair: ReturnType<typeof repairPostCounters> | undefined;

    await getDb().transaction(async (tx) => {
      // A live reply: its row and the parent's count, not yet committed.
      const late = await insertPostRecord(
        {
          oxyUserId: scope.user('late'),
          authorship: [{ oxyUserId: scope.user('late'), role: 'owner', status: 'accepted' }],
          type: PostType.TEXT,
          visibility: PostVisibility.PUBLIC,
          status: 'published',
          content: {},
          parentPostId: target.id,
        },
        tx,
      );
      trackPost(scope, late.id);
      repair = repairPostCounters({ postIds: [target.id], dryRun: false });
      await waitUntilBlocked();
    });
    await repair;

    expect((await readRow(target.id)).comments).toBe(2);
  });
});

/** Until some backend of this database is waiting on a row lock. */
async function waitUntilBlocked(): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const [row] = await getDb().execute<{ waiting: number }>(sql`
      select count(*)::int as waiting from pg_stat_activity
      where datname = current_database() and wait_event_type = 'Lock'
    `);
    if (Number(row?.waiting ?? 0) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('the repair never waited for the live write');
}
