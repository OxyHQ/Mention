/**
 * `post_origin_engagement`'s writers: the origin's totals (D2,
 * `connectors/originEngagement`) and `local_likes`, how many of a post's `likes`
 * rows are upvotes made on Mention, kept beside them so the displayed count needs
 * no `count(*)` (`services/engagement/displayedEngagement.ts`).
 *
 * `posts.stats_*` are not this module's: their owners are
 * `PostEngagementCommandService` and `db/posts/postCounters.ts`.
 *
 * ## The locking, which creating a row follows ({@link createOriginRow})
 *
 * Most posts have no row, so a like on one matches nothing here. That makes the
 * creation of a row the delicate moment: a like committing while the creator
 * counts must land in the count or in the new row, never in neither and never in
 * both. Both sides meet on the `posts` row:
 *
 *  - a writer of `likes` calls {@link moveOriginLocalLikes} AFTER it has updated
 *    that post's `stats_likes_count` in the same transaction (so it holds the
 *    row's lock), and as a statement of its own (so it reads a snapshot taken
 *    after the lock);
 *  - a creator, in one transaction, first locks the post
 *    (`select … from posts … for no key update`), then in a LATER statement
 *    counts the rows with `value = 1` and `provenance` NULL and inserts.
 *
 * Whoever takes the lock second sees what the first committed. The order is always
 * `posts` before this table, which the cascade of a post deletion follows too, so
 * it adds no deadlock. An update of an existing row's origin totals needs no lock
 * on `posts`, and must leave `local_likes` alone.
 *
 * Rows of `likes` older than `provenance` are NULL even when they mirror the
 * origin ({@link MIRRORED_LIKES_MARKED_SINCE}). A creator marks those `'origin'`
 * before counting; otherwise they are counted twice, and a later remote
 * retraction takes one off here. It marks every one whose account is not provably
 * here, BEFORE the `no key update` lock on the post: every writer of `likes` locks its row first and the
 * post second, so the other order can deadlock with one. Which accounts are
 * remote is asked of Oxy before the transaction opens.
 *
 * A post deletion locks the post first (`for update`) and reaches `likes` through
 * the foreign key. So before marking, a creator takes `for key share` on the post:
 * it waits for a deletion that got there first and holds off one that comes
 * later, and it conflicts with nothing a writer of `likes` takes. Without it the
 * marking and a deletion deadlocked, and each one cost `deadlock_timeout` (1 s)
 * before the retry. Both sides still run in a transaction that is retried.
 */

import { type AnyColumn, and, eq, inArray, isNull, lt, lte, notInArray, sql } from 'drizzle-orm';
import type { OriginCounts } from '../../connectors/originEngagement/counts';
import { getDb, type DatabaseOrTransaction, type Transaction } from '../postgres';
import { likes, postOriginEngagement, type PostOriginSource } from '../schema/engagement';
import { federatedFollows } from '../schema/federation';
import { posts } from '../schema/posts';
import { typeIsRepost } from '../../utils/repostType';
import { inDeadlockRetriedTransaction } from './postCounters';

/** Whether one `likes` row is counted in `local_likes`: an upvote made on Mention. */
export function isLocalLike(row: { value: number; provenance: string | null }): boolean {
  return row.value === 1 && row.provenance === null;
}

/**
 * Add each delta to `local_likes` of its post, in one statement. A post with no
 * row, and a zero delta, write nothing; the count never goes below zero.
 *
 * `postId` must be unique across `moves`: an `UPDATE … FROM` applies one matching
 * source row, not their sum.
 */
export async function moveOriginLocalLikes(
  moves: ReadonlyArray<{ postId: string; delta: number }>,
  tx: Transaction,
): Promise<void> {
  const moving = moves.filter((move) => move.delta !== 0);
  if (moving.length === 0) return;
  await tx
    .update(postOriginEngagement)
    .set({ localLikes: sql`greatest(0, ${postOriginEngagement.localLikes} + d.delta)` })
    .from(
      sql`unnest(${sql.param(moving.map((move) => move.postId))}::text[], ${sql.param(moving.map((move) => move.delta))}::int[]) as d(post_id, delta)`,
    )
    .where(sql`${postOriginEngagement.postId} = d.post_id`);
}

