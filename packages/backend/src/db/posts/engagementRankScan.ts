/**
 * The popular scans: public posts ordered by the engagement composite.
 *
 * Every popular/discovery lane that ORDERS BY {@link engagementRankSql} comes
 * through here (`runPopular` for `popular`, `popularVideos` and `popularMedia`;
 * the For You trending lane; `topReplies`; the photos feed's trending pool). The
 * caller states WHICH posts (a predicate over `posts`, a `created_at` window, a
 * keyset to continue after) and this decides HOW they are read. There are two ways, and they return the same
 * rows in the same order.
 *
 * The single query reads posts in composite order. The banded query reads
 * post_engagement_ranks, which carries language and reply predicates beside
 * the rank. Popular and popularMedia switched in #2119 after a production
 * comparison. A bounded localized Trending read uses the recent-roots index
 * immediately. Wider scans still learn whether the extra join pays for itself.
 *
 * The order is `(rank desc, created_at desc, id desc)` (or `(rank desc, id
 * desc)` for `topReplies`), a total order because `id` is unique. Split the
 * posts by the sign of their rank and that order is three runs, one after the
 * other: every positive rank, then every rank of exactly 0, then every negative
 * one. So the first `limit` rows of the whole order are the first `limit` rows
 * of the three runs concatenated, read in that order and stopping as soon as
 * the page is full:
 *
 *  1. POSITIVE from `post_engagement_ranks` (its index is the old key), joined
 *     to `posts` for the caller's predicate.
 *  2. ZERO from `posts` itself, where every rank-0 post already sits in
 *     `(created_at desc, id desc)` order in `post_public_chrono_v1` /
 *     `posts_roots_chrono_idx` (rank-0 posts are not stored in the side table).
 *  3. NEGATIVE from `post_engagement_ranks` again. Counters are floored at 0 on
 *     write, so in production this run is empty; it is here so the result does
 *     not depend on that.
 *
 * Two things make the concatenation EXACTLY the old result rather than nearly:
 *
 *  - ONE SNAPSHOT. Whatever runs are read are read by ONE statement (see
 *    {@link selectBanded}), so a post whose rank changes while the page is read
 *    is seen at one rank by every run, as the single statement saw it. (A
 *    `REPEATABLE READ` transaction around separate statements would do the same
 *    at two extra round trips per page, about 1 ms; that is why it is not one.
 *    The exception is a caller already inside such a transaction, which costs it
 *    no round trip: the video lane's budgeted language scan. It says so with
 *    `oneSnapshot`, and a short positive run is then followed by the later runs
 *    alone instead of being read again.)
 *  - THE SIDE TABLE IS THE SET. The triggers write `post_engagement_ranks` in
 *    the transaction that writes `posts`, so in any snapshot it holds exactly
 *    the listed posts with a non-zero rank, at that rank and `created_at`. What
 *    can break that is a write that bypasses triggers (none in this codebase)
 *    and the unlocked backfill copying a post while it leaves the set, which is
 *    why the readers are switched on only after `backfillPostEngagementRanks`
 *    `--mode=verify` reports no mismatch (it repairs what it finds). The
 *    positive and negative runs still re-check the joined `posts` row is public
 *    and published (an equality the planner estimates correctly); they do NOT
 *    re-derive the rank from the counters, because an equality between the side
 *    rank and a computed expression is estimated at 0.5% of rows, and with that
 *    estimate the planner abandons the ordered index scan for a full sort
 *    (486 ms instead of 0.95 ms on the 4M-row replica).
 *
 * The `engagementScore` each row carries is computed from the `posts` counters
 * in both modes, so it is the same number either way.
 *
 * `popularEngagementBands.test.ts` runs every caller both ways over ties,
 * windows, cursors and the partial-set edges and compares the ids in order.
 */

import {
  and,
  arrayOverlaps,
  eq,
  getTableColumns,
  getTableName,
  gt,
  gte,
  lt,
  lte,
  or,
  sql,
  type SQL,
  desc,
} from 'drizzle-orm';
import { type AnyPgColumn, unionAll } from 'drizzle-orm/pg-core';
import { getDb, type DatabaseOrTransaction } from '../postgres';
import { engagementRankSql, postEngagementRanks, posts } from '../schema/posts';
import { LOCALIZED_RANK_WINDOW_MS } from '../../utils/feedUtils';
import {
  audienceReferencesSql,
  readableInLanguagesSql,
  readerLanguageKeys,
} from '../../mtn/feed/feedLanguage';

