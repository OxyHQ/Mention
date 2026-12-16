/**
 * The posts lane of search (`GET /search`): the text predicate, and the page
 * query run under the planner settings and time windows that keep it fast.
 *
 * ## Why the text match is bounded by time (issue #1158)
 *
 * The GIN index on `post_content_variants.search_vector` finds the renditions
 * matching a word, but it cannot order them, and "newest first" is what the
 * page asks for. Unbounded, the only ways to the newest 21 matches are to fetch
 * EVERY match and every one of its posts, then sort (a common-ish word: "climate"
 * matched 3,910 renditions in production, 9,209 buffers read, 6.0 s cold), or to
 * walk posts newest-first checking each one's text (fine for "news", hopeless for
 * a rare word). Both grow with the whole archive.
 *
 * So the page is assembled from time WINDOWS, newest first — the last day, then
 * the week before it, then the month, then everything older — and stops as soon
 * as it has enough rows. Inside a window the text index and the btree on
 * `post_content_variants.post_created_at` (a copy of `posts.created_at`) meet as
 * a BitmapAnd, so only the matches inside the window are fetched: 85 for
 * "climate" in the last week, instead of 3,910. The windows partition time, so
 * concatenating them newest-first IS the newest-first order; nothing is skipped
 * and nothing is re-sorted across windows.
 *
 * Each window bounds `posts.created_at` as well as the rendition's copy. Without
 * the posts-side bound the planner may walk `posts` newest-first from NOW and
 * step over everything newer than the window before reaching it — measured on
 * 1.2M synthetic posts, an older window went from 1.9M buffers to 7k with it.
 *
 * Which of a window's two plans is cheaper — read the matches, or walk `posts`
 * newest-first — depends on how many renditions match, and the planner reads
 * that from the column's statistics. Those are kept at a target of 1000
 * (migration 0066): at the default, every rare word was estimated at ~2,400
 * matches, the oldest window walked 761k posts for "elevenlabs" (30 matches)
 * and timed out (2026-10-15).
 *
 * ## Why this query needs its own planner settings (issue #1140)
 *
 * postgres.js PREPARES every statement, and after five executions on a
 * connection Postgres may switch a prepared statement to a GENERIC plan, one
 * built without looking at the parameters. A generic plan cannot tell a rare
 * word from a common one, or a one-day window from an unbounded one.
 * `plan_cache_mode = force_custom_plan` plans every window with its word and its
 * bounds in hand. `max_parallel_workers_per_gather = 0` removes the other
 * pathology the #1140 measurement found: a parallel newest-first walk under
 * `LIMIT` has every worker run far ahead of the rows the limit needs. And
 * `statement_timeout` is `config.search.maxTimeMS`; the route answers a timeout
 * with 503.
 *
 * All three are `SET LOCAL`, on a transaction, so none of them can leak onto a
 * pooled connection another request picks up next.
 */

import { and, eq, exists, gte, inArray, lt, sql, type SQL } from 'drizzle-orm';

import { getDb, type DatabaseOrTransaction } from '../../db/postgres';
import { findPostRecords } from '../../db/posts/postRepository';
import type { PostRecord } from '../../db/posts/postRecord';
import { postContentVariants } from '../../db/schema/postContent';
import { posts } from '../../db/schema/posts';
import { chronoOrderBy } from '../../mtn/feed/CursorBuilder';
import { config } from '../../config';
import { relevantSearchResults } from './relevance';
import { normalizeTsQuery } from './normalizeTsQuery';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How far back each window reaches from the newest bound, newest first. After
 * the last one comes a final window with no lower bound. Sized from production
 * (2026-09-25): ~2k posts a day, ~39k a week, ~350k a month, 1.46M in all.
 */
export const POST_SEARCH_WINDOWS_MS: readonly number[] = [DAY_MS, 7 * DAY_MS, 30 * DAY_MS];

// Media, previews and larger pages can still be short of a full page after a week. The
// previous 23-day jump then hit the statement timeout in production, even
// when only days eight through ten were needed. Keep the two common windows
// and bound each remaining slice of the month to at most six days.
const SHORT_WINDOWS_MS = [1, 7, 12, 18, 24, 30].map((days) => days * DAY_MS);

/** A `[from, until)` span of `created_at`; an absent end is unbounded. */
export interface PostSearchWindow {
  from?: Date;
  until?: Date;
}

/**
 * The windows, newest first, reaching back from `newest` — the search cursor's
 * `created_at`, or now. They partition time: each window's `from` is the next
 * one's `until`.
 */
export function postSearchWindows(newest: Date, smallWindows = false): PostSearchWindow[] {
  const spans = smallWindows ? SHORT_WINDOWS_MS : POST_SEARCH_WINDOWS_MS;
  const bounds = spans.map((span) => new Date(newest.getTime() - span));
  return [
    { from: bounds[0] },
    ...bounds.slice(1).map((from, index) => ({ from, until: bounds[index] })),
    { until: bounds[bounds.length - 1] },
  ];
}

