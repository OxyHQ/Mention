/**
 * What one night of retention has done, shared by every run of it (the leader's
 * job, a task that takes over from it, an operator's one-shot): rows of
 * `admin_script_cursors` named for the night they count (a few a night), so no
 * run of one night can reset another's count.
 *
 * The deletion count is the hard cap: it is locked, read and moved in the same
 * transaction as the deletion it allows (`./removal.ts`), so concurrent runs
 * queue on it and a rolled-back deletion costs nothing.
 */

import { and, eq, sql } from 'drizzle-orm';
import { getDb, type DatabaseOrTransaction, type Transaction } from '../../../db/postgres';
import { adminScriptCursors } from '../../../db/schema/adminScripts';

/** The cursor namespace of every retention run: the script's name. */
export const RETENTION_SCRIPT_NAME = 'pruneFederatedRetention';

type NightCount = 'deleted' | 'scanned' | 'oxy-requests' | 'halted';

const scopeOf = (count: NightCount, night: string): string => `posts:night-${count}:${night}`;

const HALF_DAY_MS = 12 * 60 * 60 * 1000;

/**
 * The night an instant belongs to: the UTC date of the evening before or of the
 * morning itself, so a window that wraps midnight is one night.
 */
export function nightKey(at: Date): string {
  return new Date(at.getTime() - HALF_DAY_MS).toISOString().slice(0, 10);
}

/** Add `amount` to a night's count and return it, holding the row until commit. */
async function addToNight(
  db: DatabaseOrTransaction,
  count: NightCount,
  night: string,
  amount: number,
): Promise<number> {
  const [row] = await db
    .insert(adminScriptCursors)
    .values({
      script: RETENTION_SCRIPT_NAME,
      scope: scopeOf(count, night),
      cursor: night,
      scanned: amount,
    })
    .onConflictDoUpdate({
      target: [adminScriptCursors.script, adminScriptCursors.scope],
      set: {
        scanned: sql`${adminScriptCursors.scanned} + excluded.scanned`,
        updatedAt: new Date(),
      },
    })
    .returning({ total: adminScriptCursors.scanned });
  return row.total;
}

async function readNight(count: NightCount, night: string): Promise<number | null> {
  const [row] = await getDb()
    .select({ total: adminScriptCursors.scanned })
    .from(adminScriptCursors)
    .where(
      and(
        eq(adminScriptCursors.script, RETENTION_SCRIPT_NAME),
        eq(adminScriptCursors.scope, scopeOf(count, night)),
      ),
    );
  return row ? row.total : null;
}

/** Posts deleted this night so far, locking the count for the transaction. */
export async function lockNightDeleted(tx: Transaction, night: string): Promise<number> {
  return addToNight(tx, 'deleted', night, 0);
}

export async function addNightDeleted(tx: Transaction, night: string, n: number): Promise<void> {
  await addToNight(tx, 'deleted', night, n);
}

export async function nightDeleted(night: string): Promise<number> {
  return (await readNight('deleted', night)) ?? 0;
}

export async function addNightScanned(night: string, n: number): Promise<void> {
  await addToNight(getDb(), 'scanned', night, n);
}

export async function nightScanned(night: string): Promise<number> {
  return (await readNight('scanned', night)) ?? 0;
}

export async function addNightOxyRequests(night: string, n: number): Promise<void> {
  await addToNight(getDb(), 'oxy-requests', night, n);
}

export async function nightOxyRequests(night: string): Promise<number> {
  return (await readNight('oxy-requests', night)) ?? 0;
}

/** No further unattended run this night: the database was struggling. */
export async function haltNight(night: string): Promise<void> {
  await addToNight(getDb(), 'halted', night, 1);
}

export async function isNightHalted(night: string): Promise<boolean> {
  return (await readNight('halted', night)) !== null;
}
