/**
 * The daily account activity rollup against real Postgres rows: it summarises
 * every day it rolls (zeros included) up to yesterday, only for tracked
 * accounts, and never goes back past the raw telemetry it can still read.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { asc, eq, inArray } from 'drizzle-orm';
import { closePostgres, connectPostgres, type Database } from '../db/postgres';
import {
  accountActivityDaily,
  accountActivityRollupAccounts,
} from '../db/schema/accountActivityDaily';
import { feedInteractions } from '../db/schema/feeds';
import { postAuthorships } from '../db/schema/postContent';
import { posts } from '../db/schema/posts';
import {
  ROLLUP_RAW_FLOOR_DAYS,
  rollAccountActivity,
  runAccountActivityRollup,
} from '../services/engagement/accountActivityRollup';

const DAY = 24 * 60 * 60 * 1000;
// Mid-day, so "two days ago" and "today" are unambiguous UTC days.
const now = new Date(Date.UTC(2026, 11, 2, 12));
const day = (offset: number) => new Date(now.getTime() - offset * DAY).toISOString().slice(0, 10);

let db: Database;
const accounts: string[] = [];
const postIds: string[] = [];

async function account(): Promise<string> {
  const id = `rollup-${randomUUID()}`;
  accounts.push(id);
  return id;
}

beforeAll(async () => {
  db = await connectPostgres();
});

afterEach(async () => {
  if (postIds.length > 0) {
    await db.delete(feedInteractions).where(inArray(feedInteractions.postUri, postIds));
    await db.delete(posts).where(inArray(posts.id, postIds.splice(0)));
  }
  const ids = accounts.splice(0);
  await db.delete(accountActivityDaily).where(inArray(accountActivityDaily.oxyUserId, ids));
  await db
    .delete(accountActivityRollupAccounts)
    .where(inArray(accountActivityRollupAccounts.oxyUserId, ids));
});

afterAll(async () => {
  await closePostgres();
});

describe('rollAccountActivity', () => {
  it('summarises each day up to yesterday, zeros included, and advances rolled_through', async () => {
    const owner = await account();
    const [post] = await db
      .insert(posts)
      .values({ oxyUserId: owner, type: 'text', visibility: 'public', status: 'published' })
      .returning({ id: posts.id, createdAt: posts.createdAt });
    postIds.push(post.id);
    await db.insert(postAuthorships).values({
      postId: post.id,
      oxyUserId: owner,
      role: 'owner',
      status: 'accepted',
      postCreatedAt: post.createdAt,
    });
    await db.insert(feedInteractions).values(
      (
        [
          ['viewer-a', 2],
          ['viewer-a', 2],
          ['viewer-b', 2],
          [owner, 2], // the author's own: excluded
          ['viewer-c', 0], // today: left to the raw read
        ] as const
      ).map(([viewer, offset]) => ({
        userId: viewer,
        feedDescriptor: 'for_you',
        postUri: post.id,
        event: 'impression' as const,
        createdAt: new Date(now.getTime() - offset * DAY),
      })),
    );
    await db
      .insert(accountActivityRollupAccounts)
      .values({ oxyUserId: owner, rolledThrough: day(4) });

    expect(await rollAccountActivity(owner, day(4), now)).toBe(3);

    const rows = await db
      .select()
      .from(accountActivityDaily)
      .where(eq(accountActivityDaily.oxyUserId, owner))
      .orderBy(asc(accountActivityDaily.day));
    expect(rows.map((row) => [row.day, row.impressions, row.views, row.reach])).toEqual([
      [day(3), 0, 0, 0],
      [day(2), 3, 2, 2],
      [day(1), 0, 0, 0],
    ]);
    const [state] = await db
      .select()
      .from(accountActivityRollupAccounts)
      .where(eq(accountActivityRollupAccounts.oxyUserId, owner));
    expect(state.rolledThrough).toBe(day(1));
    // Rolled through yesterday: nothing left until tomorrow.
    expect(await rollAccountActivity(owner, day(1), now)).toBe(0);
  });

  it('starts a first roll at the raw floor, not before', async () => {
    const owner = await account();
    await db.insert(accountActivityRollupAccounts).values({ oxyUserId: owner });

    expect(await rollAccountActivity(owner, null, now)).toBe(ROLLUP_RAW_FLOOR_DAYS);
  });
});

describe('runAccountActivityRollup', () => {
  it('rolls only accounts that asked recently and are behind', async () => {
    const [recent, stale, done] = [await account(), await account(), await account()];
    await db.insert(accountActivityRollupAccounts).values([
      { oxyUserId: recent, requestedAt: now, rolledThrough: day(3) },
      { oxyUserId: stale, requestedAt: new Date(now.getTime() - 40 * DAY), rolledThrough: day(3) },
      { oxyUserId: done, requestedAt: now, rolledThrough: day(1) },
    ]);

    await runAccountActivityRollup(now);

    const rolled = await db
      .select({ oxyUserId: accountActivityDaily.oxyUserId })
      .from(accountActivityDaily)
      .where(inArray(accountActivityDaily.oxyUserId, [recent, stale, done]));
    expect(new Set(rolled.map((row) => row.oxyUserId))).toEqual(new Set([recent]));
  });
});