function withinWindow(
  column: typeof posts.createdAt | typeof postContentVariants.postCreatedAt,
  window: PostSearchWindow,
): SQL[] {
  return [
    ...(window.from ? [gte(column, window.from)] : []),
    ...(window.until ? [lt(column, window.until)] : []),
  ];
}

function renditionMatch(textQuery: string | SQL, window: PostSearchWindow, match?: SQL) {
  const parsed =
    typeof textQuery === 'string' ? sql`websearch_to_tsquery('english', ${textQuery})` : textQuery;
  return and(
    sql`${postContentVariants.searchVector} @@ ${parsed}`,
    ...withinWindow(postContentVariants.postCreatedAt, window),
    match,
  );
}

/**
 * Whether any rendition of the post matches `textQuery`, optionally inside a
 * time window.
 *
 * `websearch_to_tsquery` is the parser whose input language matches what a
 * user types (quoted phrases, `or`, a leading `-`), and unlike `to_tsquery` it
 * cannot raise a syntax error on arbitrary input. The GIN-indexed
 * `search_vector` is what lets a rare word be found without a scan.
 */
export function postTextMatchSql(
  textQuery: string | SQL,
  window: PostSearchWindow = {},
  match?: SQL,
): SQL {
  return exists(
    getDb()
      .select({ one: sql`1` })
      .from(postContentVariants)
      .where(
        and(eq(postContentVariants.postId, posts.id), renditionMatch(textQuery, window, match)),
      ),
  ) as SQL;
}

/**
 * Apply the planner settings and parse the search in the same round trip.
 * Deduplicate boolean operands AFTER stemming so the planner does not estimate
 * repeated lexemes as independent predicates. Bind the resulting tsquery in
 * every window, retaining PostgreSQL's phrase/OR/negation interpretation.
 */
export async function applyPostSearchPlanner(
  tx: DatabaseOrTransaction,
  textQuery?: string,
): Promise<SQL> {
  const rows = await tx.execute<{ query: string | null }>(sql`select
    websearch_to_tsquery('english', ${textQuery ?? null})::text as query,
    set_config('plan_cache_mode', 'force_custom_plan', true),
    set_config('max_parallel_workers_per_gather', '0', true),
    set_config('statement_timeout', ${String(config.search.maxTimeMS)}, true)`);
  return sql`${normalizeTsQuery(rows[0].query ?? '')}::tsquery`;
}

/**
 * The ids of one window's page: posts matching `where` and the text, inside the
 * window on BOTH sides — the rendition's copy of `created_at`, which is what
 * the BitmapAnd uses, and `posts.created_at`, which keeps a newest-first walk
 * from starting above the window. Exported for the plan test.
 */
export function postSearchWindowQuery(
  db: DatabaseOrTransaction,
  where: SQL | undefined,
  textQuery: string | SQL,
  window: PostSearchWindow,
  limit: number,
  match?: SQL,
) {
  return db
    .select({ id: posts.id })
    .from(posts)
    .where(
      and(
        where,
        ...withinWindow(posts.createdAt, window),
        postTextMatchSql(textQuery, window, match),
      ),
    )
    .orderBy(...chronoOrderBy())
    .limit(limit);
}

/**
 * A sparse text + media search can exhaust a whole week before filling a
 * page. In the regular semi-join Postgres can walk posts (and probe media)
 * before checking the text. Drive the lookup from distinct matching post
 * ids instead. The lateral LIMIT is per primary key, so only text hits can
 * trigger a media probe. The page limit still follows every visibility,
 * cursor and media condition, even for posts with several renditions.
 */
export function mediaSearchWindowQuery(
  db: DatabaseOrTransaction,
  where: SQL | undefined,
  textQuery: string | SQL,
  window: PostSearchWindow,
  limit: number,
  match?: SQL,
) {
  // Renditions carry the same immutable post timestamp. Order their narrow
  // keys first, so LIMIT can stop the lateral lookups at the last eligible
  // result instead of sorting every eligible post after checking its media.
  const hits = db
    .selectDistinct({
      createdAt: postContentVariants.postCreatedAt,
      postId: postContentVariants.postId,
    })
    .from(postContentVariants)
    .where(renditionMatch(textQuery, window, match))
    .orderBy(
      sql`${postContentVariants.postCreatedAt} desc nulls last`,
      sql`${postContentVariants.postId} desc nulls last`,
    )
    .as('hits');
  const eligible = db
    .select({ id: posts.id })
    .from(posts)
    .where(and(eq(posts.id, hits.postId), ...withinWindow(posts.createdAt, window), where))
    .limit(1)
    .as('eligible');
  return db
    .select({ id: eligible.id })
    .from(hits)
    .innerJoinLateral(eligible, sql`true`)
    .orderBy(sql`${hits.createdAt} desc nulls last`, sql`${hits.postId} desc nulls last`)
    .limit(limit);
}

