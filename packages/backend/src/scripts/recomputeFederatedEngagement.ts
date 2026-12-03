/**
 * One-shot reconciliation: recompute the LIKE counter of federated posts from the
 * real `likes` rows that back it. The reply and repost counters, of every post,
 * are `repairPostCounters`.
 *
 * `posts.stats_likes_count` counts what Mention holds: one per `likes` row with
 * `value = 1`, whether the vote was made here or mirrored from the post's network
 * (`likes.provenance`). The network's own totals are not part of it. They live in
 * `post_origin_engagement`, which this script neither reads nor writes, so a run
 * cannot lower them; the count a reader is shown combines the two
 * (`services/engagement/displayedEngagement.ts`).
 *
 * One exception to keep in mind before a run: older imports seeded this counter
 * from the remote totals (`likes.totalItems`), with no rows behind them. For a
 * post that has no `post_origin_engagement` row yet, that seeded number is the
 * only copy of the origin's total, and recomputing it discards it.
 *
 * This script recomputes each federated post's like counter from those rows and
 * writes it back. It is idempotent (re-running over already-correct posts is a
 * no-op), batched via a stable `_id` cursor (the filter set never changes because
 * we only mutate `stats.*`), and logs progress plus a final summary of how many
 * posts were corrected and the total absolute drift removed.
 *
 * Runnable as a Fargate one-shot post-deploy:
 *   bun dist/src/scripts/recomputeFederatedEngagement.js --dry-run
 *   bun dist/src/scripts/recomputeFederatedEngagement.js
 */

import { and, asc, count, eq, gt, inArray, isNotNull } from 'drizzle-orm';
import { connectPostgres, getDb } from '../db/postgres';
import { likes } from '../db/schema/engagement';
import { posts } from '../db/schema/posts';
import { logger } from '../utils/logger';
import { assertAdminMutationAllowed } from './lib/adminScriptSafety';
import { booleanArg, parseScriptArgs, scriptArg } from './lib/scriptArgs';
import { closeAdminScriptResources } from './lib/adminScriptLifecycle';

/** Posts scanned per page (stable `id` cursor pagination). */
const PAGE_SIZE = 500;

/**
 * Count the like rows behind a WHOLE PAGE: one grouped aggregate rather than one
 * count per post, in a sweep designed to walk the entire federated corpus.
 *
 * `PostEngagementCommandService` writes `likes` to Postgres, and this read must
 * stay on the store the writer uses: this script does not merely READ, it writes
 * the counts onto live posts. `value: 1` is the upvote half of the domain the
 * CHECK constrains; a downvote is a real row and must NOT be counted here.
 */
async function countLikes(postIds: string[]): Promise<Map<string, number>> {
  const rows = await getDb()
    .select({ id: likes.postId, count: count() })
    .from(likes)
    .where(and(inArray(likes.postId, postIds), eq(likes.value, 1)))
    .groupBy(likes.postId);
  return new Map(rows.map((row) => [row.id, row.count]));
}

async function recomputeFederatedEngagement(): Promise<void> {
  const startedAt = Date.now();
  const dryRun = booleanArg('dry-run', scriptArg('dry-run'), false);

  try {
    assertAdminMutationAllowed({
      scriptName: 'recomputeFederatedEngagement',
      dryRun,
    });
    // ONE store: the posts and the likes are both Postgres.
    await connectPostgres();
    logger.info('[recomputeFederatedEngagement] connected to PostgreSQL', { dryRun });

    // `is not null`, never `<> null`: SQL's `<>` against NULL matches nothing —
    // that spelling would find zero federated posts and report a clean run.
    const federatedFilter = isNotNull(posts.federationActivityId);
    const [totals] = await getDb().select({ count: count() }).from(posts).where(federatedFilter);
    const totalCount = totals?.count ?? 0;
    logger.info(`[recomputeFederatedEngagement] ${totalCount} federated posts to scan`);

    if (totalCount === 0) {
      logger.info('[recomputeFederatedEngagement] nothing to do');
      return;
    }

    let scanned = 0;
    let changed = 0;
    let updated = 0;
    let totalDriftCorrected = 0;
    let lastId: string | null = null;
    const db = getDb();

    // Stable cursor: page by ascending id over the federated-post set. The set is
    // immutable for this run because only the counter is mutated.
    for (;;) {
      const page = await db
        .select({ id: posts.id, likesCount: posts.statsLikesCount })
        .from(posts)
        .where(lastId ? and(federatedFilter, gt(posts.id, lastId)) : federatedFilter)
        .orderBy(asc(posts.id))
        .limit(PAGE_SIZE);

      if (page.length === 0) break;

      const likesByPost = await countLikes(page.map((row) => row.id));

      for (const post of page) {
        const real = likesByPost.get(post.id) ?? 0;
        const drift = Math.abs(post.likesCount - real);
        if (drift === 0) continue;

        changed += 1;
        totalDriftCorrected += drift;
        if (!dryRun) {
          const corrected = await db
            .update(posts)
            .set({ statsLikesCount: real })
            .where(eq(posts.id, post.id))
            .returning({ id: posts.id });
          updated += corrected.length;
        }
      }

      scanned += page.length;
      lastId = page[page.length - 1].id;
      logger.info(
        `[recomputeFederatedEngagement] progress: scanned ${scanned}/${totalCount}, ` +
          `${dryRun ? 'would-correct' : 'corrected'} ${dryRun ? changed : updated}, ` +
          `drift ${dryRun ? 'found' : 'removed'} ${totalDriftCorrected}`,
      );
    }

    const elapsedSeconds = Math.round((Date.now() - startedAt) / 1000);
    logger.info(
      `[recomputeFederatedEngagement] done (${dryRun ? 'DRY-RUN' : 'LIVE'}): scanned ${scanned}, ` +
        `${dryRun ? 'would-correct' : 'corrected'} ${dryRun ? changed : updated} posts, ` +
        `total drift ${dryRun ? 'found' : 'removed'} ${totalDriftCorrected} (${elapsedSeconds}s)`,
    );
  } catch (error) {
    logger.error('[recomputeFederatedEngagement] failed', error);
    process.exit(1);
  } finally {
    await closeAdminScriptResources().catch(() => undefined);
  }
}

if (require.main === module) {
  parseScriptArgs(['dry-run']);
  // Exit deterministically: imported singletons can keep the event loop alive, so
  // the process would otherwise sit RUNNING after the work completes. Mirrors
  // backfillFederatedBanners.
  recomputeFederatedEngagement()
    .then(() => process.exit(0))
    .catch((error) => {
      logger.error('[recomputeFederatedEngagement] unhandled failure', error);
      process.exit(1);
    });
}

export default recomputeFederatedEngagement;