/** The callers of the engagement scan; the switch is per lane. */
export type EngagementRankLane =
  | 'popular'
  | 'popularMedia'
  | 'popularVideos'
  | 'trending'
  | 'topReplies'
  /** The photos feed's trending pool (`trendingPhotosSource`). */
  | 'photos';

/**
 * The lanes that read `post_engagement_ranks` (launched with #2119). Every other
 * lane keeps the single query until it is shown to be no slower.
 */
export const ENGAGEMENT_RANK_TABLE_LANES: ReadonlySet<EngagementRankLane> =
  new Set<EngagementRankLane>(['popular', 'popularMedia', 'trending']);

let laneOverride: ReadonlySet<EngagementRankLane> | null = null;

/**
 * Test seam: run the banded read for these lanes instead of
 * {@link ENGAGEMENT_RANK_TABLE_LANES} (null restores it), so the equivalence
 * suites keep proving the banded read for every lane, including those not yet on.
 */
export function setEngagementRankTableLanesForTests(
  lanes: Iterable<EngagementRankLane> | null,
): void {
  laneOverride = lanes === null ? null : new Set(lanes);
}

/** Whether `lane` reads the side table right now. */
export function readsEngagementRankTable(lane: EngagementRankLane): boolean {
  return (laneOverride ?? ENGAGEMENT_RANK_TABLE_LANES).has(lane);
}

/** A position in the `(rank desc, created_at desc, id desc)` order. */
export interface EngagementRankKeyset {
  score: number;
  createdAt: Date;
  id: string;
}

/** Inclusive by default. Adjacent slices exclude their shared upper edge. */
export interface EngagementRankWindow {
  since?: Date;
  until?: Date;
  untilExclusive?: boolean;
}

export interface EngagementRankScan {
  /** Which caller this is; the side table is read only for the lanes it is on for. */
  lane: EngagementRankLane;
  /**
   * The caller's predicate over `posts`, WITHOUT the three conditions below
   * (pass those as {@link EngagementRankScan.window}, `isReply` and `languages`,
   * so the banded read can apply them inside the side table's index as well as
   * to `posts`). It must restrict the scan to public, published posts, as every
   * popular scan does; the banded read states that restriction again on its own.
   */
  where: SQL;
  window?: EngagementRankWindow;
  /** `posts.is_reply = isReply`, when the lane decides on it. */
  isReply?: boolean;
  /**
   * The reader-language predicate (`readableInLanguagesSql`) for this list, when
   * the lane applies one (`viewerLanguageFilter`). It covers targeted posts (an
   * audience replaces the text languages), and a repost or quote of a post
   * targeted away from the reader is dropped with it (`audienceReferencesSql`,
   * stated over `posts` in both reads: see {@link withAudienceReferences}).
   */
  languages?: readonly string[];
  /**
   * The caller's predicate accepts only posts with a `post_media` row of type
   * `video` (the video lane's exact and window predicates both do). The side runs
   * then read only `has_video` rows, through `post_engagement_ranks_video_rank_idx`
   * (built out of band after the `--mode=video` backfill, recorded by its own migration).
   * The single query ignores it: its predicate already says so. Never set it for a
   * predicate that can accept a post without a video row, or the banded read would
   * drop that post.
   */
  hasVideo?: true;
  /**
   * `'createdAt'`: `(rank desc, created_at desc, id desc)`, the popular order.
   * `'id'`: `(rank desc, id desc)`, `topReplies`'.
   */
  tiebreak: 'createdAt' | 'id';
  /** Continue strictly after this key. Only with the `'createdAt'` tiebreak. */
  after?: EngagementRankKeyset;
  limit: number;
  /**
   * The handle every statement of the scan runs on. Defaults to the pool; a
   * caller passes a transaction to run the scan under a statement budget
   * (`withStatementTimeout`, `videoLanguageWindow.ts`).
   */
  db?: DatabaseOrTransaction;
  /**
   * `db` is a REPEATABLE READ transaction, so every statement the scan runs on it
   * sees the snapshot of the transaction's first. A banded read whose positive run
   * comes back short then reads only the runs after it, with the rows still
   * needed as a constant LIMIT, and appends them (see {@link selectBanded}).
   * Never set it for a READ COMMITTED handle: each statement there takes a new
   * snapshot, and a post whose rank crossed 0 in between would be missed or
   * served twice.
   */
  oneSnapshot?: true;
  /**
   * What makes two scans of this lane cost the same (the video lane passes
   * `popularVideoScanKey`: languages and media filters). With it, a first page
   * (no `after`, whole posts) reads banded only once this key's positive run is
   * KNOWN to fill a page; until then it reads with the single query, whose rows
   * say whether it does (see {@link selectBanded}).
   */
  costKey?: string;
  /**
   * Read with the single query even where the lane reads the side table: the
   * caller knows the banded read would be slower for this page (the video lane's
   * continuation pages near the end of a short positive run). Both reads return
   * the same rows, so this only chooses the cheaper one.
   */
  readSingle?: boolean;
}

