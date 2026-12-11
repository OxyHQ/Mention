/**
 * Feed Query Builder — the CONTENT predicates the discovery feeds share.
 *
 * ## What this file no longer contains, and why
 *
 * An earlier version also carried `buildQuery` (plus `buildBaseQuery`,
 * `applyFilters`, `buildSavedPostsQuery`) and four single-feed builders
 * (`buildForYouQuery`, `buildFollowingQuery`, `buildExploreQuery`,
 * `buildMediaQuery`). Every one of them had ZERO production callers at the time
 * of the port — the feed engine's source modules build their own predicates —
 * and the four single-feed builders had no callers at all, not even a test.
 * They are DELETED rather than translated: the migration contract forbids
 * carrying dead code across, and a dead query builder rewritten into SQL is
 * the most expensive possible form of that.
 *
 * `feedQueryBodyPaths.test.ts` went with them, and it is worth saying why that
 * is not a loss of coverage. It existed because document-query keys are STRINGS:
 * a clause still keyed on the retired `content.text` compiled, ran, and matched
 * zero documents, so "matched nothing" was indistinguishable from "nothing to
 * match" unless the query object itself was asserted. In this schema the body is
 * `post_content_variants.body`, reached through a typed drizzle column — a wrong
 * name is a `tsc` error, not a silent empty result. The hazard the test guarded
 * is unrepresentable, so the test has nothing left to guard.
 *
 * ## Predicates, not query objects
 *
 * Both survivors return a drizzle `SQL` condition rather than a mutable match
 * object. Composition is `and(...)` at the call site, which is also why the
 * old `$and`-appending helpers are gone: there is no shared mutable map
 * whose `$or` key a later writer can clobber, so the entire class of "the
 * cursor silently dropped the content filter" bug has no analogue here.
 */

import {
  GIF_LIKE_MAX_BITRATE_BPS,
  GIF_LIKE_MAX_DURATION_SEC,
  GIF_LIKE_MAX_EDGE_PX,
  MtnConfig,
  PostType,
  PostVisibility,
} from '@mention/shared-types';
import {
  and,
  eq,
  exists,
  gt,
  gte,
  inArray,
  isNull,
  or,
  sql,
  type SQL,
  type SQLWrapper,
} from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { qualified } from '@oxy.so/db';
import { getDb } from '../db/postgres';
import { postAttachments, postMedia, posts } from '../db/schema';

export interface VideosQueryOptions {
  /** Minimum video duration in seconds (defaults to {@link MtnConfig.videosFeed.minDurationSec}). */
  minDurationSec?: number;
  /**
   * Restrict to videos with this stored orientation.
   * Omit to use {@link MtnConfig.videosFeed.defaultOrientation} (`portrait`).
   * Pass `'all'` to include every orientation with persisted metadata.
   */
  orientation?: 'portrait' | 'landscape' | 'square' | 'all';
}

/** The stored facts of a video media row {@link notGifLikeVideoSql} reads. */
export interface VideoFactColumns {
  width: SQLWrapper;
  height: SQLWrapper;
  durationSec: SQLWrapper;
  sizeBytes: SQLWrapper;
  mime: SQLWrapper;
  hasAudio: SQLWrapper;
}

/**
 * "This video media row is not GIF-like": the SQL twin of `isGifLikeMedia`
 * (`@mention/shared-types`, `videoKind.ts`), which the media resolver stamps on
 * the wire as `gifLike`. A row is GIF-like when it is shorter than
 * `GIF_LIKE_MAX_DURATION_SEC`, no bigger than `GIF_LIKE_MAX_EDGE_PX` on its
 * longest side, under `GIF_LIKE_MAX_BITRATE_BPS`, or an animated image turned
 * video (an `image/*` MIME type), or has no audio track (`has_audio = false`).
 * Each signal abstains when its fact is NULL, like the TypeScript rule, and
 * every arm is NULL-safe so a row is never dropped by three-valued logic.
 *
 * The recommendation surfaces leave these rows out: every Videos lane, Clips and
 * Watch's suggestions state their media rule through
 * {@link FeedQueryBuilder.videoMediaConditions} or
 * {@link FeedQueryBuilder.buildVideosQuery}, which both carry it. The bitrate is
 * compared multiplied out, never divided, so no row can divide by zero.
 */
