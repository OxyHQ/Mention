/**
 * User-oriented source modules — the Hashtag, Author, and Saved feed queries
 * plus the `accounts` (custom-feed author list) source and `mutuals`.
 */

import { isAuthorFeedFilter, PostType, PostVisibility } from '@mention/shared-types';
import {
  and,
  arrayOverlaps,
  eq,
  inArray,
  isNull,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { getDb } from '../../../../db/postgres';
import {
  bookmarks,
  lanes,
  likes,
  postAttachments,
  postAuthorships,
  postContentVariants,
  postMedia,
  postMentions,
  posts,
  trendStoryPosts,
  userSettings,
} from '../../../../db/schema';
import { union, type PgColumn } from 'drizzle-orm/pg-core';
import { assemblePostRecords } from '../../../../db/posts/postRepository';
import { ProfileVisibility, requiresAccessCheck } from '../../../../utils/privacyHelpers';
import {
  excludedDisplayModesForTab,
  loadExcludedLaneIds,
} from '../../../../services/feed/laneVisibility';
import { chronoCursorSql, chronoOrderBy } from '../../CursorBuilder';
import {
  chronoKeyset,
  decodeChronoCursor,
  encodeChronoCursor,
} from '../../../../utils/chronoCursor';
import {
  notARepostSql,
  notCollapsedCrosspostSql,
  videoPostSql,
} from '../../../../utils/feedQueryBuilder';
import { trendTermMatchSql } from '../../../../services/trending/termSpace';
import { resolveTrendStory } from '../../../../services/trending/trendStoryCache';
import type { AuthorFeedFilter } from '@mention/shared-types';
import type { CandidatePost, FeedEngineContext, SourceModule } from '../types';
import { audienceSql } from '../../feedLanguage';
import { escapeRegExp } from '@oxy.so/utils/text';

/**
 * The profile feed, fetched down BOTH indexed routes to an author's posts and
 * merged.
 *
 * One predicate cannot do this. "Whose post is this?" is answered by
 * `post_authorships` (the authority) OR by the denormalized `posts.oxy_user_id`,
 * and the two are not redundant — each reaches rows the other cannot:
 *
 *  - the authorship row alone covers accepted COLLABORATORS, and any post whose
 *    denormalized owner is NULL or stale;
 *  - the owner column alone covers a post with NO authorship row at all, which
 *    `insertChildRows` produces whenever it is handed an empty authorship list.
 *
 * Written as `or(...)` in a single scan — the previous shape — both are served,
 * but only `posts_owner_chrono_idx` can be used for the ORDER, so the
 * authorship half degrades into a probe-per-candidate walk. Split into two
 * branches, each one is an index scan on its own axis:
 * `posts_owner_chrono_idx` for the owner branch and
 * `post_authorships_author_chrono_idx` for the authorship branch, the latter
 * being why `post_authorships.post_created_at` exists at all.
 *
 * `union`, NOT `union all`, and this is a correctness bound rather than tidiness:
 * an ordinary post appears in BOTH branches (it has an owner column and an
 * authorship row), so `union all` returns it twice and the outer `LIMIT cap`
 * spends the page on duplicates. Measured — a page of 21 came back with 12
 * distinct posts. `union` de-duplicates on `(id, created_at)`, and `id` is the
 * primary key, so the pair is exactly as unique as the id.
 *
 * Every branch takes the SAME `cap`, which is what makes the merge correct: the
 * newest `cap` rows overall must be among the newest `cap` of each branch. The
 * third branch is a community's posts, which its members author.
 *
 * Measured on 624k posts, page of 21 — flat across author size, where every
 * previous shape traded one size against the other:
 *
 *   ordinary account (2,003 posts)    5.0 ms  ->  0.81-0.95 ms
 *   prolific account (20,000 posts)   5.8 ms  ->  0.93-1.00 ms
 */
export async function fetchAuthored(
  authorId: string,
  scope: SQL[],
  cursor: string | undefined,
  cap: number,
): Promise<CandidatePost[]> {
  const keyset = await chronoCursorSql(cursor);
  const where = keyset ? [...scope, keyset] : scope;
  const db = getDb();

  const ownerBranch = db
    .select({ id: posts.id, createdAt: posts.createdAt })
    .from(posts)
    .where(and(eq(posts.oxyUserId, authorId), ...where))
    .orderBy(...chronoOrderBy())
    .limit(cap);

  // Ordered by the AUTHORSHIP row's copy of the timestamp, not the post's, so
  // the whole branch is served by `post_authorships_author_chrono_idx`. The two
  // are equal by construction (`0021_faithful_bloodstrike`), which
  // `__tests__/authorshipChronoSync.test.ts` asserts rather than assumes.
  const authorshipBranch = db
    .select({ id: posts.id, createdAt: posts.createdAt })
    .from(postAuthorships)
    .innerJoin(posts, eq(posts.id, postAuthorships.postId))
    .where(
      and(
        eq(postAuthorships.oxyUserId, authorId),
        eq(postAuthorships.status, 'accepted'),
        ...where,
      ),
    )
    .orderBy(
      sql`${postAuthorships.postCreatedAt} desc nulls last`,
      sql`${postAuthorships.postId} desc nulls last`,
    )
    .limit(cap);

  // A COMMUNITY's profile is the posts its members wrote in it — authored by
  // them, so neither branch above reaches one. Served by the partial
  // `post_community_chrono_v1`; for every other author it is one empty probe.
  const communityBranch = db
    .select({ id: posts.id, createdAt: posts.createdAt })
    .from(posts)
    .where(and(eq(posts.communityOxyUserId, authorId), ...where))
    .orderBy(...chronoOrderBy())
    .limit(cap);

  const page = union(ownerBranch, authorshipBranch, communityBranch)
    .orderBy(sql`created_at desc nulls last`, sql`id desc nulls last`)
    .limit(cap)
    .as('profile_page');

  // The three scans still sort and deduplicate only keys. Hand the bounded keys
  // to one primary-key lookup in the same statement so Postgres can batch them.
  const pageIds = db.select({ id: page.id }).from(page);
  const rows = await db
    .select()
    .from(posts)
    .where(sql`${posts.id} = any(array(${pageIds}))`)
    .orderBy(...chronoOrderBy());
  return assemblePostRecords(rows, db);
}

/** Run a chronological post scan with the shared keyset + order. */
/**
 * The chronological read behind `keywords`, `trendTerms`, `accounts`, `lane`,
 * `mutuals` and a profile's mentions tab. `audience` is the reader's audience
 * gate (`audienceSql`), inside the LIMIT; the mentions tab passes none, as the
 * rest of a profile does.
 */
async function fetchChrono(
  conditions: SQL[],
  cursor: string | undefined,
  cap: number,
  audience?: SQL,
): Promise<CandidatePost[]> {
  const keyset = await chronoCursorSql(cursor);
  const where = [...conditions, ...(keyset ? [keyset] : []), ...(audience ? [audience] : [])];

  const db = getDb();
  const rows = await db
    .select()
    .from(posts)
    .where(and(...where))
    .orderBy(...chronoOrderBy())
    .limit(cap);
  return assemblePostRecords(rows, db);
}

/** `keywords`: posts matching hashtags (Hashtag feed) and/or content keywords (custom). */
export const keywordsSource: SourceModule = {
  id: 'keywords',
  kind: 'source',
  userComposable: true,
  gather: async (ctx, params, cap) => {
    const hashtags = Array.isArray(params.hashtags)
      ? (params.hashtags as string[]).map((t) => t.toLowerCase())
      : [];
    const keywords = Array.isArray(params.keywords) ? (params.keywords as string[]) : [];

    if (hashtags.length === 0 && keywords.length === 0) return [];

    const conditions: SQL[] = [
      eq(posts.visibility, 'public'),
      eq(posts.status, 'published'),
      notCollapsedCrosspostSql(),
    ];
    const alternatives: SQL[] = [];

    if (keywords.length > 0) {
      // One alternation matching any keyword, rather than N separate EXISTS
      // scans over the same child table. `~*` is the case-insensitive POSIX
      // regex — the direct analogue of the JS `RegExp(..., 'i')` this replaces.
      const pattern = keywords.map(escapeRegExp).join('|');
      alternatives.push(
        sql`exists ${getDb()
          .select({ one: sql`1` })
          .from(postContentVariants)
          .where(
            and(
              eq(postContentVariants.postId, posts.id),
              sql`${postContentVariants.body} ~* ${pattern}`,
            ),
          )}`,
      );
      // `arrayOverlaps`, never a raw `${array}::text[]`: a JS array interpolated
      // into a `sql` template binds as a ROW CONSTRUCTOR (`($1, $2)`), which
      // Postgres refuses to cast to `text[]` — so the whole query THROWS at
      // runtime rather than matching nothing. Keep the indexed overlap operator
      // bare: WHERE rejects NULL naturally, and coalesce hides the GIN condition.
      alternatives.push(
        arrayOverlaps(
          posts.hashtags,
          keywords.map((k) => k.toLowerCase()),
        ),
      );
    }

    if (hashtags.length > 0) {
      alternatives.push(arrayOverlaps(posts.hashtags, hashtags));
    }

    conditions.push(or(...alternatives) as SQL);

    return fetchChrono(conditions, ctx.cursor, cap, audienceSql(ctx));
  },
};

/**
 * `trendTerms`: the posts behind ONE trend — what a reader lands on after
 * pressing it.
 *
 * Matched with {@link trendTermMatchSql} — the SAME definition the detection
 * batch counts over, shared rather than restated. A feed that matched less than
 * detection counted would open a reported trend onto a screen missing exactly
 * the posts that made it trend, which is why the two must not be able to drift.
 *
 * That is also why the descriptor's term is not the end of it: a row may stand
 * for several terms after co-occurrence merged them, and those live on the trend
 * ROW rather than in the descriptor — a descriptor carrying the whole list would
 * go stale the moment the next batch reshaped the story.
 *
 * `fetchChrono` orders on the CURSOR's own keyset (`created_at`, then `id`) —
 * never `id` alone. `posts.id` holds pre-cutover ObjectId hex AND post-cutover
 * uuid v7, so it is not a chronological axis at all: an `id` sort behind a
 * `created_at` cursor does not merely misorder, it permanently SKIPS rows at
 * every page boundary. This feed is mostly federated posts, so it is the worst
 * possible place for that. (Same rule as the `authored` source; see AGENTS.md
 * § Profile feed.)
 */
// `resolveTrendStory` (the `trending` row lookup, 30s-cached) now lives in
// `services/trending/trendStoryCache.ts` — its own file, matching `userSummaryCache.ts`/
// `postDetailCache.ts`, and independently mockable in a test the way this
// large multi-source file itself is not.

export const trendTermsSource: SourceModule = {
  id: 'trendTerms',
  kind: 'source',
  userComposable: true,
  gather: async (ctx, params, cap) => {
    const term = typeof params.term === 'string' ? params.term.trim().toLowerCase() : '';
    if (!term) return [];

    // A story with curated members shows exactly those; one without falls
    // back to the term match. The branch is decided HERE, not in SQL: as
    // `exists(member) OR (not exists(any member) AND term match)` the planner
    // could use neither the membership index nor the term GINs, and walked
    // `posts` newest-first probing every row — 60–95s per page in production,
    // past the client's 15s timeout, for every signed-in reader (anonymous
    // pages come from `anonFeedCache`, which hid it).
    //
    // The member ids are read FIRST (an index-only scan of
    // `trend_story_posts_trend_id_post_id_key`) and handed to the page query as
    // one array parameter, so the page is primary-key lookups over a known,
    // window-bounded set. A subquery in their place would leave the planner
    // free to pick the newest-first walk again.
    const story = await resolveTrendStory(term);
    const members =
      story.trendId && story.hasMembers
        ? await getDb()
            .select({ postId: trendStoryPosts.postId })
            .from(trendStoryPosts)
            .where(eq(trendStoryPosts.trendId, story.trendId))
        : [];
    // Empty also covers members pruned since `hasMembers` was cached: the
    // story then has none, which is the term-match case.
    const membership =
      members.length > 0
        ? sql`${posts.id} = any(${sql.param(members.map((m) => m.postId))}::text[])`
        : trendTermMatchSql(story.terms);

    return fetchChrono(
      [
        membership,
        eq(posts.visibility, 'public'),
        eq(posts.status, 'published'),
        notCollapsedCrosspostSql(),
      ],
      ctx.cursor,
      cap,
      audienceSql(ctx),
    );
  },
};

/** `accounts`: posts from an explicit author-id list (custom feeds). */
export const accountsSource: SourceModule = {
  id: 'accounts',
  kind: 'source',
  userComposable: true,
  gather: async (ctx, params, cap) => {
    const authorIds = Array.isArray(params.authorIds) ? (params.authorIds as string[]) : [];
    if (authorIds.length === 0) return [];

    return fetchChrono(
      [
        inArray(posts.oxyUserId, authorIds),
        eq(posts.visibility, 'public'),
        eq(posts.status, 'published'),
        notCollapsedCrosspostSql(),
      ],
      ctx.cursor,
      cap,
      audienceSql(ctx),
    );
  },
};

/** "This post carries media", in the three shapes `mediaOnlyFilter.keep` recognizes. */
function hasMediaSql(): SQL {
  const db = getDb();
  return or(
    inArray(posts.type, [PostType.IMAGE, PostType.VIDEO]),
    sql`exists ${db.select({ one: sql`1` }).from(postMedia).where(eq(postMedia.postId, posts.id))}`,
    sql`exists ${db
      .select({ one: sql`1` })
      .from(postAttachments)
      .where(and(eq(postAttachments.postId, posts.id), eq(postAttachments.type, 'media')))}`,
  ) as SQL;
}

/**
 * The profile feed's conditions APART from who wrote the post — visibility, the
 * author's own lane curation, and the tab's content filter.
 *
 * The author term used to lead this list and now does not, because it stopped
 * being a predicate: {@link fetchAuthored} reaches the author's posts down two
 * separately-indexed routes and needs to attach this scope to each of them
 * independently. Keeping it here would apply it twice and, worse, would tie the
 * shared scope to one of the two routes.
 */
function buildAuthoredConditions(
  filter: AuthorFeedFilter,
  excludedLaneIds: readonly string[],
): SQL[] {
  const conditions: SQL[] = [
    eq(posts.visibility, PostVisibility.PUBLIC),
    eq(posts.status, 'published'),
    notCollapsedCrosspostSql(),
  ];

  // The author's own curation (see `services/feed/laneVisibility` for which modes are
  // excluded from which tab).
  //
  // The `is null` branch is REQUIRED: SQL's `lane_id not in (…)`
  // evaluates to NULL — not true — for a NULL column, so it would drop every
  // post outside every lane. That is nearly the whole profile, and it would fail
  // as an empty feed rather than as an error.
  //
  // A disjunction is safe here: drizzle's `and()` composes, so no cursor keyset
  // can clobber it.
  if (excludedLaneIds.length > 0) {
    conditions.push(
      or(isNull(posts.laneId), notInArray(posts.laneId, [...excludedLaneIds])) as SQL,
    );
  }

  switch (filter) {
    case 'posts':
      // Boosts are top-level posts, so they surface on the main tab too — the
      // definition hydrates at depth 1 so the boosted original renders.
      conditions.push(eq(posts.isReply, false));
      break;
    case 'replies':
      conditions.push(eq(posts.isReply, true));
      break;
    case 'reposts':
    case 'boosts':
      conditions.push(sql`${posts.repostOf} is not null`);
      break;
    case 'media':
      conditions.push(hasMediaSql(), eq(posts.isReply, false), notARepostSql());
      break;
    case 'videos':
      // Deliberately NARROWER than `media`: the two video shapes
      // `videoOnlyFilter.keep` recognizes, and no attachment branch, because
      // that predicate has none — including it would fetch posts the filter then
      // drops, paying for a page that arrives short. It is also narrower than
      // the GLOBAL videos feed (`FeedQueryBuilder.buildVideosQuery`), which
      // additionally gates on duration and orientation: a profile grid shows the
      // author's videos, not a reel lane's selection of them.
      //
      // AND IT STAYS AN `EXISTS`, which is worth saying because the global lane
      // no longer is. That one now drives from `post_media` so it can walk
      // `post_media_video_chrono_idx`, and the obvious next step is to "unify"
      // this branch with it. Do not: this predicate is a term inside the PROFILE
      // feed, whose scan already drives from `post_authorships_author_chrono_idx`
      // — one author, accepted, newest first. Driving from `post_media` instead
      // would give up that index for one keyed on `(type, orientation, …)`, which
      // knows nothing about the author, and turn a scan bounded by one person's
      // posts into a scan of every video on the instance filtered down to them.
      // The global lane had no such index to lose; this one does.
      conditions.push(videoPostSql());
      break;
    case 'likes':
    case 'mentions':
      break;
  }

  return conditions;
}

/**
 * Whether the viewer may see the profile's feed at all.
 *
 * A private / followers-only profile is gated on the viewer following it — the
 * same check the profile screen enforces, applied here so it holds for EVERY tab
 * (posts, replies, media, boosts, likes) rather than the posts themselves
 * leaking through their own `visibility: public` flag. Returning `false` yields
 * an empty feed, which is exactly what a viewer without access must see.
 *
 * The likes tab is stricter still: what an account has liked is private to it
 * unless it opted in (`privacy.showLikes`), whatever its profile visibility.
 */
async function canViewAuthorFeed(
  ctx: FeedEngineContext,
  authorId: string,
  filter?: AuthorFeedFilter,
): Promise<boolean> {
  if (ctx.currentUserId === authorId) return true;
  const [settings] = await getDb()
    .select({
      profileVisibility: userSettings.privacyProfileVisibility,
      showLikes: userSettings.privacyShowLikes,
    })
    .from(userSettings)
    .where(eq(userSettings.oxyUserId, authorId))
    .limit(1);
  if (filter === 'likes' && !settings?.showLikes) return false;
  const profileVisibility = settings?.profileVisibility ?? ProfileVisibility.PUBLIC;
  if (!requiresAccessCheck(profileVisibility)) return true;
  if (!ctx.currentUserId) return false;
  return ctx.followingIdSet
    ? ctx.followingIdSet.has(authorId)
    : (ctx.followingIds ?? []).includes(authorId);
}

/**
 * Which of OTHER people's posts the viewer is allowed to see, by post
 * visibility — the likes and mentions tabs, whose posts are not the profile's.
 */
function buildViewerVisiblePostSql(ctx: FeedEngineContext): SQL {
  const viewerId = ctx.currentUserId;
  if (!viewerId) return eq(posts.visibility, PostVisibility.PUBLIC);

  const followAuthorizedIds = Array.from(
    new Set([viewerId, ...(ctx.followingIds ?? [])].filter(Boolean)),
  );

  return or(
    eq(posts.visibility, PostVisibility.PUBLIC),
    and(
      inArray(posts.oxyUserId, followAuthorizedIds),
      eq(posts.visibility, PostVisibility.FOLLOWERS_ONLY),
    ),
    and(eq(posts.oxyUserId, viewerId), eq(posts.visibility, PostVisibility.PRIVATE)),
  ) as SQL;
}

/**
 * The keyset and order a RELATIONSHIP page (likes, bookmarks) runs on:
 * `(created_at, post_id)`, newest first. The row's own `id` is deliberately NOT
 * the tiebreak — it is an opaque relationship key (a bridged Bluesky like keeps
 * its AT-URI) no cursor can carry — whereas `(user_id, post_id)` is unique, so
 * within one viewer `post_id` is a total, stable, always-live tiebreak.
 *
 * `nulls last` for the same reason `chronoOrderBy` spells it out: both columns
 * are NOT NULL so it changes no row, but drizzle emits `.desc()` in index DDL as
 * `DESC NULLS LAST` while a query's `desc()` means `DESC NULLS FIRST`, and
 * Postgres compares the NULLS placement when deciding whether an index can
 * satisfy an ORDER BY. `likes_user_id_created_at_idx` and
 * `bookmarks_user_id_created_at_idx` are both `(user_id, created_at DESC NULLS
 * LAST)`, and both queries are a per-viewer keyset over them.
 *
 * Measured, 20,000 rows for one viewer, page of 31:
 *
 *   likes      Seq Scan + Sort, cost 1092.42  →  Index Scan, cost 4.31
 *   bookmarks  Seq Scan + Sort, cost 1073.42  →  Index Scan, cost 4.24
 *
 * Neither index carries `post_id`, so the good plan is an Incremental Sort with
 * `created_at` presorted — it streams and only ever sorts one tie group, and the
 * LIMIT stops it after 32 rows instead of reading the viewer's whole history.
 */
function relationshipOrderBy({
  createdAt,
  postId,
}: {
  createdAt: PgColumn;
  postId: PgColumn;
}): SQL[] {
  return [sql`${createdAt} desc nulls last`, sql`${postId} desc nulls last`];
}

async function gatherRelationshipPosts(
  table: typeof likes | typeof bookmarks,
  ownerId: string,
  ctx: FeedEngineContext,
  { relationshipFilter, postVisibility }: { relationshipFilter?: SQL; postVisibility?: SQL } = {},
): Promise<CandidatePost[]> {
  const pageLimit = ctx.pageLimit ?? 30;
  const db = getDb();
  const anchor = decodeChronoCursor(ctx.cursor);
  const keyset = anchor
    ? chronoKeyset({ createdAt: table.createdAt, id: table.postId }, anchor)
    : undefined;
  const relationshipPage = db
    .select({ postId: table.postId, createdAt: table.createdAt })
    .from(table)
    .where(and(eq(table.userId, ownerId), relationshipFilter, keyset))
    .orderBy(...relationshipOrderBy(table))
    .limit(pageLimit + 1)
    .as('relationship_page');

  // Take the relationship window first and retain its filtered slots for the cursor.
  const rows = await db
    .select({ postId: relationshipPage.postId, createdAt: relationshipPage.createdAt, post: posts })
    .from(relationshipPage)
    .leftJoin(
      posts,
      and(eq(posts.id, relationshipPage.postId), eq(posts.status, 'published'), postVisibility),
    )
    .orderBy(...relationshipOrderBy(relationshipPage));

  const page = rows.slice(0, pageLimit);
  const ordered: CandidatePost[] = await assemblePostRecords(
    page.flatMap(({ post }) => (post ? [post] : [])),
    db,
  );

  const lastSlot = page.at(-1);
  const lastPost = ordered.at(-1);
  if (rows.length > pageLimit && lastSlot && lastPost) {
    lastPost._feedCursor = encodeChronoCursor(lastSlot.createdAt, lastSlot.postId);
  }
  return ordered;
}

/** Where a page of a channel's videos sorted by `popular` ended: views, then time, then id. */
interface PopularVideoAnchor {
  views: number;
  createdAt: Date;
  id: string;
}

function encodePopularVideoCursor(anchor: PopularVideoAnchor): string {
  return `pv1.${Buffer.from(
    JSON.stringify({ v: anchor.views, t: anchor.createdAt.getTime(), i: anchor.id }),
    'utf8',
  ).toString('base64url')}`;
}

function decodePopularVideoCursor(cursor: string | undefined): PopularVideoAnchor | undefined {
  if (!cursor?.startsWith('pv1.') || cursor.length > 512) return undefined;
  try {
    const parsed = JSON.parse(Buffer.from(cursor.slice(4), 'base64url').toString('utf8')) as {
      v?: unknown;
      t?: unknown;
      i?: unknown;
    };
    if (
      typeof parsed.v !== 'number' ||
      !Number.isInteger(parsed.v) ||
      typeof parsed.t !== 'number' ||
      !Number.isFinite(parsed.t) ||
      typeof parsed.i !== 'string' ||
      parsed.i.length === 0
    ) {
      return undefined;
    }
    return { views: parsed.v, createdAt: new Date(parsed.t), id: parsed.i };
  } catch {
    return undefined;
  }
}

/**
 * A channel's videos most viewed first (`popular`) or oldest first (`oldest`), one page in order
 * with the next page's cursor on its last post (the ORDERED regime, like likes). Neither order is
 * the chronological keyset the profile scan pages on, hence its own query and cursor.
 *
 * The author is reached down {@link fetchAuthored}'s three indexed routes (the owner column, an
 * accepted authorship, a community), each a branch bounded by that one author, merged with
 * `union` and cut to the page. NEVER one scan with the three routes as an `or(...)`: the
 * authorship route is an `EXISTS`, so no index can serve the disjunction, and with an ORDER BY
 * and a LIMIT the planner walks every post on the instance in that order (or scans the table)
 * filtering for this author. That was this feed's first shape, and it ran into the statement
 * timeout in production (`FEED_SOURCE_UNAVAILABLE` after 15 s) for popular and oldest alike.
 *
 * Every branch takes the same `limit` and order, so the page overall is among each branch's
 * first rows. Oldest first walks each route's chronological index backwards; most viewed has no
 * index on one author's views, so each branch reads that author's videos and keeps the top of
 * them: a set bounded by one account, never by the instance.
 */
async function gatherAuthorVideosSorted(
  authorId: string,
  scope: SQL[],
  sort: 'popular' | 'oldest',
  ctx: FeedEngineContext,
): Promise<CandidatePost[]> {
  const pageLimit = ctx.pageLimit ?? 30;
  const limit = pageLimit + 1;
  const db = getDb();
  let keyset: SQL | undefined;
  let orderBy: SQL[];
  let authorshipOrderBy: SQL[];
  let pageOrderBy: SQL[];
  if (sort === 'popular') {
    const anchor = decodePopularVideoCursor(ctx.cursor);
    keyset = anchor
      ? sql`(${posts.statsViewsCount}, ${posts.createdAt}, ${posts.id}) < (${anchor.views}::integer, ${anchor.createdAt.toISOString()}::timestamptz, ${anchor.id}::text)`
      : undefined;
    orderBy = [
      sql`${posts.statsViewsCount} desc`,
      sql`${posts.createdAt} desc`,
      sql`${posts.id} desc`,
    ];
    authorshipOrderBy = orderBy;
    pageOrderBy = [sql`stats_views_count desc`, sql`created_at desc`, sql`id desc`];
  } else {
    keyset = (await chronoCursorSql(ctx.cursor, 'asc')) ?? undefined;
    orderBy = chronoOrderBy('asc');
    // The authorship row's copy of the timestamp, so the branch walks
    // `post_authorships_author_chrono_idx` (backwards), as fetchAuthored's does forwards.
    authorshipOrderBy = [
      sql`${postAuthorships.postCreatedAt} asc nulls first`,
      sql`${postAuthorships.postId} asc nulls first`,
    ];
    pageOrderBy = [sql`created_at asc nulls first`, sql`id asc nulls first`];
  }
  const where = keyset ? [...scope, keyset] : scope;
  const key = { id: posts.id, createdAt: posts.createdAt, views: posts.statsViewsCount };

  const ownerBranch = db
    .select(key)
    .from(posts)
    .where(and(eq(posts.oxyUserId, authorId), ...where))
    .orderBy(...orderBy)
    .limit(limit);
  const authorshipBranch = db
    .select(key)
    .from(postAuthorships)
    .innerJoin(posts, eq(posts.id, postAuthorships.postId))
    .where(
      and(
        eq(postAuthorships.oxyUserId, authorId),
        eq(postAuthorships.status, 'accepted'),
        ...where,
      ),
    )
    .orderBy(...authorshipOrderBy)
    .limit(limit);
  const communityBranch = db
    .select(key)
    .from(posts)
    .where(and(eq(posts.communityOxyUserId, authorId), ...where))
    .orderBy(...orderBy)
    .limit(limit);
  const merged = union(ownerBranch, authorshipBranch, communityBranch)
    .orderBy(...pageOrderBy)
    .limit(limit)
    .as('sorted_videos_page');
  const pageIds = db.select({ id: merged.id }).from(merged);
  const rows = await db
    .select()
    .from(posts)
    .where(sql`${posts.id} = any(array(${pageIds}))`)
    .orderBy(...orderBy);
  const page = rows.slice(0, pageLimit);
  const ordered: CandidatePost[] = await assemblePostRecords(page, db);
  const last = page.at(-1);
  const lastPost = ordered.at(-1);
  if (rows.length > pageLimit && last && lastPost) {
    lastPost._feedCursor =
      sort === 'popular'
        ? encodePopularVideoCursor({
            views: last.statsViewsCount,
            createdAt: last.createdAt,
            id: last.id,
          })
        : encodeChronoCursor(last.createdAt, last.id);
  }
  return ordered;
}

/**
 * Other people's posts that mention the profile, newest first.
 *
 * Driven by `post_mentions` rather than the author's own posts, so none of the
 * author-scan conditions apply: visibility is the VIEWER's (a followers-only
 * mention shows only to someone following whoever wrote it), and a
 * self-mention is left out because it is already on the author's own tabs.
 */
async function gatherAuthorMentions(
  authorId: string,
  ctx: FeedEngineContext,
  cap: number,
): Promise<CandidatePost[]> {
  const mentioned = sql`exists ${getDb()
    .select({ one: sql`1` })
    .from(postMentions)
    .where(and(eq(postMentions.postId, posts.id), eq(postMentions.oxyUserId, authorId)))}`;

  return fetchChrono(
    [
      mentioned,
      sql`${posts.oxyUserId} is distinct from ${authorId}`,
      buildViewerVisiblePostSql(ctx),
      eq(posts.status, 'published'),
      notCollapsedCrosspostSql(),
    ],
    ctx.cursor,
    cap,
  );
}

/**
 * `authored`: a single author's posts/replies/media/boosts/mentions
 * (chronological) or likes (ordered) — the profile feed. Params `{ authorId, filter }`.
 */
export const authoredSource: SourceModule = {
  id: 'authored',
  kind: 'source',
  userComposable: false,
  // A profile is opened on purpose: a targeted post stays on it, as on a direct link.
  audienceExempt: true,
  gather: async (ctx, params, cap) => {
    const authorId = typeof params.authorId === 'string' ? params.authorId : '';
    if (!authorId) return [];
    const filterParam = typeof params.filter === 'string' ? params.filter : undefined;
    const filter: AuthorFeedFilter = isAuthorFeedFilter(filterParam) ? filterParam : 'posts';

    // The likes tab lists OTHER people's posts, so the profile owner's own lane
    // curation has no bearing on it, and neither does it on mentions. For every
    // other tab the lane read runs BESIDE the access check — it only reads which
    // of the author's lanes are curated off, and nothing is served before the
    // check passes.
    const needsLaneCuration = filter !== 'likes' && filter !== 'mentions';
    const [canView, excludedLaneIds] = await Promise.all([
      canViewAuthorFeed(ctx, authorId, filter),
      needsLaneCuration
        ? loadExcludedLaneIds(authorId, excludedDisplayModesForTab(filter))
        : Promise.resolve<string[]>([]),
    ]);
    if (!canView) return [];

    if (filter === 'likes') {
      return gatherRelationshipPosts(likes, authorId, ctx, {
        postVisibility: buildViewerVisiblePostSql(ctx),
      });
    }
    if (filter === 'mentions') return gatherAuthorMentions(authorId, ctx, cap);
    if (filter === 'videos' && (params.videoSort === 'popular' || params.videoSort === 'oldest')) {
      return gatherAuthorVideosSorted(
        authorId,
        buildAuthoredConditions(filter, excludedLaneIds),
        params.videoSort,
        ctx,
      );
    }
    // Sorted by `created_at` — never by id — to match the chronological keyset.
    // A federated post's import-time id bears no relation to its remote
    // `createdAt`, so an id sort behind a `createdAt` cursor permanently skips
    // backfilled posts at the page boundary (the "boost disappears from the
    // profile feed" bug).
    return fetchAuthored(
      authorId,
      buildAuthoredConditions(filter, excludedLaneIds),
      ctx.cursor,
      cap,
    );
  },
};

/**
 * `lane`: ONE lane's own tab. Param `{ laneId }` — one parameter, because a lane
 * already knows its publisher.
 *
 * TWO GATES, and the feed is a back door without either of them:
 *
 *  1. **The publisher's own visibility.** A private / followers-only profile
 *     answers an empty feed to a non-follower here exactly as it does on every
 *     other profile tab (`canViewAuthorFeed`). A lane must never become a side
 *     entrance to a publisher the reader cannot see.
 *  2. **`displayMode === 'tab'` and nothing else.** `mixed` has no tab of its own
 *     (its posts are on the main one) and `hidden` is off the showcase
 *     altogether — serving either would make this descriptor the way to read a
 *     lane its owner took down.
 *
 * The query is `lane_id = …` plus the publisher's scope, deliberately NOT
 * `authorFeedSql`: that correlated `EXISTS` over `post_authorships` leaves the
 * statement with no literal `lane_id` term, and `post_lane_chrono_v1` is a
 * PARTIAL index (`where lane_id is not null`) — so without that term it cannot
 * be used at all, whatever the planner reaches for instead.
 * The scope is `oxy_user_id` — ONE term, because a publisher is always an Oxy
 * account now — and a lane's posts and its publisher's posts are the same set by
 * construction (`assertLaneAssignable` refuses any other pairing), so the scope
 * term is a narrowing, not a second source of truth.
 *
 * No root filter: replies and boosts are refused a lane at the write boundary,
 * so filtering them here would be code that can never match.
 */
export const laneSource: SourceModule = {
  id: 'lane',
  kind: 'source',
  userComposable: false,
  gather: async (ctx, params, cap) => {
    const laneId = typeof params.laneId === 'string' ? params.laneId : '';
    // No id-SHAPE guard. Ids here are pre-cutover ObjectId hex AND post-cutover
    // uuid v7, so an `ObjectId.isValid` gate would answer `false` for every lane
    // created since — and `false` here means an empty tab, which fails toward
    // silence and is invisible until somebody reports a lane that shows nothing.
    // A `text` id that matches no row already returns no rows.
    if (!laneId) return [];

    const [lane] = await getDb()
      .select({ ownerId: lanes.ownerId, displayMode: lanes.displayMode })
      .from(lanes)
      .where(eq(lanes.id, laneId))
      .limit(1);
    if (!lane) return [];

    // Gate 2 first: it is free, and it is the one that makes an unlisted lane
    // unreadable through this descriptor.
    if (lane.displayMode !== 'tab') return [];

    // Gate 1. One publisher, one check: a channel is an Oxy account, so a
    // channel's lane tab answers to `canViewAuthorFeed` exactly as a person's
    // does.
    if (!(await canViewAuthorFeed(ctx, lane.ownerId))) return [];

    // Ordered on the CURSOR's axis — `(created_at, id)`, never `id` alone — the
    // same rule every source here follows and the same order
    // `post_lane_chrono_v1` stores.
    return fetchChrono(
      [
        eq(posts.laneId, laneId),
        eq(posts.oxyUserId, lane.ownerId),
        eq(posts.visibility, PostVisibility.PUBLIC),
        eq(posts.status, 'published'),
        notCollapsedCrosspostSql(),
      ],
      ctx.cursor,
      cap,
      audienceSql(ctx),
    );
  },
};

/**
 * `saved`: the viewer's bookmarks in bookmark order (ORDERED). Wraps `SavedFeed`.
 * `videoOnly` (Saved videos, a TV's Saved) narrows the bookmark window in SQL to
 * top-level posts carrying a video, so a page is never spent on posts the
 * `videoOnly` filter would drop.
 */
export const savedSource: SourceModule = {
  id: 'saved',
  kind: 'source',
  userComposable: false,
  // The reader saved these themselves; an audience never takes one away.
  audienceExempt: true,
  gather: async (ctx, params) => {
    if (!ctx.currentUserId) return [];
    return gatherRelationshipPosts(
      bookmarks,
      ctx.currentUserId,
      ctx,
      params.videoOnly === true ? { relationshipFilter: bookmarkedVideoSql() } : {},
    );
  },
};

/** A bookmark whose post is a top-level, non-repost post carrying a video. */
function bookmarkedVideoSql(): SQL {
  return sql`exists (select 1 from ${posts} where ${posts.id} = ${bookmarks.postId} and ${videoPostSql()})`;
}

/**
 * `mutuals`: the viewer's mutual-follow authors, chronological. `ctx.mutualIds`
 * is populated by the controller only for the Mutuals feed; returns `[]` when it
 * is empty. Mutuals may show PUBLIC + FOLLOWERS_ONLY posts (a mutual is, by
 * definition, a follower).
 */
export const mutualsSource: SourceModule = {
  id: 'mutuals',
  kind: 'source',
  userComposable: false,
  gather: async (ctx, _params, cap) => {
    const mutualIds = ctx.mutualIds ?? [];
    if (mutualIds.length === 0) return [];

    return fetchChrono(
      [
        inArray(posts.oxyUserId, mutualIds),
        inArray(posts.visibility, [PostVisibility.PUBLIC, PostVisibility.FOLLOWERS_ONLY]),
        eq(posts.status, 'published'),
        notCollapsedCrosspostSql(),
      ],
      ctx.cursor,
      cap,
      audienceSql(ctx),
    );
  },
};

export const userSourceModules: SourceModule[] = [
  keywordsSource,
  trendTermsSource,
  accountsSource,
  authoredSource,
  laneSource,
  savedSource,
  mutualsSource,
];
