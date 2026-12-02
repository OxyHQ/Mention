/**
 * Daily follower history (`account_follower_daily`), against real rows: the
 * last sample of a UTC day wins, backfill copies only real snapshots, and a
 * series never invents a day.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { asc, eq, inArray } from 'drizzle-orm';
import { closePostgres, connectPostgres, type Database } from '../db/postgres';
import { authorFollowerSnapshots } from '../db/schema/discovery';
import { accountFollowerDaily } from '../db/schema/followerHistory';
import {
  backfillFromSnapshots,
  buildFollowerSeries,
  recordFollowerSamples,
} from '../services/accounts/followerHistory';

let db: Database;
const accounts: string[] = [];

function account(): string {
  const id = `oxy-follower-history-${randomUUID()}`;
  accounts.push(id);
  return id;
}

function rowsOf(oxyUserId: string) {
  return db
    .select()
    .from(accountFollowerDaily)
    .where(eq(accountFollowerDaily.oxyUserId, oxyUserId))
    .orderBy(asc(accountFollowerDaily.day));
}

beforeAll(async () => {
  db = await connectPostgres();
});

afterEach(async () => {
  await db.delete(accountFollowerDaily).where(inArray(accountFollowerDaily.oxyUserId, accounts));
  await db
    .delete(authorFollowerSnapshots)
    .where(inArray(authorFollowerSnapshots.oxyUserId, accounts));
  accounts.length = 0;
});

afterAll(async () => {
  await closePostgres();
});

describe('recordFollowerSamples', () => {
  it('keeps the last sample of the UTC day and the account’s request time', async () => {
    const id = account();
    const morning = new Date('2026-11-30T08:00:00.000Z');
    const evening = new Date('2026-11-30T20:00:00.000Z');

    await recordFollowerSamples([{ oxyUserId: id, followers: 10, following: 3 }], morning, {
      requested: true,
    });
    await recordFollowerSamples([{ oxyUserId: id, followers: 12, following: null }], evening);
    // A late-arriving older sample must not overwrite the newer one.
    await recordFollowerSamples(
      [{ oxyUserId: id, followers: 1, following: null }],
      new Date('2026-11-30T09:00:00.000Z'),
    );

    const rows = await rowsOf(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      day: '2026-11-30',
      followers: 12,
      following: null,
      source: 'sample',
      sampledAt: evening,
      requestedAt: morning,
    });
  });
});

describe('backfillFromSnapshots', () => {
  it('copies the last snapshot of each day before the first daily point, once', async () => {
    const id = account();
    await db.insert(authorFollowerSnapshots).values([
      { oxyUserId: id, followerCount: 5, at: new Date('2026-11-27T02:00:00.000Z') },
      { oxyUserId: id, followerCount: 7, at: new Date('2026-11-27T20:00:00.000Z') },
      { oxyUserId: id, followerCount: 8, at: new Date('2026-11-29T10:00:00.000Z') },
      // Same day as the first daily point: the daily sample already covers it.
      { oxyUserId: id, followerCount: 99, at: new Date('2026-11-30T01:00:00.000Z') },
    ]);
    await recordFollowerSamples(
      [{ oxyUserId: id, followers: 9, following: null }],
      new Date('2026-11-30T12:00:00.000Z'),
    );

    expect(await backfillFromSnapshots(id)).toBe(2);
    expect(await backfillFromSnapshots(id)).toBe(0);

    const rows = await rowsOf(id);
    expect(rows.map(({ day, followers, source }) => ({ day, followers, source }))).toEqual([
      { day: '2026-11-27', followers: 7, source: 'snapshot' },
      { day: '2026-11-29', followers: 8, source: 'snapshot' },
      { day: '2026-11-30', followers: 9, source: 'sample' },
    ]);
  });
});

describe('buildFollowerSeries', () => {
  it('prices change against the previous day only and never fills a gap', () => {
    const series = buildFollowerSeries(
      [
        { day: '2026-11-26', followers: 4, source: 'snapshot' },
        { day: '2026-11-27', followers: 7, source: 'snapshot' },
        { day: '2026-11-29', followers: 6, source: 'sample' },
        { day: '2026-11-30', followers: 9, source: 'sample' },
      ],
      '2026-11-27',
    );
    expect(series).toEqual([
      { date: '2026-11-27', followers: 7, change: 3, source: 'snapshot' },
      { date: '2026-11-29', followers: 6, change: null, source: 'sample' },
      { date: '2026-11-30', followers: 9, change: 3, source: 'sample' },
    ]);
  });
});
