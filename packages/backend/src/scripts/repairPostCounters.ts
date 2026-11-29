/**
 * Re-derive `stats_comments_count`, `stats_reposts_count` and
 * `stats_federated_reposts_count` from the rows they count, for the posts whose
 * stored numbers drifted.
 *
 * The truth is `db/posts/postCounters`' definition, which is what the live writes
 * maintain: every stored reply of a post, every stored repost of it, and of those
 * the ones that carry a federation activity id. Likes, saves and views are not
 * touched.
 *
 * Run it only once every task serves the code that has one owner per counter: an
 * older task keeps creating drift behind the walk.
 *
 * ## What it costs
 *
 * One walk of `posts` by primary key. Each batch reads its ids, then counts their
 * replies and reposts with one statement served by the indexes that lead with
 * `parent_post_id` and `repost_of`. Only drifted rows are written.
 *
 * ## Safe beside live traffic
 *
 * A drifted batch is repaired in one short transaction that locks those rows and
 * only then counts again. A live write moves the counter on the row it points at
 * in its own transaction, so it has either committed (and is counted) or waits
 * for the lock and applies on top of the repaired number. `updated_at` is left
 * alone: nobody edited the post.
 *
 * ## Running it (Fargate one-shot)
 *
 *   bun packages/backend/dist/src/scripts/repairPostCounters.js
 *   DRY_RUN=false CONFIRM_ADMIN_MUTATION=repairPostCounters \
 *     bun packages/backend/dist/src/scripts/repairPostCounters.js
 *
 *   DRY_RUN                 `false` writes; anything else only reports (default)
 *   REPAIR_LIMIT            posts scanned this run (default: 100000 in a dry run,
 *                           no limit otherwise)
 *   REPAIR_BATCH_SIZE       posts per batch (default 1000)
 *   REPAIR_START_AFTER_ID   start after this post id instead of the stored cursor
 *   RESET_CURSOR            `true` forgets the stored cursor first
 *   BACKFILL_WINDOW_UTC     the off-peak window and the rest of
 *                           `lib/backfillThrottle`, which exits 75 when the
 *                           database stays slow
 *
 * A live run stores its cursor after every batch and resumes there; a run after a
 * finished pass starts a new one.
 */

import { REPOST_TYPE_VALUES } from '@mention/shared-types';
import { DEADLOCK_DETECTED, sqlStateOf } from '@oxy.so/db';
import { and, asc, gt, inArray, sql, type SQL } from 'drizzle-orm';

import { connectPostgres, getDb } from '../db/postgres';
import { posts } from '../db/schema/posts';
import { logger } from '../utils/logger';
import {
  clearAdminScriptCursor,
  readAdminScriptCursor,
  recordAdminScriptCursor,
} from './lib/adminScriptCursor';
import { assertAdminRunComplete, closeAdminScriptResources } from './lib/adminScriptLifecycle';
import { assertAdminMutationAllowed } from './lib/adminScriptSafety';
import {
  type BackfillThrottle,
  backfillExitCode,
  createBackfillThrottle,
  fixedPauseThrottle,
} from './lib/backfillThrottle';

const SCRIPT_NAME = 'repairPostCounters';
const CURSOR_SCOPE = 'posts';
const DEFAULT_BATCH_SIZE = 1_000;
const DEFAULT_DRY_RUN_LIMIT = 100_000;
const MAX_WRITE_ATTEMPTS = 3;

/** Rest between batches of a CLI run, so the request path keeps its I/O. */
const CLI_PAUSE_MS = 200;

const COUNTERS = ['comments', 'reposts', 'federatedReposts'] as const;
type Counter = (typeof COUNTERS)[number];

/** How far one counter was off, over the posts scanned. */
export interface CounterDrift {
  /** Posts whose stored number was higher than the rows. */
  over: number;
  /** The sum of those excesses. */
  excess: number;
  /** Posts whose stored number was lower than the rows. */
  under: number;
  /** The sum of those shortfalls. */
  shortfall: number;
}

export interface RepairPostCountersResult {
  scanned: number;
  /** Posts with at least one counter off. */
  drifted: number;
  /** Posts rewritten (0 in a dry run). */
  repaired: number;
  drift: Record<Counter, CounterDrift>;
  /** The last post id scanned. */
  cursor: string | null;
  passCompleted: boolean;
  cursorWriteFailed: number;
}