/**
 * How long what a key's first page showed is remembered. Either read is exact on
 * its own, so the memory only ever chooses which of two equal answers is cheaper
 * to read; a stale entry costs time, never a different page.
 */
const POSITIVE_RUN_MEMORY_MS = 60 * 60 * 1000;
/** Cost keys come from request headers (languages), so what is remembered is capped. */
const MAX_POSITIVE_RUN_KEYS = 200;
// Reading the wide posts index for sparse languages cost several seconds
// per Trending window in production. Leave quick reads alone.
const TRENDING_SLOW_MS = 200;
const positiveRunFills = new Map<string, { singleMs: number; until: number }>();

function rememberPositiveRun(costKey: string, singleMs: number): void {
  if (positiveRunFills.size >= MAX_POSITIVE_RUN_KEYS) positiveRunFills.clear();
  positiveRunFills.set(costKey, { singleMs, until: Date.now() + POSITIVE_RUN_MEMORY_MS });
}

/** Test seam: forget what every cost key's first page showed. */
export function forgetPositiveRuns(): void {
  positiveRunFills.clear();
}

/** A `posts` row plus the composite it was ordered by. */
export type EngagementRankedPost = typeof posts.$inferSelect & { engagementScore: number };

/** What a scan returns per row: the whole post, or only its id (`topReplies`). */
type Selection = 'post' | 'id';

function selectionFields(selection: Selection): Record<string, SQL | AnyPgColumn> {
  return selection === 'post'
    ? { ...getTableColumns(posts), engagementScore: postRankSql() }
    : { id: posts.id };
}

/** The composite over the `posts` row: the ORDER BY of the single query, the score of both. */
function postRankSql(): SQL<number> {
  return engagementRankSql(posts);
}

const listedSql = (): SQL =>
  and(eq(posts.visibility, 'public'), eq(posts.status, 'published')) as SQL;

/** The caller's predicate plus `isReply` and `languages`, over `posts`. */
function postsPredicates(scan: EngagementRankScan): SQL[] {
  const conditions: SQL[] = [scan.where];
  if (scan.isReply !== undefined) conditions.push(eq(posts.isReply, scan.isReply));
  if (scan.languages) conditions.push(readableInLanguagesSql(scan.languages));
  return conditions;
}

/**
 * `isReply` and `languages` over the side table's copies, which the triggers
 * keep equal to the `posts` columns (`languages && $list` holds exactly when
 * `readableInLanguagesSql` does). The side runs state them HERE INSTEAD of over
 * `posts`, for two reasons: the index-only scan rejects a candidate before it is
 * joined, and stating a condition on both copies makes the planner count its
 * selectivity twice — measured on the replica, a Spanish reader's estimate fell
 * to 12 rows for a LIMIT of 31 and the planner swapped the ordered index scan
 * for a sequential scan and a sort (68 ms instead of under 5).
 */
function sidePrefilters(scan: EngagementRankScan): SQL[] {
  const conditions: SQL[] = [];
  if (scan.isReply !== undefined) conditions.push(eq(postEngagementRanks.isReply, scan.isReply));
  if (scan.languages) {
    // `readerLanguageKeys` adds `*`, the key a post targeted at everyone holds.
    conditions.push(
      arrayOverlaps(postEngagementRanks.languages, readerLanguageKeys(scan.languages)),
    );
  }
  // Bare, so it matches the partial index's `WHERE has_video` and the planner can use it.
  if (scan.hasVideo) conditions.push(sql`${postEngagementRanks.hasVideo}`);
  return conditions;
}

/**
 * `(rank, created_at, id) < after`, over whichever columns hold the key.
 *
 * The `created_at` comparisons go through drizzle's OPERATORS rather than being
 * written into the template as `${after.createdAt}`: a JS `Date` interpolated
 * into a `sql` template reaches postgres.js unmapped and throws `TypeError: The
 * "string" argument must be of type string … Received an instance of Date`,
 * client-side. `lt`/`eq` map the Date through the column that knows its type.
 */
