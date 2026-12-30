import {
  eligibleSocialActors,
  networkEngagementExistsSql,
} from '../../../../services/feed/socialFeedEvidence';
import { getNetworkEngagerCounts } from '../../../../services/engagement/networkEngagement';
import { audienceSql, discoveryLanguageSql } from '../../feedLanguage';
/**
 * Social-graph + content source modules.
 *
 * Each is a {@link SourceModule} producing a bounded candidate set derived from
 * the viewer's follow / engagement graph or from content classification. They
 * follow one authoring pattern: a single query selecting the candidate column
 * set, `(created_at DESC, id DESC)` + `chronoCursorSql` for timeline sources,
 * capped to `cap`. The canonical social source propagates read failures so the
 * engine can refuse to advance its cursor; older sources retain their fallbacks.
 */

import { PostVisibility, MtnConfig } from '@mention/shared-types';
import {
  and,
  arrayOverlaps,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { getDb } from '../../../../db/postgres';
import {
  entityFollows,
  postContentVariants,
  postMentions,
  postSources,
  posts,
  starterPackMembers,
} from '../../../../db/schema';
import { assemblePostRecords, assembleShellRecords } from '../../../../db/posts/postRepository';
import { chronoCursorSql, chronoOrderBy } from '../../CursorBuilder';
import { discoverySafeSql } from '../../feedSafety';
import { selectPostIdsByEngagementRank } from '../../../../db/posts/engagementRankScan';
import { logger } from '../../../../utils/logger';
import { withoutExcludedUserTopics } from '../../../../services/topics/excludedUserTopics';
import {
  excludeSeenSql,
  notARepostSql,
  notCollapsedCrosspostSql,
} from '../../../../utils/feedQueryBuilder';
import type { CandidatePost, FeedEngineContext, SourceModule } from '../types';
import { escapeRegExp } from '@oxy.so/utils/text';
import { typeIsRepost } from '../../../../utils/repostType';

/**
 * A "new voice" author must have at most this many recent posts to qualify as
 * low-volume in the local approximation. True account-age / follower-count
 * gating requires Oxy user data and is out of scope here.
 */
const NEW_VOICE_MAX_RECENT_POSTS = 20;

/**
 * Chronological fetch shared by the timeline-style social sources. Every one of
 * them takes the reader's audience gate (`audienceSql`) inside its LIMIT: a post
 * targeted at languages the reader does not read, or a repost/quote of one,
 * never spends a slot.
 */
async function fetchChrono(
  conditions: SQL[],
  ctx: FeedEngineContext,
  cap: number,
): Promise<CandidatePost[]> {
  const keyset = await chronoCursorSql(ctx.cursor);
  const audience = audienceSql(ctx);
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

/**
 * Fetch posts by id, preserving the given id order (used by the pre-ranked
 * sources), without the ones the reader's audience gate drops.
 */
async function fetchPostsByIds(ids: string[], ctx: FeedEngineContext): Promise<CandidatePost[]> {
  if (ids.length === 0) return [];
  const db = getDb();
  const rows = await db
    .select()
    .from(posts)
    .where(and(inArray(posts.id, ids), audienceSql(ctx)));
  const loaded: CandidatePost[] = await assemblePostRecords(rows, db);
  const order = new Map(ids.map((id, i) => [id, i]));
  return loaded.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
}

/**
 * `friendsEngaged`: posts the viewer's follows liked or boosted in the recent
 * window, ranked by how many follows engaged with each ("Popular with Friends").
 * Session reads retain chronological keyset order; the standalone preset also
 * receives distinct-actor counts. For You uses its existing socialProof signal.
 * Excludes the viewer's own posts and boosts; discovery also excludes replies.
 */
export const friendsEngagedSource: SourceModule = {
  id: 'friendsEngaged',
  kind: 'source',
  userComposable: false,
  gather: async (ctx, params, cap) => {
    const followingIds = eligibleSocialActors(ctx);
    if (!followingIds.length) return [];
    const asOf = new Date(ctx.rankingAsOf ?? Date.now());
    const since = new Date(asOf.getTime() - MtnConfig.feed.candidateSources.recencyWindowMs);
    const conditions: SQL[] = [
      eq(posts.visibility, PostVisibility.PUBLIC),
      eq(posts.status, 'published'),
      notCollapsedCrosspostSql(),
      notARepostSql(),
      sql`${posts.createdAt} <= ${asOf.toISOString()}`,
      gte(posts.createdAt, since),
      networkEngagementExistsSql(followingIds, since, asOf),
    ];
    if (ctx.currentUserId)
      conditions.push(
        or(isNull(posts.oxyUserId), sql`${posts.oxyUserId} <> ${ctx.currentUserId}`) as SQL,
      );
    if (params.discovery === true) {
      conditions.push(eq(posts.isReply, false), discoverySafeSql());
      const language = discoveryLanguageSql(ctx);
      if (language) conditions.push(language);
    } else {
      const audience = audienceSql(ctx);
      if (audience) conditions.push(audience);
    }
    const unseen = excludeSeenSql(ctx.seenPostIds ?? []);
    if (unseen) conditions.push(unseen);
    const keyset = await chronoCursorSql(ctx.cursor);
    if (keyset) conditions.push(keyset);
    const rows = await getDb()
      .select()
      .from(posts)
      .where(and(...conditions))
      .orderBy(...chronoOrderBy())
      .limit(cap);
    const candidates: CandidatePost[] = assembleShellRecords(rows).map((post) => ({
      ...post,
      _unassembled: true,
    }));
    // ForYou already loads canonical socialProof in its ranking pass.
    if (params.discovery === true) return candidates;
    const counts = await getNetworkEngagerCounts(
      candidates.map((post) => post.id),
      followingIds,
      { since, asOf },
    );
    for (const post of candidates) {
      post.friendEngagementCount = counts.get(post.id) ?? 0;
      post.finalScore = post.friendEngagementCount;
    }
    // Session source watermarks must follow the same chronological SQL order.
    return ctx.paginationSession
      ? candidates
      : candidates.sort(
          (a, b) =>
            (b.finalScore ?? 0) - (a.finalScore ?? 0) ||
            b.createdAt.getTime() - a.createdAt.getTime() ||
            b.id.localeCompare(a.id),
        );
  },
};

/**
 * `quotes`: quote posts referencing a specific post (`params.postId`) and/or
 * authored by a set of authors (`params.authorIds`). Chronological.
 */
export const quotesSource: SourceModule = {
  id: 'quotes',
  kind: 'source',
  userComposable: true,
  gather: async (ctx, params, cap) => {
    const postId = typeof params.postId === 'string' ? params.postId : '';
    const authorIds = Array.isArray(params.authorIds) ? (params.authorIds as string[]) : [];
    if (!postId && authorIds.length === 0) return [];

    const alternatives: SQL[] = [];
    if (postId) alternatives.push(eq(posts.quoteOf, postId));
    if (authorIds.length > 0) {
      alternatives.push(and(isNotNull(posts.quoteOf), inArray(posts.oxyUserId, authorIds)) as SQL);
    }

    return fetchChrono(
      [
        eq(posts.visibility, PostVisibility.PUBLIC),
        eq(posts.status, 'published'),
        notCollapsedCrosspostSql(),
        or(...alternatives) as SQL,
      ],
      ctx,
      cap,
    );
  },
};

/** `repliesFromFollows`: replies authored by the viewer's follows (conversation). */
export const repliesFromFollowsSource: SourceModule = {
  id: 'repliesFromFollows',
  kind: 'source',
  userComposable: false,
  gather: async (ctx, _params, cap) => {
    const followingIds = ctx.followingIds ?? [];
    if (followingIds.length === 0) return [];

    return fetchChrono(
      [
        inArray(posts.oxyUserId, followingIds),
        eq(posts.visibility, PostVisibility.PUBLIC),
        eq(posts.status, 'published'),
        notCollapsedCrosspostSql(),
        eq(posts.isReply, true),
      ],
      ctx,
      cap,
    );
  },
};

/**
 * `boostsFromFollows`: boost (repost) posts authored by the viewer's follows.
 * Boosts carry an intentionally empty body — any definition using this source
 * MUST hydrate at `maxDepth:1` (see the boost-hydration gotcha) or they render
 * blank.
 */
export const repostsFromFollowsSource: SourceModule = {
  id: 'boostsFromFollows',
  kind: 'source',
  userComposable: false,
  gather: async (ctx, _params, cap) => {
    const followingIds = ctx.followingIds ?? [];
    if (followingIds.length === 0) return [];

    return fetchChrono(
      [
        typeIsRepost(posts.type),
        inArray(posts.oxyUserId, followingIds),
        eq(posts.status, 'published'),
        notCollapsedCrosspostSql(),
      ],
      ctx,
      cap,
    );
  },
};

/** `mentionsOfMe`: posts whose mention set contains the viewer. */
export const mentionsOfMeSource: SourceModule = {
  id: 'mentionsOfMe',
  kind: 'source',
  userComposable: false,
  gather: async (ctx, _params, cap) => {
    const viewerId = ctx.currentUserId;
    if (!viewerId) return [];

    // `mentions` is a junction table, so "the viewer is mentioned" is a
    // correlated EXISTS. Built through the query
    // builder so `post_mentions.post_id = posts.id` renders qualified.
    const mentioned = sql`exists ${getDb()
      .select({ one: sql`1` })
      .from(postMentions)
      .where(and(eq(postMentions.postId, posts.id), eq(postMentions.oxyUserId, viewerId)))}`;

    return fetchChrono(
      [
        mentioned,
        inArray(posts.visibility, [PostVisibility.PUBLIC, PostVisibility.FOLLOWERS_ONLY]),
        eq(posts.status, 'published'),
        notCollapsedCrosspostSql(),
      ],
      ctx,
      cap,
    );
  },
};

/**
 * `hashtagFollows`: posts carrying any hashtag the viewer follows (resolved via
 * `entity_follows` `entityType:'hashtag'`).
 *
 * The stored ids go into the query AS-IS. `POST /entity-follows` canonicalizes a
 * followed tag with `normalizeHashtag` — the same function that derives
 * `posts.hashtags` — so the two are the same string by construction. Normalizing
 * again here would be a second rule free to drift from that one.
 */
export const hashtagFollowsSource: SourceModule = {
  id: 'hashtagFollows',
  kind: 'source',
  userComposable: false,
  gather: async (ctx, _params, cap) => {
    if (!ctx.currentUserId) return [];

    let tags: string[] = [];
    try {
      const rows = await getDb()
        .selectDistinct({ entityId: entityFollows.entityId })
        .from(entityFollows)
        .where(
          and(eq(entityFollows.userId, ctx.currentUserId), eq(entityFollows.entityType, 'hashtag')),
        );
      tags = withoutExcludedUserTopics(rows.map((row) => row.entityId));
    } catch (error) {
      logger.warn('[hashtagFollows source] Failed to load followed hashtags', error);
      return [];
    }

    if (tags.length === 0) return [];

    return fetchChrono(
      [
        // Array OVERLAP — any of the tags appears in the post's array.
        //
        // Through `arrayOverlaps`, never a raw `${tags}::text[]`: a JS array
        // interpolated into a `sql` template binds as a ROW CONSTRUCTOR
        // (`($1, $2)`), which Postgres refuses to cast to `text[]`, so the query
        // THROWS rather than matching nothing. `coalesce(…, false)` stays
        // because `hashtags` is nullable and `NULL && ARRAY[…]` is NULL.
        sql`coalesce(${arrayOverlaps(posts.hashtags, tags)}, false)`,
        eq(posts.visibility, PostVisibility.PUBLIC),
        eq(posts.status, 'published'),
        notCollapsedCrosspostSql(),
      ],
      ctx,
      cap,
    );
  },
};

/** `starterPack`: posts by the members of a StarterPack (`params.packId`). */
export const starterPackSource: SourceModule = {
  id: 'starterPack',
  kind: 'source',
  userComposable: true,
  gather: async (ctx, params, cap) => {
    const packId = typeof params.packId === 'string' ? params.packId : '';
    if (!packId) return [];

    // Members are a junction TABLE here, not an embedded id array —
    // `CONVENTIONS.md` makes an array of ids a real table so it can be joined,
    // constrained and indexed. So this is a member query, not a pack lookup:
    // reading the pack row would return no members at all.
    let memberIds: string[] = [];
    try {
      const rows = await getDb()
        .select({ oxyUserId: starterPackMembers.oxyUserId })
        .from(starterPackMembers)
        .where(eq(starterPackMembers.packId, packId))
        .orderBy(starterPackMembers.position);
      memberIds = rows.map((row) => row.oxyUserId);
    } catch (error) {
      logger.warn('[starterPack source] Failed to load starter pack', { packId, error });
      return [];
    }
    if (memberIds.length === 0) return [];

    return fetchChrono(
      [
        inArray(posts.oxyUserId, memberIds),
        eq(posts.visibility, PostVisibility.PUBLIC),
        eq(posts.status, 'published'),
        notCollapsedCrosspostSql(),
      ],
      ctx,
      cap,
    );
  },
};

/**
 * `onThisDay`: nostalgia — the viewer's own posts (or the viewer + their follows
 * when `params.scope === 'follows'`) from earlier years on today's month/day.
 *
 * `extract(... from created_at)` matches month and day, and it is evaluated per
 * row — so the query is bounded by the author-id filter. The timestamps are
 * `timestamptz`, so the extraction runs in the session time zone;
 * `at time zone 'utc'` pins it to the UTC calendar day, which is also what the JS
 * side computes with `getUTCMonth`/`getUTCDate`.
 */
export const onThisDaySource: SourceModule = {
  id: 'onThisDay',
  kind: 'source',
  userComposable: false,
  gather: async (ctx, params, cap) => {
    if (!ctx.currentUserId) return [];

    const scope = params.scope === 'follows' ? 'follows' : 'self';
    const authorIds =
      scope === 'follows'
        ? Array.from(new Set([ctx.currentUserId, ...(ctx.followingIds ?? [])]))
        : [ctx.currentUserId];

    const now = new Date();
    const utc = sql`(${posts.createdAt} at time zone 'utc')`;

    return fetchChrono(
      [
        inArray(posts.oxyUserId, authorIds),
        eq(posts.status, 'published'),
        // The same allowlist as every listing: never a direct, private or catalog post.
        inArray(posts.visibility, [PostVisibility.PUBLIC, PostVisibility.FOLLOWERS_ONLY]),
        notCollapsedCrosspostSql(),
        sql`extract(month from ${utc}) = ${now.getUTCMonth() + 1}`,
        sql`extract(day from ${utc}) = ${now.getUTCDate()}`,
        sql`extract(year from ${utc}) < ${now.getUTCFullYear()}`,
      ],
      ctx,
      cap,
    );
  },
};

/** `questions`: posts classified with `intent === 'question'` (Q&A discovery). */
export const questionsSource: SourceModule = {
  id: 'questions',
  kind: 'source',
  userComposable: true,
  gather: async (ctx, _params, cap) =>
    fetchChrono(
      [
        eq(posts.classificationIntent, 'question'),
        eq(posts.visibility, PostVisibility.PUBLIC),
        eq(posts.status, 'published'),
        notCollapsedCrosspostSql(),
      ],
      ctx,
      cap,
    ),
};

/** `news`: posts classified with `intent === 'news'` or a `news` topic. */
export const newsSource: SourceModule = {
  id: 'news',
  kind: 'source',
  userComposable: true,
  gather: async (ctx, _params, cap) =>
    fetchChrono(
      [
        eq(posts.visibility, PostVisibility.PUBLIC),
        eq(posts.status, 'published'),
        notCollapsedCrosspostSql(),
        or(
          eq(posts.classificationIntent, 'news'),
          sql`coalesce(${posts.classificationTopics} @> array['news']::text[], false)`,
        ) as SQL,
      ],
      ctx,
      cap,
    ),
};

/**
 * `instance`: posts from a specific fediverse instance (`params.domain`), or
 * local-only posts when `params.domain === 'local'`.
 *
 * DATA-MODEL GAP (carried over): there is no denormalized instance-domain
 * column, only `federation_actor_uri`, so remote matching is an anchored
 * host-prefix match — correct but not index-served. The fix is to persist and
 * index the domain at ingest.
 *
 * `local` keys off `federation_actor_uri IS NULL`. The federation columns are
 * individually null for a local post, and the actor URI is the one every
 * federated ingest path writes.
 */
export const instanceSource: SourceModule = {
  id: 'instance',
  kind: 'source',
  userComposable: true,
  gather: async (ctx, params, cap) => {
    const domain = typeof params.domain === 'string' ? params.domain.trim().toLowerCase() : '';
    if (!domain) return [];

    const conditions: SQL[] = [
      eq(posts.visibility, PostVisibility.PUBLIC),
      eq(posts.status, 'published'),
      notCollapsedCrosspostSql(),
    ];

    if (domain === 'local') {
      conditions.push(isNull(posts.federationActorUri));
    } else {
      // `~*` is a case-insensitive POSIX regex, the direct analogue of the
      // JavaScript `RegExp(..., 'i')` this replaces. The pattern is anchored so
      // `evil-example.com` cannot match a request for `example.com`.
      const pattern = `^https?://${escapeRegExp(domain)}(:[0-9]+)?/`;
      conditions.push(sql`${posts.federationActorUri} ~* ${pattern}`);
    }

    return fetchChrono(conditions, ctx, cap);
  },
};

/**
 * `links`: posts linking to a specific domain (`params.domain`) — "news from
 * domain X".
 *
 * DATA-MODEL GAP (carried over): there is no persisted link-host column, so this
 * scans the cited `post_sources.url` and the inline body of every content
 * variant with a host-boundary regex — correct but not index-served. The fix is
 * to persist and index a normalized link-host set at ingest.
 */
export const linksSource: SourceModule = {
  id: 'links',
  kind: 'source',
  userComposable: true,
  gather: async (ctx, params, cap) => {
    const domain = typeof params.domain === 'string' ? params.domain.trim().toLowerCase() : '';
    if (!domain) return [];

    const pattern = `https?://([a-z0-9-]+\\.)*${escapeRegExp(domain)}([/:?#]|\\s|$)`;
    const db = getDb();

    const inSources = sql`exists ${db
      .select({ one: sql`1` })
      .from(postSources)
      .where(and(eq(postSources.postId, posts.id), sql`${postSources.url} ~* ${pattern}`))}`;

    const inBody = sql`exists ${db
      .select({ one: sql`1` })
      .from(postContentVariants)
      .where(
        and(
          eq(postContentVariants.postId, posts.id),
          sql`${postContentVariants.body} ~* ${pattern}`,
        ),
      )}`;

    return fetchChrono(
      [
        eq(posts.visibility, PostVisibility.PUBLIC),
        eq(posts.status, 'published'),
        notCollapsedCrosspostSql(),
        or(inSources, inBody) as SQL,
      ],
      ctx,
      cap,
    );
  },
};

/**
 * `newVoices`: cold-start discovery of accounts new to the network.
 *
 * DATA-MODEL GAP (carried over): true "new account" detection (creation age +
 * follower count) requires Oxy user data. This local approximation surfaces
 * LOW-VOLUME authors active in the recency window, earliest-arriving first, and
 * fetches each qualifying author's latest post. Always SFW.
 *
 * `max(id)` would not pick the latest post: id order is not time order (see
 * `chronoOrderBy`), so "latest" is resolved with `DISTINCT ON` over the real
 * `(created_at DESC, id DESC)` order — which is also strictly more correct for federated posts, whose import-time id bears no
 * relation to when they were written.
 *
 * "Earliest-arriving first" is the `ORDER BY min(created_at) DESC` below and
 * nothing else. `min(created_at)` was ALSO selected, as a bare `sql<Date>` no
 * caller ever read — a false assertion (the value arrives as the driver's
 * string) sitting on a column with no consumer, so it was deleted rather than
 * mapped. The ordering is a separate expression and is untouched.
 *
 * A `recentCount` (`count(*)::int`) went the same way, for the weaker reason:
 * its annotation was TRUE, so it was dead code rather than a lie. The `HAVING`
 * clause below is what the count is FOR, and that is untouched — the projection
 * was the only part nothing read. `oxy_user_id` is likewise unread by the
 * caller, and stays: it is the `GROUP BY` key, and a select list that names it
 * is what makes the grouping legible at the call site.
 */
export const newVoicesSource: SourceModule = {
  id: 'newVoices',
  kind: 'source',
  userComposable: true,
  gather: async (ctx, _params, cap) => {
    const audience = audienceSql(ctx);
    const windowStart = new Date(Date.now() - MtnConfig.feed.candidateSources.recencyWindowMs);
    const db = getDb();

    const groups = await db
      .select({
        oxyUserId: posts.oxyUserId,
        // The author's newest post THIS reader is shown (their audience gate,
        // before the LIMIT), while `count(*)` still measures how much the author
        // posts at all: an author is not made "new" by posts hidden from one reader.
        latestPostId: sql<string>`(array_agg(${posts.id} order by ${posts.createdAt} desc, ${posts.id} desc) filter (where ${audience ?? sql`true`}))[1]`,
      })
      .from(posts)
      .where(
        and(
          eq(posts.visibility, PostVisibility.PUBLIC),
          eq(posts.status, 'published'),
          notCollapsedCrosspostSql(),
          gte(posts.createdAt, windowStart),
          discoverySafeSql(),
          eq(posts.isReply, false),
          notARepostSql(),
          isNotNull(posts.oxyUserId),
        ),
      )
      .groupBy(posts.oxyUserId)
      .having(
        and(
          sql`count(*) <= ${NEW_VOICE_MAX_RECENT_POSTS}`,
          audience ? sql`bool_or(${audience})` : undefined,
        ) as SQL,
      )
      .orderBy(desc(sql`min(${posts.createdAt})`))
      .limit(cap);

    return fetchPostsByIds(groups.map((group) => group.latestPostId).filter(Boolean), ctx);
  },
};

/**
 * `topReplies`: the highest-engagement replies in the recency window ("best
 * replies"). Ranks with the composite, then fetches the ranked posts preserving
 * that order. Always SFW.
 *
 * Uses the SAME composite as every discovery lane, which it did not until now.
 *
 * There were two, disagreeing on one term: this surface weighted every boost at
 * `boostWeight` (2.5), while `engagementRankSql` splits it — native boosts at
 * 2.5, inbound federated Announces at `federatedBoostWeight` (0.5) — because,
 * per that weight's own comment, "a handful of federated boosts routinely made
 * low-quality off-instance posts look trending". The divergence was carried
 * deliberately through the Postgres port, whose contract was that the wire
 * format must not change, and its doc named the condition for closing it: a
 * one-line change once someone owns the ranking question.
 *
 * The measurement that closes it: of 300 production For You posts sampled
 * 2026-09-05, 294 carried boosts and effectively all of them were federated
 * Announces. So on this instance the unsplit composite was not a mild
 * divergence — it ranked replies by remote Announce count at five times the
 * weight the rest of the system had decided was right. The predicate test spells
 * the same ratio out: ten federated boosts scored 5 under one expression and 25
 * under the other.
 */
export const topRepliesSource: SourceModule = {
  id: 'topReplies',
  kind: 'source',
  userComposable: true,
  gather: async (ctx, _params, cap) => {
    const windowStart = new Date(Date.now() - MtnConfig.feed.candidateSources.recencyWindowMs);

    const ranked = await selectPostIdsByEngagementRank({
      lane: 'topReplies',
      where: and(
        eq(posts.visibility, PostVisibility.PUBLIC),
        eq(posts.status, 'published'),
        notCollapsedCrosspostSql(),
        discoverySafeSql(),
        audienceSql(ctx),
      ) as SQL,
      window: { since: windowStart },
      isReply: true,
      tiebreak: 'id',
      limit: cap,
    });

    return fetchPostsByIds(
      ranked.map((row) => row.id),
      ctx,
    );
  },
};

/**
 * `friendsOfFriends`: posts by accounts the viewer's follows follow (but the
 * viewer does not) — social-graph expansion. `ctx.fofIds` is populated by the
 * controller ONLY for the Friends-of-Friends feed; returns `[]` when it is empty.
 * PUBLIC-only — FoF authors are NOT the viewer's followers, so followers-only
 * posts are excluded.
 */
export const friendsOfFriendsSource: SourceModule = {
  id: 'friendsOfFriends',
  kind: 'source',
  userComposable: false,
  gather: async (ctx, _params, cap) => {
    const fofIds = ctx.fofIds ?? [];
    if (fofIds.length === 0) return [];

    return fetchChrono(
      [
        inArray(posts.oxyUserId, fofIds),
        eq(posts.visibility, PostVisibility.PUBLIC),
        eq(posts.status, 'published'),
        notCollapsedCrosspostSql(),
      ],
      ctx,
      cap,
    );
  },
};

/**
 * `curated`: editorially-promoted posts (`curated = true`). The column is
 * nullable with a partial index (only curated posts carry it), so this is an
 * equality test rather than a truthiness one.
 */
export const curatedSource: SourceModule = {
  id: 'curated',
  kind: 'source',
  userComposable: true,
  gather: async (ctx, _params, cap) =>
    fetchChrono(
      [
        eq(posts.curated, true),
        eq(posts.visibility, PostVisibility.PUBLIC),
        eq(posts.status, 'published'),
        notCollapsedCrosspostSql(),
      ],
      ctx,
      cap,
    ),
};

export const socialSourceModules: SourceModule[] = [
  friendsEngagedSource,
  quotesSource,
  repliesFromFollowsSource,
  repostsFromFollowsSource,
  mentionsOfMeSource,
  hashtagFollowsSource,
  starterPackSource,
  onThisDaySource,
  questionsSource,
  newsSource,
  instanceSource,
  linksSource,
  newVoicesSource,
  topRepliesSource,
  friendsOfFriendsSource,
  curatedSource,
];