export interface RepairPostCountersOptions {
  /** Defaults to `true`. */
  dryRun?: boolean;
  batchSize?: number;
  limit?: number;
  startAfterId?: string;
  resetCursor?: boolean;
  /** Narrow the walk to these posts: a targeted re-run, and the suite. */
  postIds?: readonly string[];
  throttle?: BackfillThrottle;
}

type DriftedRow = Record<`stored_${Counter}` | Counter, number> & { id: string };

/** `(id, comments, reposts, "federatedReposts")` as the rows say, for `ids`. */
function actualCounters(ids: readonly string[]): SQL {
  const list = sql`${sql.param([...ids])}::text[]`;
  return sql`(
    select wanted.id,
      coalesce(replies.n, 0) as comments,
      coalesce(reposted.n, 0) as reposts,
      coalesce(reposted.federated, 0) as "federatedReposts"
    from unnest(${list}) as wanted(id)
    left join (
      select ${posts.parentPostId} as id, count(*)::int as n from ${posts}
      where ${posts.parentPostId} = any(${list}) and ${posts.isReply}
      group by ${posts.parentPostId}
    ) as replies on replies.id = wanted.id
    left join (
      select ${posts.repostOf} as id, count(*)::int as n,
        count(${posts.federationActivityId})::int as federated
      from ${posts}
      where ${posts.repostOf} = any(${list})
        and ${inArray(posts.type, [...REPOST_TYPE_VALUES])}
      group by ${posts.repostOf}
    ) as reposted on reposted.id = wanted.id
  ) as actual`;
}

const isDrifted = sql`(${posts.statsCommentsCount}, ${posts.statsRepostsCount}, ${posts.statsFederatedRepostsCount})
  is distinct from (actual.comments, actual.reposts, actual."federatedReposts")`;

/** The posts among `ids` whose counters disagree with their rows. One snapshot. */
async function findDrifted(ids: readonly string[]): Promise<DriftedRow[]> {
  const rows = await getDb().execute<DriftedRow>(sql`
    select ${posts.id} as id,
      ${posts.statsCommentsCount} as stored_comments,
      ${posts.statsRepostsCount} as stored_reposts,
      ${posts.statsFederatedRepostsCount} as "stored_federatedReposts",
      actual.comments, actual.reposts, actual."federatedReposts"
    from ${posts} join ${actualCounters(ids)} on actual.id = ${posts.id}
    where ${isDrifted}
  `);
  return [...rows];
}

/**
 * Rewrite the counters of `ids`: lock the rows, THEN count, in one transaction.
 * Returns how many rows still disagreed under the lock.
 */
async function writeCounters(ids: readonly string[]): Promise<number> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await getDb().transaction(async (tx) => {
        await tx
          .select({ id: posts.id })
          .from(posts)
          .where(inArray(posts.id, [...ids]))
          .orderBy(asc(posts.id))
          .for('no key update');
        // Raw on purpose: drizzle's `update()` would move `updated_at`.
        const written = await tx.execute(sql`
          update ${posts} set
            stats_comments_count = actual.comments,
            stats_reposts_count = actual.reposts,
            stats_federated_reposts_count = actual."federatedReposts"
          from ${actualCounters(ids)}
          where ${posts.id} = actual.id and ${isDrifted}
          returning ${posts.id}
        `);
        return written.length;
      });
    } catch (error) {
      // A live bulk delete locking the same targets in another order. Retry.
      if (attempt >= MAX_WRITE_ATTEMPTS || sqlStateOf(error) !== DEADLOCK_DETECTED) throw error;
    }
  }
}

function tally(drift: Record<Counter, CounterDrift>, row: DriftedRow): void {
  for (const counter of COUNTERS) {
    const difference = Number(row[`stored_${counter}`]) - Number(row[counter]);
    if (difference > 0) {
      drift[counter].over += 1;
      drift[counter].excess += difference;
    } else if (difference < 0) {
      drift[counter].under += 1;
      drift[counter].shortfall -= difference;
    }
  }
}