function keysetSql(
  rank: SQL | AnyPgColumn,
  createdAt: AnyPgColumn,
  id: AnyPgColumn,
  after: EngagementRankKeyset,
): SQL {
  return sql`(
    ${rank} < ${after.score}
    or (${rank} = ${after.score} and ${lt(createdAt, after.createdAt)})
    or (
      ${rank} = ${after.score}
      and ${eq(createdAt, after.createdAt)}
      and ${lt(id, after.id)}
    )
  )`;
}

function windowSql(createdAt: AnyPgColumn, window: EngagementRankWindow | undefined): SQL[] {
  const bounds: SQL[] = [];
  if (window?.since) bounds.push(gte(createdAt, window.since));
  if (window?.until)
    bounds.push(window.untilExclusive ? lt(createdAt, window.until) : lte(createdAt, window.until));
  return bounds;
}

/**
 * Read the first `scan.limit` posts of the engagement order.
 *
 * @returns Rows in order, each with the `engagementScore` it sorted on.
 */
export function selectPostsByEngagementRank(
  scan: EngagementRankScan,
): Promise<EngagementRankedPost[]> {
  return selectByEngagementRank(scan, 'post') as Promise<EngagementRankedPost[]>;
}

/** {@link selectPostsByEngagementRank}, returning only the ids, in order. */
export function selectPostIdsByEngagementRank(scan: EngagementRankScan): Promise<{ id: string }[]> {
  return selectByEngagementRank(scan, 'id') as Promise<{ id: string }[]>;
}

/**
 * The scan with the audience reference test (a repost or quote of a post
 * targeted away from the reader) added to its caller predicate, when it filters
 * by reader language. In `where` rather than beside the language prefilter,
 * because it reads the referenced post: it runs over `posts` in the single
 * query and in every banded run alike, so both reads still return the same rows.
 */
function withAudienceReferences<T extends Pick<EngagementRankScan, 'where' | 'languages'>>(
  scan: T,
): T {
  if (!scan.languages) return scan;
  return { ...scan, where: and(scan.where, audienceReferencesSql(scan.languages)) as SQL };
}

async function selectByEngagementRank(
  unreferenced: EngagementRankScan,
  selection: Selection,
): Promise<Record<string, unknown>[]> {
  const scan = withAudienceReferences(unreferenced);
  if (scan.after && scan.tiebreak !== 'createdAt') {
    throw new Error('An engagement keyset needs the created_at tiebreak');
  }
  if (scan.limit <= 0) return [];
  if (!readsEngagementRankTable(scan.lane)) return selectSingleQuery(scan, selection);
  return selectBanded(scan, selection);
}

// A backward scan of posts_public_originals_recent_idx gives DESC NULLS
// FIRST. Spelling NULLS LAST instead favors posts_roots_chrono_idx, which
// includes reposts. On sparse pages that visited over 270k rows to fill
// six slots. Both keys are non-null, so ids break ties identically.
function recentOriginalsOrder() {
  return [desc(posts.createdAt), desc(posts.id)];
}

/**
 * When the localized rank scan hits its budget, order a bounded recent pool
 * by the same composite. All eligibility predicates stay INSIDE the limit.
 * A short result therefore still means exhaustion. The source continues by
 * excluding previously scanned ids, never by a rank keyset into this subset.
 */
export async function selectRecentTrendingPosts(
  unreferenced: EngagementRankScan & {
    lane: 'trending' | 'popular';
    tiebreak: 'createdAt';
    after?: never;
  },
): Promise<EngagementRankedPost[]> {
  const scan = withAudienceReferences(unreferenced);
  const db = scan.db ?? getDb();
  const matching = recentKeys(scan, 'all');
  const recent = db
    .select()
    .from(matching)
    .orderBy(desc(matching.createdAt), desc(matching.id))
    .limit(scan.limit * 4)
    .as('recent_eligible');
  const best = db
    .select({ id: recent.id, score: recent.score, createdAt: recent.createdAt })
    .from(recent)
    .orderBy(desc(recent.score), desc(recent.createdAt), desc(recent.id))
    .limit(scan.limit)
    .as('best_recent');
  return db
    .select({ ...getTableColumns(posts), engagementScore: best.score })
    .from(best)
    .innerJoin(posts, eq(posts.id, best.id))
    .orderBy(desc(best.score), desc(best.createdAt), desc(best.id));
}