export function notGifLikeVideoSql(c: VideoFactColumns = postMedia): SQL {
  return sql`(not (coalesce(${c.durationSec}, 0) > 0 and ${c.durationSec} < ${GIF_LIKE_MAX_DURATION_SEC})
    and not (coalesce(${c.width}, 0) > 0 and coalesce(${c.height}, 0) > 0
      and greatest(${c.width}, ${c.height}) <= ${GIF_LIKE_MAX_EDGE_PX})
    and not coalesce(lower(btrim(${c.mime})) like 'image/%', false)
    and not coalesce(${c.hasAudio} = false, false)
    and not (coalesce(${c.sizeBytes}, 0) > 0 and coalesce(${c.durationSec}, 0) > 0
      and ${c.sizeBytes} * 8.0 < ${GIF_LIKE_MAX_BITRATE_BPS}::float8 * ${c.durationSec}))`;
}

/**
 * A post that carries a video: a `video` post, or one with a video among its media. The two
 * shapes `videoOnlyFilter.keep` recognizes and no attachment branch (that predicate has none), so
 * a page is never spent on posts the filter then drops. Shared by the profile's videos tab and
 * Subscriptions (`following_videos`).
 */
export function carriesVideoSql(): SQL {
  return or(
    eq(posts.type, PostType.VIDEO),
    sql`exists ${getDb()
      .select({ one: sql`1` })
      .from(postMedia)
      .where(and(eq(postMedia.postId, posts.id), eq(postMedia.type, 'video')))}`,
  ) as SQL;
}

/**
 * "This post is not a boost."
 *
 * A column is always present (there is no separate "missing field" state), so the disjunction collapses to one `IS NULL` — and unlike
 * `<>`, `IS NULL` is total, so no row is dropped by three-valued logic.
 */
/**
 * The PUBLIC posts written in one of the followed `communityIds` — the
 * community half of the Following feed. A community's posts are authored by
 * its members, so `followedAuthorsSql` cannot reach them; this reaches them by
 * `community_oxy_user_id`, on `post_community_chrono_v1`, inside the same
 * `since` window. PUBLIC only, and stated here rather than by each caller:
 * following a community grants no followers-only access to the people who wrote
 * in it. Matches NOTHING for an empty list.
 */
export function followedCommunitiesSql(communityIds: readonly string[], since?: Date): SQL {
  if (communityIds.length === 0) return sql`false`;
  return and(
    sql`${posts.communityOxyUserId} = any(${sql.param([...communityIds])}::text[])`,
    eq(posts.visibility, PostVisibility.PUBLIC),
    since ? gte(posts.createdAt, since) : undefined,
  ) as SQL;
}

export function notARepostSql(): SQL {
  return isNull(posts.repostOf);
}

/**
 * "This post is not the collapsed half of a cross-post."
 *
 * A creator who publishes the same photo and caption to Instagram and to Threads
 * reaches us as TWO objects, and both are kept — they have independent
 * permalinks, replies, likes, edits and moderation state, and merging them would
 * destroy all of that to fix a rendering problem. What a reader should see is one
 * card, so `services/posts/PostEquivalenceService` marks every non-preferred member of
 * an equivalence cluster and this excludes them.
 *
 * IT IS A QUERY TERM, NOT A POST-FETCH FILTER, AND THAT IS THE POINT.
 *
 *   Dropping the duplicates after the page is fetched returns 20 rows that
 *   render 12 cards — the feed pages correctly and LOOKS short, which reads to a
 *   user as "the feed ran out" and to an operator as a ranking change. Excluding
 *   them in the query means the page is filled with real candidates before it is
 *   cut.
 *
 * WHICH SURFACES TAKE IT — a policy, and a mechanism that does not yet serve it
 *
 *   The POLICY. A mute is a reader's standing preference and belongs to every
 *   surface; a collapse is a RENDERING choice for surfaces that are CHOOSING
 *   what to show. The collections a reader assembled by hand — bookmarks, the
 *   profile likes tab — are not choosing, and hiding the Threads copy somebody
 *   explicitly saved would be losing their bookmark rather than de-duplicating a
 *   feed. Source-specific reply trees are not choosing either: a reply to the
 *   Instagram post is the INSTAGRAM post's reply. That policy is settled.
 *
 *   The MECHANISM is spelling this term at each call site, and it is weaker than
 *   the policy it serves. ~50 sites carry it; three deliberately do not. Nothing
 *   distinguishes a decision from an omission, so forgetting one is silent and
 *   has happened repeatedly — eleven surfaces at once most recently, including
 *   the Videos and Media lanes, which a Meta cross-post (a photo or a video) was
 *   likeliest of all to be seen twice in.
 *
 *   The argument that this MUST be per-surface does not survive reading the
 *   exempt code: `savedSource` and `gatherAuthorLikes` reach `posts` through
 *   `inArray(posts.id, …)` after paging `bookmarks`/`likes`. They never scan, so
 *   they could not inherit a default applied to the scanning reader path — the
 *   exemptions cost nothing. Compare `mtn/feed/feedSafety.ts`, whose docblock
 *   records the same shape of gate being copy-pasted per feed until
 *   `ForYouFeed.fetchPopular` leaked NSFW into For You, and which was then
 *   centralised for exactly this reason.
 *
 *   So treat per-surface as the CURRENT mechanism, not the intended one. The
 *   deeper fix is a shared `readerVisibleSql()` (public + published + not
 *   collapsed) that reader surfaces spell instead of the three terms separately,
 *   leaving the exemptions a visibly different function name rather than an
 *   invisible absent term. Until then, `crosspostCollapseSurfaces.test.ts` and
 *   `controllers/crosspostControllerFeeds.test.ts` drive every surface and pin
 *   all three exemptions.
 *
 * `IS NOT TRUE` rather than `= false` for the reason every shared predicate in
 * this file spells its negations that way: the column is `NOT NULL` today, so
 * the two agree, and they stop agreeing the moment anything makes it nullable —
 * at which point `= false` silently drops every row instead of erroring.
 */