/** The caller owns the connection lifecycle, so a test can run this in-process. */
export async function repairPostCounters(
  options: RepairPostCountersOptions = {},
): Promise<RepairPostCountersResult> {
  const dryRun = options.dryRun ?? true;
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const limit = options.limit ?? (dryRun ? DEFAULT_DRY_RUN_LIMIT : Number.POSITIVE_INFINITY);
  const throttle = options.throttle ?? fixedPauseThrottle(0);
  const scope = options.postIds ? [...options.postIds] : null;

  if (options.resetCursor && !dryRun) await clearAdminScriptCursor(SCRIPT_NAME, CURSOR_SCOPE);
  const stored =
    dryRun || options.resetCursor || options.startAfterId
      ? null
      : await readAdminScriptCursor(SCRIPT_NAME, CURSOR_SCOPE);
  // A finished pass starts a new one from the beginning.
  const resumed = stored && !stored.completedAt ? stored : null;

  const none = (): CounterDrift => ({ over: 0, excess: 0, under: 0, shortfall: 0 });
  const result: RepairPostCountersResult = {
    scanned: 0,
    drifted: 0,
    repaired: 0,
    drift: { comments: none(), reposts: none(), federatedReposts: none() },
    cursor: options.startAfterId ?? resumed?.cursor ?? null,
    passCompleted: false,
    cursorWriteFailed: 0,
  };
  const scannedBefore = resumed?.scanned ?? 0;

  const saveCursor = async (completed: boolean): Promise<void> => {
    if (dryRun || result.cursor === null) return;
    const recorded = await recordAdminScriptCursor(SCRIPT_NAME, CURSOR_SCOPE, {
      cursor: result.cursor,
      scanned: scannedBefore + result.scanned,
      completed,
    });
    if (!recorded) result.cursorWriteFailed += 1;
  };

  while (result.scanned < limit) {
    await throttle.beforeBatch({
      cursor: result.cursor,
      scope: CURSOR_SCOPE,
      scanned: scannedBefore + result.scanned,
    });
    const page = await getDb()
      .select({ id: posts.id })
      .from(posts)
      .where(
        and(
          result.cursor === null ? undefined : gt(posts.id, result.cursor),
          scope ? inArray(posts.id, scope) : undefined,
        ),
      )
      .orderBy(asc(posts.id))
      .limit(Math.min(batchSize, limit - result.scanned));
    if (page.length === 0) {
      result.passCompleted = true;
      await saveCursor(true);
      break;
    }

    const drifted = await findDrifted(page.map((row) => row.id));
    for (const row of drifted) tally(result.drift, row);
    result.drifted += drifted.length;
    if (!dryRun && drifted.length > 0) {
      result.repaired += await writeCounters(drifted.map((row) => row.id));
    }

    result.scanned += page.length;
    result.cursor = page[page.length - 1].id;
    await saveCursor(false);
    logger.info(`[${SCRIPT_NAME}] progress`, {
      dryRun,
      scanned: result.scanned,
      drifted: result.drifted,
      repaired: result.repaired,
    });
  }

  return result;
}

function positiveIntEnv(name: string): number | undefined {
  const raw = process.env[name]?.trim();
  if (!raw) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer (got "${raw}")`);
  }
  return value;
}

async function main(): Promise<void> {
  const dryRun = (process.env.DRY_RUN ?? 'true').trim().toLowerCase() !== 'false';
  assertAdminMutationAllowed({ scriptName: SCRIPT_NAME, dryRun });
  const options: RepairPostCountersOptions = {
    dryRun,
    batchSize: positiveIntEnv('REPAIR_BATCH_SIZE'),
    limit: positiveIntEnv('REPAIR_LIMIT'),
    startAfterId: process.env.REPAIR_START_AFTER_ID?.trim() || undefined,
    resetCursor: process.env.RESET_CURSOR?.trim().toLowerCase() === 'true',
    throttle: createBackfillThrottle({ script: SCRIPT_NAME, pauseMs: CLI_PAUSE_MS, dryRun }),
  };

  await connectPostgres();
  logger.info(`[${SCRIPT_NAME}] starting`, { dryRun });
  const { drift, cursor: _cursor, ...totals } = await repairPostCounters(options);
  logger.info(`[${SCRIPT_NAME}] done`, { dryRun, ...totals });
  for (const counter of COUNTERS) {
    logger.info(`[${SCRIPT_NAME}] drift`, { counter, ...drift[counter] });
  }
  assertAdminRunComplete(SCRIPT_NAME, { cursorWriteFailed: totals.cursorWriteFailed });
}

if (require.main === module) {
  main()
    .then(async () => {
      await closeAdminScriptResources();
      process.exit(0);
    })
    .catch(async (error) => {
      logger.error(`[${SCRIPT_NAME}] failed`, {
        reason: error instanceof Error ? error.message : 'unknown',
      });
      await closeAdminScriptResources().catch(() => undefined);
      process.exit(backfillExitCode(error));
    });
}