/** The query as every popular scan ran it before the side table. */
function selectSingleQuery(
  scan: EngagementRankScan,
  selection: Selection,
): Promise<Record<string, unknown>[]> {
  const engagementScore = postRankSql();
  const conditions: SQL[] = [...postsPredicates(scan), ...windowSql(posts.createdAt, scan.window)];
  if (scan.after) {
    conditions.push(keysetSql(engagementScore, posts.createdAt, posts.id, scan.after));
  }
  const order =
    scan.tiebreak === 'createdAt'
      ? [sql`${engagementScore} desc`, sql`${posts.createdAt} desc`, sql`${posts.id} desc`]
      : [sql`${engagementScore} desc`, sql`${posts.id} desc`];
  return (scan.db ?? getDb())
    .select(selectionFields(selection))
    .from(posts)
    .where(and(...conditions))
    .orderBy(...order)
    .limit(scan.limit);
}

/** The CTE names of the three runs, in the order they are read. */
const RUNS = ['positive_run', 'zero_run', 'negative_run'] as const;
type RunName = (typeof RUNS)[number];

/** Rows of `run` already read, as SQL (inside the one statement). */
const countOf = (run: RunName): SQL => sql`(select count(*) from ${sql.identifier(run)})`;

/**
 * The banded read. Whatever it returns was read by ONE statement, so by one
 * snapshot, as the single query's result was.
 *
 * The common case is a page the positive run fills on its own (a 7-day window
 * holds tens of thousands of engaged public posts at production's volume). That
 * is one plain query, the side table joined to `posts`, no wider to plan than
 * the single query was.
 *
 * Otherwise (the positive run ran out, or the cursor is already past it) the
 * runs are read together in {@link selectRunsTogether}. Re-reading the positive
 * run there, rather than appending to the rows just read, is what keeps one
 * snapshot: a post whose rank crossed 0 between two statements would otherwise
 * be missed or served twice.
 */
async function selectBanded(
  scan: EngagementRankScan,
  selection: Selection,
): Promise<Record<string, unknown>[]> {
  const score = scan.after?.score;
  const included: RunName[] = [];
  // Positive ranks are all before the cursor when the cursor is at 0 or below,
  // and rank 0 is entirely before a negative cursor.
  if (score === undefined || score > 0) included.push('positive_run');
  if (score === undefined || score >= 0) included.push('zero_run');
  included.push('negative_run');

  // The caller knows the banded read would lose here (the video lane's tail
  // model, `videoLanguageWindow.ts`): the single query, which is exact on its own.
  if (scan.readSingle) return selectSingleQuery(scan, selection);

  if (included[0] === 'positive_run') {
    // A scan whose positive run is short is one whose candidates are few in ALL
    // of `posts` (a rarely posted language with a rare media filter: Finnish
    // square videos). The single query reads those few once, through the language
    // index, and ranks them; the banded read would walk the side table's whole
    // positive run for them and then read the same posts again for the zero run.
    // So a key reads banded only once it is KNOWN to fill a page, and the single
    // query is what finds that out, at no extra statement: its page is all
    // positive exactly when the positive run fills it. A key never pays for the
    // banded read's failure before it is known (the single query IS the read
    // without the side table).
    // First pages only: a later page of a well-populated scan can find the
    // positive run nearly spent, and that says nothing about its first page.
    // The three-day localized pool has a covering date-first index. The
    // old probe read whole posts until it filled the limit, often timing out
    // before it could learn that the rank table was cheaper.
    const recentTrending =
      scan.lane === 'trending' &&
      scan.oneSnapshot &&
      scan.db &&
      scan.isReply === false &&
      scan.languages?.length &&
      scan.tiebreak === 'createdAt' &&
      shortRankWindow(scan.window);
    const costKey = scan.after || selection !== 'post' || recentTrending ? undefined : scan.costKey;
    const known = costKey ? positiveRunFills.get(costKey) : undefined;
    const adaptive = scan.lane === 'trending';
    if (costKey && (!known || known.until <= Date.now())) {
      const start = performance.now();
      const page = (await selectSingleQuery(scan, selection)) as EngagementRankedPost[];
      const singleMs = performance.now() - start;
      if (
        (!adaptive || singleMs >= TRENDING_SLOW_MS) &&
        page.length === scan.limit &&
        page.every((row) => row.engagementScore > 0)
      ) {
        rememberPositiveRun(costKey, singleMs);
      } else positiveRunFills.delete(costKey);
      return page;
    }
    const start = performance.now();
    const localized =
      selection === 'post' &&
      (scan.lane === 'popular' || recentTrending) &&
      scan.languages &&
      !scan.after &&
      scan.tiebreak === 'createdAt';
    const rows = localized
      ? await localizedPositiveRun(scan)
      : await sideRunQuery(scan, selectionFields(selection), 'positive', scan.limit);
    // Re-evaluate the ordinary path next time if the extra join did not pay
    // for itself, or if this reader's exclusions exhausted the positive run.
    if (
      costKey &&
      (rows.length < scan.limit ||
        (adaptive && known && performance.now() - start >= known.singleMs))
    )
      positiveRunFills.delete(costKey);
    if (rows.length === scan.limit) return rows;
    if (scan.oneSnapshot && scan.db) {
      // The same snapshot as the rows just read, so they ARE the whole positive
      // run: read only what follows it. Re-reading the positive run in one
      // statement cost the video lane's rare pages (Finnish and square) its
      // whole duration again, plus a zero run under a LIMIT the planner could not
      // see (`greatest(0, n - count(...))`), which it planned as a parallel sort.
      if (localized && shortRankWindow(scan.window)) {
        const rest = await localizedRemainder(scan, scan.limit - rows.length);
        return [...rows, ...rest];
      }
      const rest = await selectRunsTogether(
        { ...scan, limit: scan.limit - rows.length },
        selection,
        included.slice(1),
      );
      return [...rows, ...rest];
    }
  }
  return selectRunsTogether(scan, selection, included);
}