export function notCollapsedCrosspostSql(): SQL {
  return sql`${qualified(posts.crosspostCollapsed)} is not true`;
}

/**
 * Exclude post ids the viewer has already been shown.
 *
 * Returns `undefined` for an empty set so the caller can drop the term entirely
 * rather than emit a degenerate `<> all('{}')`. The ids are not shape-checked
 * (`@oxy.so/db`): a text id that names no row already produces exactly the
 * "no such post" answer the caller wanted.
 *
 * ONE array parameter, not one parameter per id. The seen set runs to 1,000 ids,
 * and `NOT IN ($1, …, $1000)` is a different statement text for every set size:
 * each one is parsed, planned and prepared again on its connection, and each
 * prepared copy stays on the server. `<> all($1::text[])` is one statement
 * whatever the set holds.
 *
 * `column` is the post id to test, `posts.id` unless the scan drives from a
 * child table: the Videos lane tests `post_media.post_id`, so a seen post is
 * stepped over on the media index entry instead of by a probe into `posts`.
 */
export function excludeSeenSql(
  seenPostIds: readonly string[],
  column: AnyPgColumn = posts.id,
): SQL | undefined {
  if (seenPostIds.length === 0) return undefined;
  return sql`${qualified(column)} <> all(${sql.param([...seenPostIds])}::text[])`;
}

/**
 * "This post's author is none of `ids`" — for a NULLABLE author column.
 *
 * `posts.oxy_user_id` is nullable (the raw federated `insertMany` path can omit
 * it, per `db/schema/posts.ts`), and here the intended meaning and SQL disagree
 * in a way that costs rows silently:
 *
 *   - Intended: a post with no author is trivially "not one of these".
 *   - SQL `oxy_user_id NOT IN (a, b)` evaluates to NULL when the column is NULL,
 *     and a NULL predicate excludes the row.
 *
 * So the direct translation drops every author-less post from Explore and every
 * other feed that excludes the viewer's own follows — with no error, looking
 * exactly like a ranking change. The `IS NULL` arm restores the intended semantics.
 */
export function authorNotInSql(ids: readonly string[]): SQL | undefined {
  if (ids.length === 0) return undefined;
  return sql`(${qualified(posts.oxyUserId)} is null or ${qualified(posts.oxyUserId)} <> all(${sql.param([...ids])}::text[]))`;
}