/** The text half of a posts search. */
export interface PostSearchText {
  query: string;
  requiresMedia?: boolean;
  /** A non-paging preview of a known subject. */
  topicPreview?: boolean;
  /** A recheck on each candidate rendition beside the text match (`postSearchText`: a cashtag's). */
  match?: SQL;
  /**
   * The newest `created_at` the page may contain — the cursor's, when paging.
   * The windows reach back from here, so page two starts at page one's end
   * rather than re-walking the day before it. Defaults to now.
   */
  newest?: Date;
}

/**
 * One newest-first page of the posts matching `where` (and `text`, when there
 * is one), planned per search.
 *
 * `where` must already carry the cursor's keyset bound when paging; the windows
 * only narrow it.
 */
export async function findPostSearchPage(
  where: SQL | undefined,
  limit: number,
  text?: PostSearchText,
): Promise<PostRecord[]> {
  return getDb().transaction(async (tx) => {
    const parsedQuery = await applyPostSearchPlanner(tx, text?.query);
    if (!text) {
      return findPostRecords(where, { orderBy: chronoOrderBy(), limit }, tx);
    }

    // Look further only within windows we already need. Never open an
    // older window merely to fill the shortlist, or hydrate extra posts.
    const smallWindows = text.requiresMedia || text.topicPreview || limit > 20;
    const windowQuery = text.requiresMedia ? mediaSearchWindowQuery : postSearchWindowQuery;
    const ids: string[] = [];
    for (const [index, window] of postSearchWindows(
      text.newest ?? new Date(),
      smallWindows,
    ).entries()) {
      const pool = text.topicPreview && index < 2 ? limit * 3 : limit;
      const page = await windowQuery(tx, where, parsedQuery, window, pool - ids.length, text.match);
      ids.push(...page.map((row) => row.id));
      if (ids.length >= limit) break;
    }
    if (ids.length === 0) return [];
    if (text.topicPreview && ids.length > limit) {
      // Read only the fields needed to compare the primary renditions.
      // No profile resolution, attachments, translations or viewer state.
      const rows = await tx
        .select({
          id: posts.id,
          author: posts.oxyUserId,
          title: posts.contentTitle,
          tags: posts.hashtags,
          reply: posts.isReply,
          body: sql<string | null>`left(${postContentVariants.body}, 1200)`,
        })
        .from(posts)
        .leftJoin(
          postContentVariants,
          and(eq(postContentVariants.postId, posts.id), eq(postContentVariants.position, 0)),
        )
        .where(inArray(posts.id, ids))
        .orderBy(...chronoOrderBy());
      const shortlist = relevantSearchResults(
        rows.map((row) => ({
          id: row.id,
          user: { id: row.author ?? undefined },
          content: { text: row.body ?? '', title: row.title ?? undefined },
          metadata: { hashtags: row.tags ?? [] },
          replyContext: row.reply,
        })),
        { textQuery: text.query },
      );
      return findPostRecords(
        inArray(
          posts.id,
          shortlist.slice(0, limit).map((row) => row.id),
        ),
        { orderBy: chronoOrderBy() },
        tx,
      );
    }
    return findPostRecords(inArray(posts.id, ids), { orderBy: chronoOrderBy() }, tx);
  });
}

/** Most viewed first: `stats_views_count`, then `id`, both descending. */
export function viewsOrderBy(): SQL[] {
  return [sql`${posts.statsViewsCount} desc`, sql`${posts.id} desc`];
}

/**
 * {@link findPostSearchPage} ordered by views (`GET /search?sort=views`), under the same planner
 * settings and execution bound.
 *
 * Not read one time window at a time: the windows exist so a NEWEST-first text match stops at
 * the first window that fills the page, and a views order has no such early stop — every match
 * is a candidate. The text match therefore runs once over every rendition, through the GIN
 * index, and the statement is still bounded by `config.search.maxTimeMS`; a match too broad for
 * that answers 503 like any other timed-out search. The `sort=views` caller narrows it first
 * with the video and upload-date filters it is offered beside.
 */
export async function findPostSearchPageByViews(
  where: SQL | undefined,
  limit: number,
  text?: { query: string; match?: SQL },
): Promise<PostRecord[]> {
  return getDb().transaction(async (tx) => {
    const parsedQuery = await applyPostSearchPlanner(tx, text?.query);
    const matched = text ? and(where, postTextMatchSql(parsedQuery, {}, text.match)) : where;
    const page = await tx
      .select({ id: posts.id })
      .from(posts)
      .where(matched)
      .orderBy(...viewsOrderBy())
      .limit(limit);
    if (page.length === 0) return [];
    return findPostRecords(
      inArray(
        posts.id,
        page.map((row) => row.id),
      ),
      { orderBy: viewsOrderBy() },
      tx,
    );
  });
}