/**
 * The runs as ONE statement:
 *
 *   with positive_run as (… limit $n),
 *        zero_run     as (… limit greatest(0, $n - count(positive_run))),
 *        negative_run as (… limit greatest(0, $n - count(both)))
 *   select posts.* from (positive_run union all zero_run union all negative_run) page
 *   join posts on posts.id = page.id
 *   order by run, rank desc, created_at desc, id desc limit $n
 *
 * A run's LIMIT is what the runs before it left of the page, so a later run is
 * not read at all once the page is full (a `LIMIT 0` node never starts its
 * scan). Each run returns only its sort key; the page's rows are read once at
 * the end, which keeps the statement narrow to plan. The final ORDER BY sorts at
 * most `limit` keys already in order; it is what makes the concatenation order a
 * guarantee rather than an accident of how `UNION ALL` is executed.
 */
function selectRunsTogether(
  scan: EngagementRankScan,
  selection: Selection,
  included: RunName[],
): Promise<Record<string, unknown>[]> {
  const db = scan.db ?? getDb();
  const ctes = included.map((run, index) => {
    const earlier = included.slice(0, index);
    const limit =
      earlier.length === 0
        ? sql`${scan.limit}`
        : sql`greatest(0, ${scan.limit} - ${sql.join(earlier.map(countOf), sql` - `)})`;
    // Every run selects the same key columns (id, run, k1, k2); the side runs'
    // builder is typed by its looser field map, so it is narrowed to the zero
    // run's type for the union.
    const query =
      run === 'zero_run'
        ? zeroRunQuery(scan, limit)
        : (sideRunQuery(
            scan,
            runKeyFields(run === 'positive_run' ? 1 : 3),
            run === 'positive_run' ? 'positive' : 'negative',
            limit,
          ) as unknown as ReturnType<typeof zeroRunQuery>);
    return db.$with(run).as(query);
  });
  const [first, second, ...rest] = ctes.map((cte) => db.select().from(cte));
  const page = (second ? unionAll(first, second, ...rest) : first).as('page');

  const order =
    scan.tiebreak === 'createdAt'
      ? [page.run, desc(page.k1), desc(page.k2), desc(page.id)]
      : [page.run, desc(page.k1), desc(page.id)];
  if (selection === 'id') {
    return db
      .with(...ctes)
      .select({ id: page.id })
      .from(page)
      .orderBy(...order)
      .limit(scan.limit);
  }
  return db
    .with(...ctes)
    .select(selectionFields(selection))
    .from(page)
    .innerJoin(posts, eq(posts.id, page.id))
    .orderBy(...order)
    .limit(scan.limit);
}

/** A side run's sort key, as {@link selectRunsTogether} unions it. */
function runKeyFields(run: number) {
  return {
    // Named apart from every `posts` column: the page is joined back to `posts`.
    id: sql<string>`${postEngagementRanks.postId}`.as('page_post_id'),
    run: sql<number>`${run}::int`.as('page_run'),
    k1: sql<number>`${postEngagementRanks.engagementRank}`.as('page_rank'),
    k2: sql`${postEngagementRanks.createdAt}`.as('page_created_at'),
  };
}

