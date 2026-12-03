/**
 * `casualty_snapshots` reads and writes: the figures a topic context notice
 * states (see `db/schema/casualtySnapshots.ts`).
 *
 * Snapshots are only ever inserted; a read is "the newest one of a series".
 */

import { and, desc, eq } from 'drizzle-orm';
import { getDb } from '../postgres';
import { casualtySnapshots } from '../schema/casualtySnapshots';

export interface CasualtySnapshot {
  source: string;
  killed: number;
  children: number;
  injured: number;
  /** ISO date the killed and injured counts describe. */
  lastUpdate: string;
  /** ISO date the children count describes. */
  childrenLastUpdate: string;
  fetchedAt: Date;
}

export interface NewCasualtySnapshot {
  series: string;
  source: string;
  killed: number;
  children: number;
  injured: number;
  lastUpdate: string;
  payloadHash: string;
}

/** The newest snapshot of `series`, by the day it describes and then when it was fetched. */
export async function latestCasualtySnapshot(series: string): Promise<CasualtySnapshot | null> {
  const [row] = await getDb()
    .select()
    .from(casualtySnapshots)
    .where(eq(casualtySnapshots.series, series))
    .orderBy(desc(casualtySnapshots.lastUpdate), desc(casualtySnapshots.fetchedAt))
    .limit(1);
  if (!row) return null;
  return {
    source: row.source,
    killed: row.killed,
    children: row.children,
    injured: row.injured,
    lastUpdate: row.lastUpdate,
    childrenLastUpdate: row.childrenLastUpdate ?? row.lastUpdate,
    fetchedAt: row.fetchedAt,
  };
}

/** When the newest snapshot supplied by `source` was fetched, or `null` if none was. */
export async function lastFetchedAt(series: string, source: string): Promise<Date | null> {
  const [row] = await getDb()
    .select({ fetchedAt: casualtySnapshots.fetchedAt })
    .from(casualtySnapshots)
    .where(and(eq(casualtySnapshots.series, series), eq(casualtySnapshots.source, source)))
    .orderBy(desc(casualtySnapshots.fetchedAt))
    .limit(1);
  return row?.fetchedAt ?? null;
}

/** Stores one snapshot as a row of its own. */
export async function insertCasualtySnapshot(snapshot: NewCasualtySnapshot): Promise<void> {
  await getDb().insert(casualtySnapshots).values(snapshot);
}