export class FeedQueryBuilder {
  /**
   * Content predicate for the Videos (Reels) feed.
   *
   * Matches public, published posts carrying at least one video item with
   * persisted metadata: durationSec ≥ min (when known), orientation, width and
   * height. Both native and federated posts are included. Boosts are excluded
   * (the underlying original is surfaced instead). Replies flow through so
   * multi-post threads can still be sliced.
   *
   * UNKNOWN IS NOT A VALUE. Duration applies WHEN KNOWN and abstains when
   * absent. Measured against production (2026-07-30): of 9,465 posts carrying a
   * video media item, `durationSec` is present on 5.9% — and on 0% of the last
   * day's arrivals. A plain `>=` on a mostly-absent field was not enforcing a
   * 20-second policy on the corpus; it was discarding 94% of it and enforcing
   * the policy on the remainder (the shipped default pool was 147 of 9,465).
   * The real fix is upstream — `enrichFromOxy` reads metadata Oxy already holds
   * for 79% of them — and this does not substitute for it.
   *
   * A correlated `EXISTS`: the conditions must all hold on ONE media row, not be spread
   * across several. Built through drizzle's query builder rather than a hand-
   * written `sql` template so the correlated `post_media.post_id = posts.id`
   * renders FULLY QUALIFIED — the failure mode documented in `@oxy.so/db`
   * (both names resolving against the subquery's own table, matching nothing,
   * raising no error) is exactly what this shape would otherwise invite.
   *
   * CONTENT PREDICATE + SEEN SET ONLY — deliberately NO cursor. Every consumer
   * feeds a RANKED pipeline whose page order is a score, not an id, so a cursor
   * bound here would drop candidates on an axis nothing sorts by.
   *
   * ## It STAYS, and its remaining caller is the reason
   *
   * The chronological Videos lane no longer uses this — it drives from
   * `post_media` through {@link FeedQueryBuilder.videoMediaConditions}, because
   * only that direction can reach `post_media_video_chrono_idx`.
   * `popularVideosSource` still does, and should: it orders by the ENGAGEMENT
   * composite, so it reaches its rows through `selectPostsByEngagementRank`
   * (`posts_engagement_rank_idx`, or `post_engagement_ranks`) and
   * needs exactly what this returns — a cheap yes/no about qualifying media, with
   * set semantics free. Rewriting that one to drive from `post_media` would trade
   * an index it uses for one it cannot order by.
   */
  static buildVideosQuery(seenPostIds: readonly string[], options: VideosQueryOptions = {}): SQL {
    const minDurationSec = options.minDurationSec ?? MtnConfig.videosFeed.minDurationSec;
    const orientation = options.orientation ?? MtnConfig.videosFeed.defaultOrientation;

    const mediaConditions: SQL[] = [
      eq(postMedia.postId, posts.id),
      eq(postMedia.type, 'video'),
      // Duration when known, abstain when absent.
      or(gte(postMedia.durationSec, minDurationSec), isNull(postMedia.durationSec)) as SQL,
      gt(postMedia.width, 0),
      gt(postMedia.height, 0),
      // A video Oxy no longer serves (ADR 0043) is no video to watch.
      isNull(postMedia.withheld),
      // Nor is a GIF in a video's clothes: it plays inline in its post, never here.
      notGifLikeVideoSql(),
    ];

    // `'all'` is the one setting whose NAME promises no filtering, so it must
    // not compile to a filter.
    if (orientation !== 'all') {
      mediaConditions.push(eq(postMedia.orientation, orientation));
    }

    const conditions: SQL[] = [
      eq(posts.visibility, PostVisibility.PUBLIC),
      eq(posts.status, 'published'),
      notCollapsedCrosspostSql(),
      exists(
        getDb()
          .select({ one: sql`1` })
          .from(postMedia)
          .where(and(...mediaConditions)),
      ),
      notARepostSql(),
    ];

    const seen = excludeSeenSql(seenPostIds);
    if (seen) conditions.push(seen);

    return and(...conditions) as SQL;
  }

