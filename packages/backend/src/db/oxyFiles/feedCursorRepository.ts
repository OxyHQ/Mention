/**
 * How far a job has read one of its feeds or sweeps, in
 * `oxy_account_event_cursors` (one row per feed, named by its `id`).
 */
import { eq } from 'drizzle-orm';
import { getDb } from '../postgres';
import { oxyAccountEventCursors } from '../schema/accountErasures';

export async function readFeedCursor(id: string): Promise<string | undefined> {
  const [row] = await getDb()
    .select({ cursor: oxyAccountEventCursors.cursor })
    .from(oxyAccountEventCursors)
    .where(eq(oxyAccountEventCursors.id, id));
  return row?.cursor;
}

export async function writeFeedCursor(id: string, cursor: string): Promise<void> {
  await getDb()
    .insert(oxyAccountEventCursors)
    .values({ id, cursor })
    .onConflictDoUpdate({
      target: oxyAccountEventCursors.id,
      set: { cursor, updatedAt: new Date() },
    });
}

export async function clearFeedCursor(id: string): Promise<void> {
  await getDb().delete(oxyAccountEventCursors).where(eq(oxyAccountEventCursors.id, id));
}