/**
 * An upvote mirrored from the origin was withdrawn on Mention: the origin's total
 * still holds it, so one more of that total is now Mention's to account for.
 * Without this the shown count would not move, and liking again would count the
 * person twice. The next write of a changed total recomputes `included_likes`.
 *
 * Called like {@link moveOriginLocalLikes}: after the post's counter, as a
 * statement of its own.
 */
export async function releaseMirroredLike(postId: string, tx: Transaction): Promise<void> {
  await tx
    .update(postOriginEngagement)
    .set({ includedLikes: sql`${postOriginEngagement.includedLikes} + 1` })
    .where(eq(postOriginEngagement.postId, postId));
}

/** Consecutive misses after which a row stops being written for them. */
export const MAX_MISS_COUNT = 3;

/** One stored row, as the writer compares a new observation with it. */
export interface StoredOriginRow {
  postId: string;
  source: PostOriginSource;
  likes: number | null;
  reposts: number | null;
  replies: number | null;
  quotes: number | null;
  includedLikes: number;
  includedReposts: number;
  localLikes: number;
  observedAt: Date;
  missCount: number;
}

/** The rows of these posts, by post id; a post with none is absent. */
export async function readOriginRows(
  postIds: readonly string[],
  db: DatabaseOrTransaction = getDb(),
): Promise<Map<string, StoredOriginRow>> {
  if (postIds.length === 0) return new Map();
  const rows = await db
    .select({
      postId: postOriginEngagement.postId,
      source: postOriginEngagement.source,
      likes: postOriginEngagement.likes,
      reposts: postOriginEngagement.reposts,
      replies: postOriginEngagement.replies,
      quotes: postOriginEngagement.quotes,
      includedLikes: postOriginEngagement.includedLikes,
      includedReposts: postOriginEngagement.includedReposts,
      localLikes: postOriginEngagement.localLikes,
      observedAt: postOriginEngagement.observedAt,
      missCount: postOriginEngagement.missCount,
    })
    .from(postOriginEngagement)
    .where(inArray(postOriginEngagement.postId, [...postIds]));
  return new Map(rows.map((row) => [row.postId, row]));
}

/** What one read of an origin writes. An absent total keeps what is stored. */
export interface OriginTotalsWrite {
  postId: string;
  source: PostOriginSource;
  counts: OriginCounts;
  /** How many of the likes and reposts made on Mention `counts` already include. */
  included: { likes: number; reposts: number };
  observedAt: Date;
}

/** The `SET` of an observation over a stored row. Never `local_likes`. */
function totalsOf({ source, counts, included, observedAt }: OriginTotalsWrite) {
  const keep = <T extends number | null>(next: T | undefined, column: unknown) =>
    next === undefined ? sql`${column}` : sql`${next}::int`;
  return {
    source,
    likes: keep(counts.likes, postOriginEngagement.likes),
    reposts: keep(counts.reposts, postOriginEngagement.reposts),
    replies: keep(counts.replies, postOriginEngagement.replies),
    quotes: keep(counts.quotes, postOriginEngagement.quotes),
    // Written only together with the total it describes.
    includedLikes: keep(
      counts.likes === undefined ? undefined : included.likes,
      postOriginEngagement.includedLikes,
    ),
    includedReposts: keep(
      counts.reposts === undefined ? undefined : included.reposts,
      postOriginEngagement.includedReposts,
    ),
    observedAt,
    missCount: 0,
  };
}

/**
 * Write an observation over an existing row, in one statement and without a lock
 * on `posts`. An older observation than the stored one writes nothing, and so
 * does one that changes no total, source or miss count.
 *
 * @returns whether a row was written.
 */
export async function updateOriginTotals(
  write: OriginTotalsWrite,
  db: DatabaseOrTransaction = getDb(),
): Promise<boolean> {
  const next = totalsOf(write);
  const written = await db
    .update(postOriginEngagement)
    .set(next)
    .where(
      and(
        eq(postOriginEngagement.postId, write.postId),
        lte(postOriginEngagement.observedAt, write.observedAt),
        sql`(${next.likes}, ${next.reposts}, ${next.replies}, ${next.quotes}, ${write.source}::text, 0)
          is distinct from (${postOriginEngagement.likes}, ${postOriginEngagement.reposts}, ${postOriginEngagement.replies}, ${postOriginEngagement.quotes}, ${postOriginEngagement.source}, ${postOriginEngagement.missCount}::int)`,
      ),
    )
    .returning({ postId: postOriginEngagement.postId });
  return written.length > 0;
}

