/**
 * The rules' rows of `post_quality`: the posts the pure judge rejects. Other
 * judges' rows are never written here.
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

/** The posts among these that some judge holds to be worth keeping, whatever the rules say. */
export async function findVouchedPostIds(
  postIds: readonly string[],
  executor: DatabaseOrTransaction,
): Promise<Set<string>> {
  if (postIds.length === 0) return new Set();
  const rows = await executor
    .select({ postId: postQuality.postId })
    .from(postQuality)
    .where(and(inArray(postQuality.postId, [...postIds]), eq(postQuality.verdict, 'keep')));
  return new Set(rows.map((row) => row.postId));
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