/**
 * The caller's predicate, as a side run states it.
 *
 * For a `hasVideo` scan it is wrapped in `(…) is true`, which keeps the video
 * `EXISTS` from being pulled up into a semi-join. `has_video` already means "the
 * post has a video row", so most candidates pass the `EXISTS`, but the planner
 * cannot see that correlation across the two tables. It estimated about 1% of
 * English video rows passing a landscape filter (about 30% do), priced the ordered
 * walk as thousands of probes, and instead hashed every landscape video row in
 * each parallel worker: 105-120 ms on the 4.2M-post bench, against 2.6-2.9 ms for
 * the ordered walk this form gets. `x is true` and a bare `x` reject the same rows
 * (NULL included), so the result is unchanged. Other lanes keep the bare form,
 * which is what production measured for them.
 */
function sideCallerPredicate(scan: EngagementRankScan): SQL {
  return scan.hasVideo ? sql`(${scan.where}) is true` : scan.where;
}

/**
 * Localized first pages can have very few matches in a recent week.
 * Keep the ordered, covering rank index on the outside of the lookup:
 * the language, time and reply checks use only its keys. Each surviving
 * id has at most one eligible post. LIMIT belongs AFTER the lateral
 * lookup so muted candidates, reposts and exclusions never cost a slot.
 */
function localizedPositiveRun(scan: EngagementRankScan) {
  const ranks = postEngagementRanks;
  // Sort just the index keys for a short window. DESC (nulls first)
  // lets Postgres choose the recent-roots range instead of walking the
  // all-time rank index. All three keys are non-null. Keep the rank-first
  // order for long or open windows where a full sort is expensive.
  const order = shortRankWindow(scan.window)
    ? [desc(ranks.engagementRank), desc(ranks.createdAt), desc(ranks.postId)]
    : rankOrder();
  return orderedPositiveRoots(scan, order);
}

/**
 * Trending also mixes in recent posts with engagement. The same index
 * already excludes zero-score rows and carries the languages and date.
 * Chronological ties are broken by post id, never engagement.
 */
export function selectRecentEngagedRoots(
  scan: Pick<EngagementRankScan, 'where' | 'limit'> & {
    window: { since: Date; until: Date };
    languages: readonly string[];
  },
) {
  const ranks = postEngagementRanks;
  return orderedPositiveRoots(
    withAudienceReferences({ ...scan, lane: 'trending', isReply: false, tiebreak: 'createdAt' }),
    [sql`${ranks.createdAt} desc nulls last`, sql`${ranks.postId} desc nulls last`],
  );
}

function orderedPositiveRoots(scan: EngagementRankScan, order: SQL[]) {
  const ranks = postEngagementRanks;
  const db = scan.db ?? getDb();
  const ordered = db
    .select({
      postId: ranks.postId,
      engagementRank: ranks.engagementRank,
      createdAt: ranks.createdAt,
    })
    .from(ranks)
    .where(
      and(
        gt(ranks.engagementRank, 0),
        ...windowSql(ranks.createdAt, scan.window),
        ...sidePrefilters(scan),
      ),
    )
    .orderBy(...order)
    .as(getTableName(ranks));
  const eligible = db
    .select()
    .from(posts)
    .where(and(eq(posts.id, ranks.postId), listedSql(), scan.where))
    .limit(1)
    .as(getTableName(posts));
  // Project only posts: selecting the rank row too would fetch has_video,
  // which is absent from the general covering index.
  return db
    .select({ ...getTableColumns(posts), engagementScore: postRankSql() })
    .from(ordered)
    .innerJoinLateral(eligible, sql`true`)
    .orderBy(...order)
    .limit(scan.limit);
}

export function shortRankWindow(window: EngagementRankWindow | undefined): boolean {
  const { since, until } = window ?? {};
  return !!since && !!until && until.getTime() - since.getTime() <= LOCALIZED_RANK_WINDOW_MS;
}

/**
 * A sparse language may have only a dozen unranked originals in a week.
 * Walking the chrono index until LIMIT is satisfied can read tens of
 * thousands of unrelated posts. In short windows keep ordering outside the
 * filter so Postgres can intersect the language and date indexes, including
 * on the timeout path. Wider scans retain the ordered index walk.
 */
function recentKeys(scan: EngagementRankScan, band: 'all' | 'nonPositive') {
  const db = scan.db ?? getDb();
  const score = postRankSql();
  const keys = db
    .select({ id: posts.id, createdAt: posts.createdAt, score: score.as('recent_score') })
    .from(posts)
    .where(
      and(
        band === 'nonPositive' ? sql`${score} <= 0` : undefined,
        ...postsPredicates(scan),
        ...windowSql(posts.createdAt, scan.window),
      ),
    );
  const filterFirst =
    (scan.lane === 'popular' || band === 'nonPositive') &&
    scan.languages &&
    shortRankWindow(scan.window);
  // OFFSET 0 prevents flattening. Drizzle omits a numeric zero.
  return (filterFirst ? keys.offset(sql`0` as unknown as number) : keys).as('matching');
}

