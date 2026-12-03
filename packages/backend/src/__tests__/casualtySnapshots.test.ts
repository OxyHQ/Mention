/**
 * The casualty snapshots against real Postgres rows: the migration's seed is the
 * first thing served, a stored snapshot takes over, and a snapshot of a series
 * never answers for another.
 */

import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { closePostgres, connectPostgres, type Database } from '../db/postgres';
import { casualtySnapshots } from '../db/schema/casualtySnapshots';
import {
  insertCasualtySnapshot,
  lastFetchedAt,
  latestCasualtySnapshot,
} from '../db/topicContext/casualtySnapshotRepository';

const SERIES = 'example-series';
let db: Database;

beforeAll(async () => {
  db = await connectPostgres();
});

afterEach(async () => {
  await db.delete(casualtySnapshots).where(eq(casualtySnapshots.series, SERIES));
});

afterAll(async () => {
  await closePostgres();
});

const snapshot = (overrides: Partial<Parameters<typeof insertCasualtySnapshot>[0]> = {}) => ({
  series: SERIES,
  source: 'example-api',
  killed: 10,
  children: 2,
  injured: 30,
  lastUpdate: '2026-03-04',
  payloadHash: 'a'.repeat(64),
  ...overrides,
});

describe('casualty_snapshots', () => {
  it('is seeded by the migration with the OCHA figures of 18 Nov 2026', async () => {
    expect(await latestCasualtySnapshot('gaza')).toMatchObject({
      source: 'ocha',
      killed: 74710,
      children: 21976,
      injured: 176131,
      lastUpdate: '2026-11-18',
      childrenLastUpdate: '2026-10-07',
    });
  });

  it('serves the newest snapshot by the day it describes, then by when it was fetched', async () => {
    await insertCasualtySnapshot(snapshot({ killed: 1, lastUpdate: '2026-03-03' }));
    await insertCasualtySnapshot(snapshot({ killed: 2, lastUpdate: '2026-03-04' }));
    await insertCasualtySnapshot(snapshot({ killed: 3, lastUpdate: '2026-03-04' }));
    expect((await latestCasualtySnapshot(SERIES))?.killed).toBe(3);
  });

  it('takes the children day from the killed day when it has none of its own', async () => {
    await insertCasualtySnapshot(snapshot());
    expect(await latestCasualtySnapshot(SERIES)).toMatchObject({
      lastUpdate: '2026-03-04',
      childrenLastUpdate: '2026-03-04',
    });
  });

  it('answers nothing for a series with no snapshot', async () => {
    expect(await latestCasualtySnapshot('no-such-series')).toBeNull();
  });

  it('reports when a source last supplied a snapshot', async () => {
    expect(await lastFetchedAt(SERIES, 'example-api')).toBeNull();
    await insertCasualtySnapshot(snapshot());
    expect(await lastFetchedAt(SERIES, 'example-api')).toBeInstanceOf(Date);
    expect(await lastFetchedAt(SERIES, 'another-source')).toBeNull();
  });

  it('refuses a negative count', async () => {
    await expect(insertCasualtySnapshot(snapshot({ killed: -1 }))).rejects.toThrow();
  });
});
