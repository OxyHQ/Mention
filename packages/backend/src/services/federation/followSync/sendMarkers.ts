/**
 * Which Follows the follow sync started and has not seen into a delivery queue.
 *
 * The delivery engine writes a new `pending` row BEFORE it queues the Follow (an
 * Accept may arrive at once), so a process that stops in between leaves a row
 * that reads as followed and a Follow nobody sends. A marker is written before
 * the send and removed once the send resolved; a `pending` row the marked send
 * wrote, with its marker still there, is that case.
 *
 * Nothing else writes markers: a follow made by a person, which is delivered in
 * the background and queued only if that fails, is never judged by them.
 *
 * Each is one row of `oxy_account_event_cursors`, named by a hash.
 */

import { createHash } from 'node:crypto';
import {
  deleteAccountEventCursor,
  readAccountEventCursor,
  writeAccountEventCursor,
} from '../../../db/accountErasures/accountErasureRepository';

export const FOLLOW_SENDING_FEED_PREFIX = 'follow-sync:sending:';
/**
 * How long a marked send may still be running, in another process too: an actor
 * fetch and a queue write. Until then its Follow is not sent a second time.
 */
export const FOLLOW_SEND_LEASE_MS = 2 * 60 * 1000;
/** How far the database's clock may stand behind this one. */
const CLOCK_SLACK_MS = 60 * 1000;
/** The latest after its marker a send writes its row. */
const SEND_WRITES_WITHIN_MS = 10 * 60 * 1000;

const feedOf = (followerId: string, actorUri: string): string =>
  `${FOLLOW_SENDING_FEED_PREFIX}${createHash('sha256').update(`${followerId} ${actorUri}`).digest('hex')}`;

/**
 * `unsentSince` is kept when a Follow that never got through is sent again: its
 * row is still the one the first send wrote.
 */
export async function markFollowSending(
  followerId: string,
  actorUri: string,
  unsentSince?: Date,
): Promise<void> {
  const now = new Date();
  await writeAccountEventCursor(
    feedOf(followerId, actorUri),
    `${(unsentSince ?? now).toISOString()} ${now.toISOString()}`,
  );
}

export async function clearFollowSending(followerId: string, actorUri: string): Promise<void> {
  await deleteAccountEventCursor(feedOf(followerId, actorUri));
}

export interface UnconfirmedFollowSend {
  /** When the send that wrote the row started. */
  since: Date;
  /** How long the send may still be running; `0`, it stopped and has to be sent again. */
  waitMs: number;
}

/**
 * What the marker says about a `pending` row last written at `rowWrittenAt`, or
 * `null` when no marked send wrote it.
 */
export async function unconfirmedFollowSend(
  followerId: string,
  actorUri: string,
  rowWrittenAt: Date,
): Promise<UnconfirmedFollowSend | null> {
  const stored = await readAccountEventCursor(feedOf(followerId, actorUri));
  if (stored === null) return null;
  const [since, at] = stored.split(' ').map((instant) => Date.parse(instant));
  const written = rowWrittenAt.getTime();
  if (written < since - CLOCK_SLACK_MS || written > at + SEND_WRITES_WITHIN_MS) return null;
  return { since: new Date(since), waitMs: Math.max(at + FOLLOW_SEND_LEASE_MS - Date.now(), 0) };
}
