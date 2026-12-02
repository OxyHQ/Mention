/**
 * The writes and reads of `quality_signals`. A signal is named by who said it
 * (`source`, `sourceRef`, `actorOxyUserId`); taking it back revokes the row, and
 * saying it again reinstates it.
 */

import { and, asc, desc, eq, gt, isNull, or, sql } from 'drizzle-orm';
import { chronoKeyset, type ChronoAnchor } from '../../utils/chronoCursor';
import { getDb, type DatabaseOrTransaction } from '../postgres';
import { posts } from '../schema/posts';
import { qualitySignals } from '../schema/quality';

export type QualitySignalRow = typeof qualitySignals.$inferSelect;

/** Which signal: the source's own name for it, and the person for a `viewer` one. */
export type QualitySignalKey = Pick<QualitySignalRow, 'source' | 'sourceRef'> & {
  actorOxyUserId?: string;
};

export type QualitySignalInput = QualitySignalKey &
  Pick<QualitySignalRow, 'verdict'> & {
    reason?: string;
    postId?: string;
    subjectOxyUserId?: string;
  };

/**
 * Record a signal, or change what it says, or reinstate a revoked one. Returns
 * whether a row was written: repeating what is already held writes nothing.
 */
export async function recordQualitySignal(
  input: QualitySignalInput,
  executor: DatabaseOrTransaction = getDb(),
): Promise<boolean> {
  const said = {
    verdict: input.verdict,
    reason: input.reason ?? null,
    postId: input.postId ?? null,
    subjectOxyUserId: input.subjectOxyUserId ?? null,
    revokedAt: null,
  };
  const written = await executor
    .insert(qualitySignals)
    .values({
      source: input.source,
      sourceRef: input.sourceRef,
      actorOxyUserId: input.actorOxyUserId ?? null,
      ...said,
    })
    .onConflictDoUpdate({
      target: [qualitySignals.source, qualitySignals.sourceRef, qualitySignals.actorOxyUserId],
      set: { ...said, updatedAt: new Date() },
      setWhere: sql`(${qualitySignals.verdict}, ${qualitySignals.reason}, ${qualitySignals.postId}, ${qualitySignals.subjectOxyUserId}, ${qualitySignals.revokedAt})
        is distinct from (excluded.verdict, excluded.reason, excluded.post_id, excluded.subject_oxy_user_id, excluded.revoked_at)`,
    })
    .returning({ id: qualitySignals.id });
  return written.length > 0;
}

/** Take a signal back. Returns whether one was standing. */
export async function revokeQualitySignal(
  key: QualitySignalKey,
  executor: DatabaseOrTransaction = getDb(),
): Promise<boolean> {
  const revoked = await executor
    .update(qualitySignals)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(qualitySignals.source, key.source),
        eq(qualitySignals.sourceRef, key.sourceRef),
        key.actorOxyUserId
          ? eq(qualitySignals.actorOxyUserId, key.actorOxyUserId)
          : isNull(qualitySignals.actorOxyUserId),
        isNull(qualitySignals.revokedAt),
      ),
    )
    .returning({ id: qualitySignals.id });
  return revoked.length > 0;
}

/**
 * The unrevoked `junk` rulings of juries recorded or changed since `since`, newest
 * first. Few rows next to what people say, and read whole:
 * `quality_signals_source_key` leads with `source`.
 */
export function standingJurySignalsQuery(
  input: { since: Date; limit: number },
  executor: DatabaseOrTransaction = getDb(),
) {
  return executor
    .select({
      postId: qualitySignals.postId,
      subjectOxyUserId: qualitySignals.subjectOxyUserId,
      reason: qualitySignals.reason,
      updatedAt: qualitySignals.updatedAt,
    })
    .from(qualitySignals)
    .where(
      and(
        eq(qualitySignals.source, 'jury'),
        eq(qualitySignals.verdict, 'junk'),
        isNull(qualitySignals.revokedAt),
        gt(qualitySignals.updatedAt, input.since),
      ),
    )
    .orderBy(desc(qualitySignals.updatedAt))
    .limit(input.limit);
}

/**
 * What one reader has said they want less of, newest first, with each post's
 * primary topic: `quality_signals_actor_idx` by the reader, then one
 * primary-key probe of `posts` per row.
 */
export function viewerSignalsQuery(
  input: { actorOxyUserId: string; since: Date; limit: number },
  executor: DatabaseOrTransaction = getDb(),
) {
  return executor
    .select({
      postId: qualitySignals.postId,
      subjectOxyUserId: qualitySignals.subjectOxyUserId,
      topic: sql<string | null>`${posts.classificationTopics}[1]`,
    })
    .from(qualitySignals)
    .innerJoin(posts, eq(posts.id, qualitySignals.postId))
    .where(
      and(
        eq(qualitySignals.actorOxyUserId, input.actorOxyUserId),
        eq(qualitySignals.source, 'viewer'),
        isNull(qualitySignals.revokedAt),
        gt(qualitySignals.updatedAt, input.since),
      ),
    )
    .orderBy(desc(qualitySignals.updatedAt))
    .limit(input.limit);
}

/**
 * One page of what a reader has said and not taken back, newest first, for them to
 * undo: `quality_signals_actor_idx` by the reader.
 */
export function viewerSignalPageQuery(
  input: { actorOxyUserId: string; since: Date; after?: ChronoAnchor; limit: number },
  executor: DatabaseOrTransaction = getDb(),
) {
  return executor
    .select({
      id: qualitySignals.id,
      postId: qualitySignals.postId,
      updatedAt: qualitySignals.updatedAt,
    })
    .from(qualitySignals)
    .where(
      and(
        eq(qualitySignals.actorOxyUserId, input.actorOxyUserId),
        eq(qualitySignals.source, 'viewer'),
        isNull(qualitySignals.revokedAt),
        gt(qualitySignals.updatedAt, input.since),
        input.after
          ? chronoKeyset(
              { createdAt: qualitySignals.updatedAt, id: qualitySignals.id },
              input.after,
            )
          : undefined,
      ),
    )
    .orderBy(desc(qualitySignals.updatedAt), desc(qualitySignals.id))
    .limit(input.limit);
}

/** How many people stand behind `viewer` signals on a post, counted up to `upTo`. */
export async function countViewerSignalsOnPost(
  postId: string,
  upTo: number,
  executor: DatabaseOrTransaction = getDb(),
): Promise<number> {
  const rows = await executor
    .select({ id: qualitySignals.id })
    .from(qualitySignals)
    .where(
      and(
        eq(qualitySignals.postId, postId),
        eq(qualitySignals.source, 'viewer'),
        isNull(qualitySignals.revokedAt),
      ),
    )
    .limit(upTo);
  return rows.length;
}

/**
 * A page of what an account's data export owes it: what it said itself, and what
 * no person said about it. Never another person's signal, which would name them.
 */
export async function findQualitySignalsForExport(
  input: { oxyUserId: string; afterId?: string; limit: number },
  executor: DatabaseOrTransaction = getDb(),
): Promise<QualitySignalRow[]> {
  return executor
    .select()
    .from(qualitySignals)
    .where(
      and(
        or(
          eq(qualitySignals.actorOxyUserId, input.oxyUserId),
          and(
            eq(qualitySignals.subjectOxyUserId, input.oxyUserId),
            isNull(qualitySignals.actorOxyUserId),
          ),
        ),
        input.afterId ? gt(qualitySignals.id, input.afterId) : undefined,
      ),
    )
    .orderBy(asc(qualitySignals.id))
    .limit(input.limit);
}