  /**
   * The same video-media rule as {@link FeedQueryBuilder.buildVideosQuery}, but
   * as conditions on `post_media` ITSELF rather than inside a correlated
   * `EXISTS` — for the caller that DRIVES from that table.
   *
   * ## Why there are two of these and neither is redundant
   *
   * They serve opposite scan directions, and each is wrong for the other's.
   *
   * `buildVideosQuery` states the rule as a predicate over `posts`, which is what
   * a query ordering by ENGAGEMENT needs: `popularVideosSource` sorts on the
   * engagement composite, reaches its rows through `selectPostsByEngagementRank`,
   * and only wants a yes/no about whether each candidate has qualifying media. An
   * `EXISTS` also gives it set semantics for free — a post carrying two matching
   * media rows is one post, with no `DISTINCT` anywhere.
   *
   * This one states the rule where the rows are, which is what a query ordering
   * CHRONOLOGICALLY needs: `post_media_video_chrono_idx` is keyed
   * `(type, orientation, post_created_at desc, post_id desc)`, so a scan driving
   * from `post_media` walks matching media in page order and stops at the page.
   * Fed to the `EXISTS` form instead, that index cannot be reached at all — a
   * correlated subquery is evaluated per candidate post, so its own ordering is
   * never asked for.
   *
   * The cost of driving from here is that set semantics stop being free: one post
   * carrying two matching media rows is TWO rows out of the join. The caller owns
   * that — `selectVideoCandidatesByMediaChrono` uses `DISTINCT ON` — and
   * `videosLaneChrono.test.ts` seeds exactly that post to prove it.
   *
   * The `post_media.post_id = posts.id` correlation is deliberately NOT here: the
   * caller expresses it as a JOIN, which is the only form that lets the planner
   * start from this table.
   */
  static videoMediaConditions(options: VideosQueryOptions = {}): SQL {
    const minDurationSec = options.minDurationSec ?? MtnConfig.videosFeed.minDurationSec;
    const orientation = options.orientation ?? MtnConfig.videosFeed.defaultOrientation;

    const conditions: SQL[] = [
      eq(postMedia.type, 'video'),
      // Duration when known, abstain when absent — the same abstention the
      // `EXISTS` form makes, and the reason `duration_sec` is not an index key.
      or(gte(postMedia.durationSec, minDurationSec), isNull(postMedia.durationSec)) as SQL,
      gt(postMedia.width, 0),
      gt(postMedia.height, 0),
      // Same rule as the `EXISTS` form: a withheld video is no video to watch,
      // nor is a GIF-like one.
      isNull(postMedia.withheld),
      notGifLikeVideoSql(),
    ];

    // `'all'` is the one setting whose NAME promises no filtering, so it must
    // not compile to a filter.
    if (orientation !== 'all') {
      conditions.push(eq(postMedia.orientation, orientation));
    }

    return and(...conditions) as SQL;
  }

  /**
   * The `posts`-side half of the Videos lane: publication state and not a boost —
   * the companion to
   * {@link FeedQueryBuilder.videoMediaConditions} for the media-driven scan,
   * which applies the two halves to the two tables it joins.
   *
   * Identical in meaning to the non-media terms of
   * {@link FeedQueryBuilder.buildVideosQuery}, and the parity is asserted rather
   * than eyeballed: `videosLaneChrono.test.ts` drives both formulations over the
   * fixtures that distinguish them and requires the same posts back.
   */
  static videoPostConditions(): SQL {
    return and(
      eq(posts.visibility, PostVisibility.PUBLIC),
      eq(posts.status, 'published'),
      notCollapsedCrosspostSql(),
      notARepostSql(),
    ) as SQL;
  }

  /**
   * Content predicate for the global Media feed.
   *
   * Mirrors {@link FeedQueryBuilder.buildVideosQuery} but widens the content
   * predicate to ANY media attachment rather than videos only: posts typed
   * IMAGE/VIDEO, posts carrying at least one shared media row, or posts carrying
   * a `media` attachment descriptor. Boosts excluded; replies flow through.
   *
   * CONTENT PREDICATE + SEEN SET ONLY — no cursor, for the reason given above.
   *
   * ## This one CANNOT become a media-driven scan, so do not unify it
   *
   * The obvious next step after the Videos lane — drive from `post_media` and use
   * its chronological index — is unavailable here, and not for want of trying.
   * The predicate below is a three-way `OR`: a post qualifies by `posts.type`
   * being IMAGE/VIDEO, OR by having a `post_media` row, OR by carrying a `media`
   * attachment descriptor. The first and third arms match posts with NO
   * `post_media` row at all, so a scan driven from that table cannot see them and
   * the Media feed would silently lose every one — a shorter page, no error. Only
   * the Videos lane can move, because a video post is defined BY its media row.
   */
  static buildMediaFeedQuery(seenPostIds: readonly string[]): SQL {
    const db = getDb();

    const conditions: SQL[] = [
      eq(posts.visibility, PostVisibility.PUBLIC),
      eq(posts.status, 'published'),
      notCollapsedCrosspostSql(),
      or(
        inArray(posts.type, [PostType.IMAGE, PostType.VIDEO]),
        exists(db.select({ one: sql`1` }).from(postMedia).where(eq(postMedia.postId, posts.id))),
        exists(
          db
            .select({ one: sql`1` })
            .from(postAttachments)
            .where(and(eq(postAttachments.postId, posts.id), eq(postAttachments.type, 'media'))),
        ),
      ) as SQL,
      notARepostSql(),
    ];

    const seen = excludeSeenSql(seenPostIds);
    if (seen) conditions.push(seen);

    return and(...conditions) as SQL;
  }
}