/**
 * When every writer of a mirrored like started storing `provenance = 'origin'`
 * (migration 0151 and #2181, in production on 2026-11-29 21:27 UTC, with a margin
 * for the rollout). An unmarked vote last written before this may be a mirrored
 * one; one written after it was made on Mention, and is never marked.
 */
export const MIRRORED_LIKES_MARKED_SINCE = new Date('2026-11-29T22:00:00.000Z');

/** The `likes` rows whose NULL provenance says nothing yet about where they were made. */
const mayBeMirrored = (postId: string) =>
  and(
    eq(likes.postId, postId),
    eq(likes.value, 1),
    isNull(likes.provenance),
    lt(likes.updatedAt, MIRRORED_LIKES_MARKED_SINCE),
  );

/**
 * The accounts with an upvote on the post from before mirrored votes were marked:
 * the ones to classify before counting the votes made on Mention. At most `limit`.
 */
export async function readUnmarkedLikers(postId: string, limit: number): Promise<string[]> {
  const rows = await getDb()
    .select({ userId: likes.userId })
    .from(likes)
    .where(mayBeMirrored(postId))
    .limit(limit);
  return rows.map((row) => row.userId);
}

/** The Mention accounts that liked, or reposted, a post here before a read of its origin. */
export interface LocalEngagers {
  /** All of them. */
  total: number;
  /** Some of them, for a check that is too dear to make for each. */
  sample: string[];
}

/**
 * Who liked and reposted the post HERE before `before`: what Mention had time to
 * send the origin by the time it was read. Counted in full, whatever their number.
 *
 * `excluding` are likers known to be mirrored. `following` keeps only accounts
 * with an accepted outbound follow of that actor.
 */
export async function readLocalEngagersBefore(input: {
  postId: string;
  before: Date;
  sampleSize: number;
  excluding: readonly string[];
  following?: string;
}): Promise<{ likes: LocalEngagers; reposts: LocalEngagers }> {
  const { postId, before, sampleSize, excluding, following } = input;
  const db = getDb();
  const eligible = (userId: AnyColumn) =>
    following === undefined
      ? undefined
      : inArray(
          userId,
          db
            .select({ userId: federatedFollows.localUserId })
            .from(federatedFollows)
            .where(
              and(
                eq(federatedFollows.remoteActorUri, following),
                eq(federatedFollows.direction, 'outbound'),
                eq(federatedFollows.status, 'accepted'),
              ),
            ),
        );
  const liked = and(
    eq(likes.postId, postId),
    eq(likes.value, 1),
    isNull(likes.provenance),
    lte(likes.updatedAt, before),
    excluding.length === 0 ? undefined : notInArray(likes.userId, [...excluding]),
    eligible(likes.userId),
  );
  const reposted = and(
    eq(posts.repostOf, postId),
    typeIsRepost(posts.type),
    // A repost that arrived from another network carries its activity id.
    isNull(posts.federationActivityId),
    lte(posts.createdAt, before),
    eligible(posts.oxyUserId),
  );
  const count = sql<number>`count(*)::int`;
  /** Counted only when there are more than the sample holds. */
  const engagers = async (
    sample: Promise<Array<{ userId: string | null }>>,
    counted: () => Promise<Array<{ count: number }>>,
  ): Promise<LocalEngagers> => {
    const read = (await sample).flatMap((row) => (row.userId ? [row.userId] : []));
    if (read.length <= sampleSize) return { total: read.length, sample: read };
    const [all] = await counted();
    return { total: all?.count ?? read.length, sample: read.slice(0, sampleSize) };
  };
  const [likesHere, repostsHere] = await Promise.all([
    engagers(
      db
        .select({ userId: likes.userId })
        .from(likes)
        .where(liked)
        .limit(sampleSize + 1),
      () => db.select({ count }).from(likes).where(liked),
    ),
    engagers(
      db
        .select({ userId: posts.oxyUserId })
        .from(posts)
        .where(reposted)
        .limit(sampleSize + 1),
      () => db.select({ count }).from(posts).where(reposted),
    ),
  ]);
  return { likes: likesHere, reposts: repostsHere };
}