function localizedRemainder(scan: EngagementRankScan, limit: number) {
  const db = scan.db ?? getDb();
  const matching = recentKeys(scan, 'nonPositive');
  const page = db
    .select()
    .from(matching)
    .orderBy(desc(matching.score), desc(matching.createdAt), desc(matching.id))
    .limit(limit)
    .as('rest_page');
  return db
    .select({ ...getTableColumns(posts), engagementScore: page.score })
    .from(page)
    .innerJoin(posts, eq(posts.id, page.id))
    .orderBy(desc(page.score), desc(page.createdAt), desc(page.id));
}

function rankOrder() {
  return [
    sql`${postEngagementRanks.engagementRank} desc nulls last`,
    sql`${postEngagementRanks.createdAt} desc nulls last`,
    sql`${postEngagementRanks.postId} desc nulls last`,
  ];
}

/** A run read from `post_engagement_ranks`, in its index order. */
function sideRunQuery(
  scan: EngagementRankScan,
  fields: Record<string, SQL.Aliased | AnyPgColumn | SQL>,
  sign: 'positive' | 'negative',
  limit: number | SQL,
) {
  const ranks = postEngagementRanks;
  const conditions: SQL[] = [
    sign === 'positive' ? gt(ranks.engagementRank, 0) : lt(ranks.engagementRank, 0),
    ...windowSql(ranks.createdAt, scan.window),
    ...sidePrefilters(scan),
    listedSql(),
    sideCallerPredicate(scan),
  ];
  if (scan.after) {
    // Implied by the keyset; stated so the index scan STARTS at the cursor
    // instead of filtering its way down to it.
    conditions.push(lte(ranks.engagementRank, scan.after.score));
    conditions.push(keysetSql(ranks.engagementRank, ranks.createdAt, ranks.postId, scan.after));
  }
  // `nulls last` is the index's own spelling. Every key is NOT NULL, so it orders
  // nothing differently; without it the ORDER BY does not match the index and the
  // planner adds a sort.
  const order =
    scan.tiebreak === 'createdAt'
      ? rankOrder()
      : [sql`${ranks.engagementRank} desc nulls last`, sql`${ranks.postId} desc nulls last`];
  return (scan.db ?? getDb())
    .select(fields)
    .from(ranks)
    .innerJoin(posts, eq(posts.id, ranks.postId))
    .where(and(...conditions))
    .orderBy(...order)
    .limit(limit as number);
}

/** The rank-0 run, read from `posts` in `(created_at desc, id desc)` order. */
function zeroRunQuery(scan: EngagementRankScan, limit: SQL) {
  const engagementScore = postRankSql();
  const conditions: SQL[] = [
    sql`${engagementScore} = 0`,
    ...windowSql(posts.createdAt, scan.window),
    listedSql(),
    ...postsPredicates(scan),
  ];
  // A cursor above 0 is before every rank-0 post; at 0 it continues by
  // (created_at, id). (Below 0 this run is not read at all.)
  if (scan.after && scan.after.score === 0) {
    // The first bound is implied by the second; stated so the chrono index scan
    // STARTS at the cursor. Without it a cursor two days deep filtered its way
    // past 212,801 newer rows on the replica (388 ms) before reaching the page.
    conditions.push(lte(posts.createdAt, scan.after.createdAt));
    conditions.push(
      or(
        lt(posts.createdAt, scan.after.createdAt),
        and(eq(posts.createdAt, scan.after.createdAt), lt(posts.id, scan.after.id)),
      ) as SQL,
    );
  }
  const order =
    scan.tiebreak === 'id'
      ? [sql`${posts.id} desc nulls last`]
      : scan.lane === 'popular' && scan.languages && !scan.after
        ? recentOriginalsOrder()
        : [sql`${posts.createdAt} desc nulls last`, sql`${posts.id} desc nulls last`];
  return (scan.db ?? getDb())
    .select({
      id: sql<string>`${posts.id}`.as('page_post_id'),
      run: sql<number>`2::int`.as('page_run'),
      k1: sql<number>`0::double precision`.as('page_rank'),
      k2: sql`${posts.createdAt}`.as('page_created_at'),
    })
    .from(posts)
    .where(and(...conditions))
    .orderBy(...order)
    .limit(limit as unknown as number);
}
