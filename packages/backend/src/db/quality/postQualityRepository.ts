/**
 * The rows of `post_quality`. The writes are the rules' alone: the posts the pure
 * judge rejects. Other judges' rows are only read here, never touched.
 */

import { and, eq, inArray, sql } from 'drizzle-orm';
import type { DatabaseOrTransaction } from '../postgres';
import { posts } from '../schema/posts';
import { postQuality } from '../schema/quality';

export interface RuleVerdictRow {
  postId: string;
  reason: string;
  revision: number;
}

const byRules = (postIds: readonly string[]) =>
  and(inArray(postQuality.postId, [...postIds]), eq(postQuality.judge, 'rules'));

export async function findRuleVerdicts(
  postIds: readonly string[],
  executor: DatabaseOrTransaction,
): Promise<RuleVerdictRow[]> {
  if (postIds.length === 0) return [];
  const rows = await executor
    .select({
      postId: postQuality.postId,
      reason: postQuality.reason,
      revision: postQuality.revision,
    })
    .from(postQuality)
    .where(byRules(postIds));
  return rows.map((row) => ({ ...row, reason: row.reason ?? '' }));
}

/** Every judge's rows for these posts: a primary-key lookup, `post_id` first. */
export async function findPostVerdicts(
  postIds: readonly string[],
  executor: DatabaseOrTransaction,
): Promise<Array<typeof postQuality.$inferSelect>> {
  if (postIds.length === 0) return [];
  return executor
    .select()
    .from(postQuality)
    .where(inArray(postQuality.postId, [...postIds]));
}

/**
 * Store `junk` verdicts in one statement; returns the rows written. A post that
 * is gone is left out rather than failing the others on the foreign key: its row
 * is locked as the key check would lock it, so a delete in flight is waited for.
 * Rows are taken in id order, so two of these statements cannot deadlock on each
 * other. That says nothing about what else a transaction holding one does next: a
 * deadlock there fails the batch, which its writer drops.
 */
export async function writeJunkRuleVerdicts(
  rows: readonly RuleVerdictRow[],
  executor: DatabaseOrTransaction,
): Promise<number> {
  if (rows.length === 0) return 0;
  const written = await executor.execute(sql`
    insert into ${postQuality} (post_id, judge, verdict, reason, revision, judged_at)
    select verdict.post_id, 'rules', 'junk', verdict.reason, verdict.revision, now()
    from unnest(
      ${sql.param(rows.map((row) => row.postId))}::text[],
      ${sql.param(rows.map((row) => row.reason))}::text[],
      ${sql.param(rows.map((row) => row.revision))}::int[]
    ) as verdict(post_id, reason, revision)
    join ${posts} on ${posts.id} = verdict.post_id
    order by verdict.post_id
    for key share of ${posts}
    on conflict (post_id, judge) do update
      set reason = excluded.reason, revision = excluded.revision, judged_at = excluded.judged_at
    returning post_id
  `);
  return written.length;
}

export async function deleteRuleVerdicts(
  postIds: readonly string[],
  executor: DatabaseOrTransaction,
): Promise<number> {
  if (postIds.length === 0) return 0;
  const gone = await executor
    .delete(postQuality)
    .where(byRules(postIds))
    .returning({ postId: postQuality.postId });
  return gone.length;
}