/** The object id a stored post carries: where what is done here with it is sent. */
export async function readPostObjectId(postId: string): Promise<string | null> {
  const [row] = await getDb()
    .select({ activityId: posts.federationActivityId })
    .from(posts)
    .where(eq(posts.id, postId));
  return row?.activityId ?? null;
}

/**
 * Create a post's row from an observation, following the module's locking, in a
 * transaction a deadlock runs again.
 *
 * `mirroredUserIds` are the accounts among the post's unmarked likers that are
 * remote: their votes are marked `'origin'` first. When another creator got
 * there before, only the totals are written, and a vote marked here that it had
 * counted as local is taken off its `local_likes`.
 */
export async function createOriginRow(
  write: OriginTotalsWrite,
  mirroredUserIds: readonly string[],
): Promise<'created' | 'updated' | 'gone'> {
  return inDeadlockRetriedTransaction(async (tx) => {
    // Hold the post against a deletion before touching its likes. A deletion
    // locks the post and then reaches `likes` through the foreign key, so
    // marking first could hold a like it needs while waiting for the post: a
    // deadlock, paid for with `deadlock_timeout` (1 s) before the retry. KEY
    // SHARE conflicts only with that deletion (and a key update), never with a
    // writer of `likes`, whose counter update takes NO KEY UPDATE.
    const [held] = await tx
      .select({ id: posts.id })
      .from(posts)
      .where(eq(posts.id, write.postId))
      .for('key share');
    if (!held) return 'gone';

    const marked =
      mirroredUserIds.length === 0
        ? []
        : await tx
            .update(likes)
            // Where a vote was made is not a change of the vote.
            .set({ provenance: 'origin', updatedAt: sql`${likes.updatedAt}` })
            .where(and(mayBeMirrored(write.postId), inArray(likes.userId, [...mirroredUserIds])))
            .returning({ id: likes.id });

    const [post] = await tx
      .select({ id: posts.id })
      .from(posts)
      .where(eq(posts.id, write.postId))
      .for('no key update');
    if (!post) return 'gone';

    // Later statements, so each reads a snapshot taken after the lock.
    const [existing] = await tx
      .select({ postId: postOriginEngagement.postId })
      .from(postOriginEngagement)
      .where(eq(postOriginEngagement.postId, write.postId));
    if (existing) {
      await moveOriginLocalLikes([{ postId: write.postId, delta: -marked.length }], tx);
      await updateOriginTotals(write, tx);
      return 'updated';
    }

    const [local] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(likes)
      .where(and(eq(likes.postId, write.postId), eq(likes.value, 1), isNull(likes.provenance)));
    const { counts, included } = write;
    await tx
      .insert(postOriginEngagement)
      .values({
        postId: write.postId,
        source: write.source,
        likes: counts.likes ?? null,
        reposts: counts.reposts ?? null,
        replies: counts.replies ?? null,
        quotes: counts.quotes ?? null,
        includedLikes: counts.likes === undefined ? 0 : included.likes,
        includedReposts: counts.reposts === undefined ? 0 : included.reposts,
        localLikes: local?.count ?? 0,
        observedAt: write.observedAt,
      })
      // Unreachable while every creator takes the lock above; totals only.
      .onConflictDoUpdate({ target: postOriginEngagement.postId, set: totalsOf(write) });
    return 'created';
  });
}

/**
 * A read did not find the post on its origin. Counts it, up to
 * {@link MAX_MISS_COUNT}, and leaves every total as it was.
 */
export async function recordOriginMiss(postId: string): Promise<void> {
  await getDb()
    .update(postOriginEngagement)
    .set({ missCount: sql`${postOriginEngagement.missCount} + 1` })
    .where(
      and(
        eq(postOriginEngagement.postId, postId),
        lt(postOriginEngagement.missCount, MAX_MISS_COUNT),
      ),
    );
}
