/**
 * Delete the posts a batch decided on, keeping any whose standing changed since
 * it was read, and never past the night's cap.
 *
 * Three checks stand between the decision and the row:
 *  1. the deletion preflight (`assertPostsSafeToDelete`), which fails the batch
 *     closed on a reference these rules have not been taught about;
 *  2. in the deleting transaction, after the rows are locked, every database rule
 *     again, the follows again, and the thread again;
 *  3. the same rules once more inside the `DELETE` itself.
 *
 * The rows are locked first. A statement checks its conditions against the
 * snapshot it started with: a bookmark, like or reply committed while a bare
 * DELETE waited on the post row would be invisible to it and then cascade away.
 * `FOR UPDATE` conflicts with the key lock a foreign-key insert takes, so once the
 * locks are held every such write has either committed, and the next statement's
 * snapshot sees it, or has to wait for us.
 *
 * The post family (variants, authorships, media, source keys, hashtags, import
 * ledger, mentions, attachments, …) goes by its foreign keys, the re-hosted
 * federated media is queued for deletion in the same transaction, and the reply
 * and repost counts of the posts that stay are moved (`postCounters`).
 */

import { type SQL, sql } from 'drizzle-orm';
import { enqueueFederatedMediaDeletionsForPosts } from '../../../db/federation/mediaDeletionRepository';
import {
  deletePostRows,
  inPostRemovalTransaction,
  lockCountedTargets,
} from '../../../db/posts/postCounters';
import { posts } from '../../../db/schema/posts';
import {
  assertPostsSafeToDelete,
  type PostReferenceProbeName,
} from '../../../scripts/lib/adminDeletionPreflight';
import { POST_REFERENCES_REMOVED_BY_DATABASE } from '../../posts/PostDeletionCascade';
import { findFollowedHere } from './accounts';
import { ANY_SQL_RULE, isNative, type PostFacts, referrers, textArray } from './facts';
import { RETENTION_LIMITS } from './limits';
import { addNightDeleted, lockNightDeleted, RETENTION_SCRIPT_NAME } from './night';

/**
 * The cascaded references the preflight may stop demanding, because the rules
 * decided they may go with the post: likes (only remote ones survive the rules),
 * the origin's engagement totals and quality verdicts (they only describe the
 * post), the recent-replier projection and the JEV evaluation rows. A quality
 * SIGNAL is somebody's judgement, so it keeps the post and stays demanded.
 */
export const RETENTION_ACKNOWLEDGED_CASCADES = [
  'likes.post_id',
  'post_origin_engagement.post_id',
  'post_quality.post_id',
  'post_recent_repliers.post_id',
  'post_evaluations.post_id',
] as const satisfies readonly PostReferenceProbeName[];

/**
 * Left where they are: a queued delivery carries its whole activity and needs no
 * post row, and one naming a remote post comes from a local like, repost or reply,
 * each of which keeps the post by itself. Probing it reads the whole queue.
 */
export const RETENTION_KEPT_REFERENCES = [
  'federation_delivery_queue.activity_json',
] as const satisfies readonly PostReferenceProbeName[];

for (const name of RETENTION_ACKNOWLEDGED_CASCADES) {
  if (!POST_REFERENCES_REMOVED_BY_DATABASE.includes(name)) {
    throw new Error(`[retention] ${name} is no longer removed by ON DELETE CASCADE`);
  }
}

/** A like is stamped when its transaction began, which may be before it was visible. */
const CLOCK_MARGIN_MS = 5 * 60 * 1000;

export interface Removal {
  posts: readonly PostFacts[];
  /** The accounts proven remote while deciding. */
  remote: ReadonlySet<string>;
  /** The database's clock when the batch's facts were read. */
  readAt: Date;
  night: string;
  maxDeletes: number;
}

export interface RemovalResult {
  deleted: string[];
  /** Posts left because the night's cap was reached: not yet decided on. */
  overCap: number;
}

/**
 * Nothing in the thread of a doomed reply has become somebody's here: no native
 * reply, no bookmark, and no like since the facts were read.
 */
