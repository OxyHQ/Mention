/**
 * `channel_moves` (`db/schema/channelMoves.ts`): the posts of a channel that moved
 * to Allo and the Allo channel message each became (Allo ADR 0004 §8).
 */

import { inArray } from 'drizzle-orm';
import { getDb, type DatabaseOrTransaction } from '../postgres';
import { channelMoves } from '../schema/channelMoves';

export interface ChannelMove {
  mentionPostId: string;
  alloChannelHandle: string;
  alloPostId: string;
  movedAt: Date;
}

/**
 * Records one moved post. A post already recorded keeps its first row (a rerun of the
 * move reaches Allo's same message through its `sourceRef`, so the row would be equal
 * anyway).
 */
export async function recordChannelMove(
  move: Omit<ChannelMove, 'movedAt'>,
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  await db.insert(channelMoves).values(move).onConflictDoNothing();
}

/** The moves of `postIds`, by Mention post id. */
export async function findChannelMoves(
  postIds: readonly string[],
  db: DatabaseOrTransaction = getDb(),
): Promise<Map<string, ChannelMove>> {
  const unique = [...new Set(postIds)];
  if (unique.length === 0) return new Map();
  const rows = await db
    .select()
    .from(channelMoves)
    .where(inArray(channelMoves.mentionPostId, unique));
  return new Map(rows.map((row) => [row.mentionPostId, row]));
}