function threadStillClear(since: Date): SQL {
  const columns = sql`c.id, c.federation_actor_uri, c.federation_activity_id`;
  const replies = referrers(
    'thread_id',
    sql`p.thread_id`,
    columns,
    RETENTION_LIMITS.conversation.maxThreadPosts + 1,
  );
  return sql`not exists (
    select 1 from (
      (select ${columns} from posts c where c.id = p.thread_id)
      union all
      (select ${columns} from posts c where c.id = p.parent_post_id)
      union all
      (${replies})
    ) t
    where ${isNative(sql`t`)}
      or exists (select 1 from bookmarks b where b.post_id = t.id)
      or exists (select 1 from likes l where l.post_id = t.id
        and l.created_at >= ${since.toISOString()}::timestamptz)
  )`;
}

export async function removePosts(removal: Removal): Promise<RemovalResult> {
  if (removal.posts.length === 0) return { deleted: [], overCap: 0 };
  await assertPostsSafeToDelete(
    RETENTION_SCRIPT_NAME,
    removal.posts.map((post) => ({ id: post.id, uris: post.uris })),
    {
      removedByCascade: RETENTION_ACKNOWLEDGED_CASCADES,
      keptByPolicy: RETENTION_KEPT_REFERENCES,
    },
  );
  const remote = textArray([...removal.remote]);
  const outside = (column: SQL) => sql`not (${column} = any(${remote}))`;
  // Wrapped, so no index on the column can serve it: offered one, the planner may
  // read every post of every account in the list to find the batch's few.
  const isRemote = (column: SQL) => sql`coalesce(${column}, '') = any(${remote})`;
  const since = new Date(removal.readAt.getTime() - CLOCK_MARGIN_MS);
  const mayGo = sql`
    not (${ANY_SQL_RULE})
    and not exists (select 1 from engagement_outbox eo where eo.payload_post_id = p.id)
    and not exists (select 1 from post_promotions pp where pp.post_id = p.id)
    and not exists (select 1 from likes l where l.post_id = p.id and ${outside(sql`l.user_id`)})
    and not exists (select 1 from post_authorships pa where pa.post_id = p.id and ${outside(sql`pa.oxy_user_id`)})
    and not exists (select 1 from post_mentions pm where pm.post_id = p.id and ${outside(sql`pm.oxy_user_id`)})
    and ${isRemote(sql`p.oxy_user_id`)}
    and (p.community_oxy_user_id is null or ${isRemote(sql`p.community_oxy_user_id`)})
    and (p.written_by_oxy_user_id is null or ${isRemote(sql`p.written_by_oxy_user_id`)})
    and ${threadStillClear(since)}
  `;

  // A live delete or unrepost can hold a row this batch counts on while waiting
  // for one it locked, so a deadlock runs the whole batch again.
  return inPostRemovalTransaction(async (tx) => {
    await tx.execute(sql`
      select set_config('statement_timeout', ${String(RETENTION_LIMITS.deleteStatementTimeoutMs)}, true),
        set_config('lock_timeout', ${String(RETENTION_LIMITS.lockTimeoutMs)}, true)
    `);
    // First, so concurrent runs queue here and the cap is exact.
    const room = Math.max(0, removal.maxDeletes - (await lockNightDeleted(tx, removal.night)));
    const offered = removal.posts.slice(0, room);
    const overCap = removal.posts.length - offered.length;
    if (offered.length === 0) return { deleted: [], overCap };
    const ids = offered.map((post) => post.id);
    const among = sql`${posts.id} = any(${textArray(ids)})`;
    // The posts these count on first, as every removal locks them.
    await lockCountedTargets(tx, among);
    // Then these in id order, the order `deletePostSubtree` locks a subtree in.
    await tx.execute(sql`
      select id from posts where id = any(${textArray(ids)}) order by id for update
    `);
    const followed = await findFollowedHere(offered, tx);
    const unfollowed = ids.filter((id) => !followed.has(id));
    const eligible = await tx.execute<{ id: string }>(sql`
      select p.id from posts p where p.id = any(${textArray(unfollowed)}) and ${mayGo}
    `);
    if (eligible.length === 0) return { deleted: [], overCap };
    const doomed = eligible.map((row) => row.id);
    // Before the rows cascade away: afterwards nothing names the re-hosted files.
    await enqueueFederatedMediaDeletionsForPosts(doomed, tx);
    const rows = await deletePostRows(
      tx,
      sql`${posts.id} in (select p.id from posts p where p.id = any(${textArray(doomed)}) and ${mayGo})`,
      // The rules run once, in the DELETE, not again to find what to lock.
      { among: sql`${posts.id} = any(${textArray(doomed)})` },
    );
    await addNightDeleted(tx, removal.night, rows.length);
    return { deleted: rows.map((row) => row.id), overCap };
  });
}
