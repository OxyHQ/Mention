/**
 * `posts` — the central table. Ported from `models/Post.ts`.
 *
 * The model is one wide record with five nested groups
 * (`content`, `stats`, `metadata`, `federation`, `postClassification`) and four
 * embedded arrays. Here the SCALAR subdocuments become prefixed columns on this
 * table and every ARRAY becomes a child table in `postContent.ts` — a jsonb blob
 * would be unqueryable by exactly the predicates the feed engine runs against it
 * every request.
 *
 * ## No `users` table exists, by design
 *
 * Oxy owns identity. Every `oxy_user_id` in this schema is a FOREIGN SERVICE's
 * primary key reached over HTTP, so it can carry no foreign key — see
 * `ID_COLUMNS_WITHOUT_FOREIGN_KEY` in `deferredForeignKeys.ts`, where every one
 * of them is enumerated with that reason. This is the single biggest structural
 * difference from the sibling oxy-api port, which does have a `users` table.
 *
 * ## `stats.*` is kept, and that is a decision
 *
 * The migration contract forbids "denormalized counters inherited only because
 * the store could not JOIN". These are not that: `stats_likes_count` and friends are
 * read INSIDE the ranking expression of every feed aggregation
 * (`engagementScoreExpr`), so they are ranking inputs on the hot path, not a
 * cache of a COUNT. `PostEngagementCommandService` already maintains them
 * transactionally with the `likes`/`bookmarks` rows and
 * `EngagementProjectionReconciliationService` re-derives them, so the
 * relationship rows stay the authority and these stay the projection.
 *
 * ## ON DELETE, and the one open question
 *
 * `deletePost` (`controllers/posts.controller.ts:1687`) deletes the post and
 * then, best-effort, its article, poll, likes, bookmarks and notifications. It
 * does NOT touch replies, boosts or quotes, which would otherwise be left pointing
 * at an id that no longer resolves. Postgres has to choose, so each self-
 * reference below states its choice and why. `parent_post_id` is the one that
 * genuinely changes behaviour and is escalated rather than settled here.
 */

import { lanes } from './channels';
import { sql, type SQL } from 'drizzle-orm';
import { MtnConfig } from '@mention/shared-types';
import { rankingWeight } from '../../utils/rankingWeight';
import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { createdAt, generatedId, geography, inList, timestamptz, updatedAt } from '@oxy.so/db';

/**
 * `PostType` (`@mention/shared-types`). Declared as a local tuple so the column
 * type and the CHECK derive from ONE list; the enum in shared-types stays the
 * product-level source and this is asserted equal to it by test.
 */
// 'boost' is the old name of 'repost' and goes when the rename's last release ships
// (docs/repost-rename.md); until then both are valid stored values.
// 'film' is a title of Mention Watch's film catalog, always `visibility: catalog` (`schema/films.ts`).
export const POST_TYPES = [
  'text',
  'image',
  'video',
  'poll',
  'boost',
  'repost',
  'quote',
  'film',
] as const;

/**
 * `PostVisibility` (`@mention/shared-types`).
 *
 * `direct` is a private mention: readable by its author and its
 * `post_recipients` only. Every listing filters visibility with an ALLOWLIST
 * (`public`, or `public` + `followers_only`), which is what keeps a direct post
 * out of every feed, profile, search and collection without a condition of its
 * own; the thread and conversation reads admit it through
 * `directPostParticipantSql`.
 */
export const POST_VISIBILITIES = [
  'public',
  'followers_only',
  'private',
  'direct',
  // A film of Mention Watch's catalog (`schema/films.ts`): shown by the catalog alone, never
  // listed, never federated, read through the post API by its owner alone.
  'catalog',
] as const;

/**
 * `PostPublicationStatus` — and the reason it is FOUR values, not the three the
 * model enum declares.
 *
 * `models/Post.ts` declares `enum: ['draft', 'published', 'scheduled']`, but
 * `ModerationEnforcementService.ts:122` writes `{ $set: { status: 'restricted' } }`
 * through `Post.updateOne`, which does not run validators. So the live
 * data contains a fourth value the model schema forbids, and
 * `@mention/shared-types` `PostPublicationStatus` documents it as real. A CHECK
 * built from the model enum verbatim would start REJECTING rows production has
 * been storing happily — the exact failure the migration contract warns about.
 *
 * A production `db.posts.distinct('status')` is still required before the
 * backfill: this list is derived from the code, and only the data can confirm
 * nothing else is in there.
 *
 * `incomplete` is the FIFTH and is new rather than inherited: a federated post
 * that declares a quote we could not resolve. It is withheld rather than shown
 * with the remote server's `RE: <url>` fallback, and withheld rather than
 * dropped so it can be promoted once the quote resolves. See
 * `PostPublicationStatus` in `@mention/shared-types` for why it lives on this
 * axis. Nothing outside ingest and `backfillQuotedPosts` writes it.
 */
export const POST_STATUSES = [
  'draft',
  'published',
  'scheduled',
  'restricted',
  'incomplete',
] as const;

/** `ReplyPermission` (`models/Post.ts`). Stored as a set, so it is a `text[]`. */
export const REPLY_PERMISSIONS = [
  'anyone',
  'followers',
  'following',
  'mentioned',
  'nobody',
] as const;

/** `PostClassification.status` (Stage A → Stage B lifecycle). */
export const POST_CLASSIFICATION_STATUSES = [
  'pending',
  'baseline',
  'classified',
  'failed',
] as const;

/** `PostClassification.sentiment` (Stage B, AI). */
export const POST_SENTIMENTS = ['positive', 'neutral', 'negative', 'mixed'] as const;

/** `PostClassification.intent` (Stage B, AI). */
export const POST_INTENTS = [
  'question',
  'announcement',
  'feedback',
  'opinion',
  'complaint',
  'joke',
  'news',
  'personal_update',
  'other',
] as const;

/** `content.room.status`. */
export const POST_ROOM_STATUSES = ['scheduled', 'live', 'ended'] as const;

/** All classification score subfields share this 0..1 normalized bound. */
const SCORE_MIN = 0;
const SCORE_MAX = 1;

/** A 0..1 probability column with its bound expressed as a CHECK, not a comment. */
const scoreColumn = () => doublePrecision().notNull().default(0);

/**
 * The four counters {@link engagementRankSql} weighs: the `posts` columns, as an
 * index or a query sees them, or any other SQL standing for them (the
 * parameters of `post_engagement_rank()`, as `postEngagementRanks.test.ts`
 * renders them to hold that function to this expression).
 */
export interface EngagementRankColumns {
  statsLikesCount: AnyPgColumn | SQL;
  statsRepostsCount: AnyPgColumn | SQL;
  statsFederatedRepostsCount: AnyPgColumn | SQL;
  statsCommentsCount: AnyPgColumn | SQL;
}

/**
 * The weighted engagement composite every popular/discovery scan ORDERS BY.
 *
 * It lives here, next to the index built over it, because those two are one
 * fact: Postgres matches an expression index to an `ORDER BY` by comparing
 * PARSED expressions, so the index is used only while the query spells the
 * composite exactly as `posts_engagement_rank_idx` declares it. Written twice —
 * once here, once in the feed source — the two would agree on the day they were
 * written and diverge on the day someone retunes a weight, and the failure is
 * silent: no error, no wrong rows, the popular scan just goes back to reading
 * the whole table. `engagementScoreSql` (`mtn/feed/engine/sources/discoverySources.ts`)
 * therefore calls THIS, and the weights come from `MtnConfig` on both sides.
 *
 * `db/__tests__/engagementRankIndex.test.ts` closes the remaining gap by reading
 * the live `pg_get_indexdef` back and driving a real query onto the index, so a
 * weight change that outruns a migration fails the build rather than production.
 *
 * The boost term splits total boosts into their native and federated subsets:
 * the native subset — `greatest(0, boosts − federatedBoosts)`, floored so an
 * over-count can never go negative — takes `boostWeight`, and inbound federated
 * Announces take the deliberately-lower `federatedBoostWeight`.
 *
 * Every weight goes through {@link rankingWeight} for the reason given there,
 * and the trailing `::double precision` is what keeps the result a NUMBER rather
 * than the string postgres.js returns for `numeric`.
 *
 * It is spelled a THIRD time, in SQL, and that copy is the one that keeps
 * `post_engagement_ranks` (below) in step: the database function
 * `post_engagement_rank(likes, reposts, federated_reposts, comments)` that the
 * `posts` triggers call (`drizzle/0146_post_engagement_ranks.sql`). A weight
 * retuned here and not there would rank the popular scans by stale weights, so
 * `postEngagementRanks.test.ts` evaluates both over the same counters and fails
 * on the first value they disagree on. Retuning a weight therefore means a
 * migration that replaces the function and recomputes the table, exactly as it
 * meant rebuilding the expression index before.
 */
export function engagementRankSql(t: EngagementRankColumns): SQL<number> {
  const cfg = MtnConfig.ranking.engagement;
  return sql<number>`(
    ${t.statsLikesCount} * ${rankingWeight(cfg.likeWeight)}
    + greatest(0, ${t.statsRepostsCount} - ${t.statsFederatedRepostsCount}) * ${rankingWeight(cfg.boostWeight)}
    + ${t.statsFederatedRepostsCount} * ${rankingWeight(cfg.federatedBoostWeight)}
    + ${t.statsCommentsCount} * ${rankingWeight(cfg.commentWeight)}
  )::double precision`;
}

/**
 * The text `posts_hashtags_trgm_gin` indexes: every tag, joined by a space.
 *
 * It lives here, next to the index, for the reason {@link engagementRankSql}
 * does: Postgres matches an expression index by comparing PARSED expressions,
 * so the index serves a query only while the query spells the expression
 * exactly as the index declares it. Hashtag search once restated it as
 * `array_to_string(hashtags, ' ')` — the body of the IMMUTABLE wrapper, not the
 * wrapper — and the planner cannot see through the wrapper (it declines to
 * inline an IMMUTABLE function whose body is only STABLE), so the index was
 * never used and every hashtag search read every public tagged post: 4.3s at
 * the median in production, 35.7s at worst (issue #1140). Both the index and
 * the query now call THIS, so they cannot drift apart again.
 */
export function hashtagsSearchTextSql(hashtags: AnyPgColumn): SQL<string> {
  return sql<string>`posts_hashtags_search_text(${hashtags})`;
}

export const posts = pgTable(
  'posts',
  {
    id: generatedId(),

    /**
     * Denormalized owner, synced FROM the `owner` row of `post_authorships` by
     * the write path. Nullable because the field is
     * not required and the raw federated `insertMany` path can omit it.
     * No foreign key: this is an Oxy account id (see the module docblock).
     */
    oxyUserId: text(),

    /**
     * The PERSON who wrote this post, when the post's author is a channel
     * account rather than a human.
     *
     * A channel IS an Oxy account, so `oxy_user_id` and `post_authorships` hold
     * the CHANNEL. That leaves the writer with nowhere else on the row — and
     * Mention still needs them: a channel whose `channel_account_sign_posts` is
     * on names the writer as a second author in the collaborative byline.
     *
     * **It is its own column and must NEVER become a `post_authorships` row.**
     * That looks like tidying and breaks two things, both load-bearing:
     *
     *  - `getHeaderAuthorshipEntries` (`utils/postAuthorship`) would render the
     *    writer as a CO-AUTHOR, so the DTO would name the person a channel that
     *    does not sign its posts exists to keep anonymous.
     *  - `authorFeedSql` matches through `post_authorships`, so the post would
     *    reappear on the writer's OWN profile and in their followers' timelines.
     *    This is the WHOLE of what keeps it off those surfaces: the
     *    `channel_id is null` exclusion that used to do it is gone with the
     *    column, because with the channel as the author the authorship matchers
     *    exclude the post on their own.
     *
     * There is deliberately no `written_by_oxy_user_id` on the DTO — see
     * `PostHydrationService`, which decides disclosure server-side.
     *
     * No index: the read it exists for takes a post the caller already holds and
     * resolves its writer by id.
     */
    writtenByOxyUserId: text(),

    type: text({ enum: POST_TYPES }).notNull().default('text'),
    visibility: text({ enum: POST_VISIBILITIES }).notNull().default('public'),
    status: text({ enum: POST_STATUSES }).notNull().default('published'),

    /** Write-time projection backing the indexable `has:links` search filter. */
    hasLinks: boolean().notNull().default(false),
    /**
     * Write-time projection: this post is a NON-PREFERRED member of a cross-post
     * equivalence cluster, so reader surfaces show its sibling instead of it.
     *
     * The post itself is untouched — still stored, still addressable by its own
     * permalink, still carrying its own replies, likes, edits and moderation
     * state, because an Instagram post and the Threads copy of it are two real
     * objects with independent everything. Only the CARD is collapsed.
     *
     * A projection rather than a join, for the same reason `has_links` is one: a
     * reader surface has to be able to exclude these IN THE QUERY, or a page of
     * 20 rows renders 12 cards and pagination silently under-fills. The
     * authority is `post_equivalence_members.preferred`; this column is
     * maintained beside it by `services/posts/PostEquivalenceService`, which is the
     * only writer of either.
     */
    crosspostCollapsed: boolean().notNull().default(false),
    isEdited: boolean().notNull().default(false),

    /**
     * The PRIMARY language (ISO 639-1), i.e. `post_content_variants[0].tag`.
     * This is the ActivityPub protocol field; the full detected set lives in
     * `classification_languages`.
     */
    language: text(),

    /**
     * Editorial curation flag. Indexed SPARSE — only curated posts
     * carry it — so it stays nullable with a partial index rather than becoming
     * `NOT NULL DEFAULT false`, which would index every row in the table.
     */
    curated: boolean(),

    /**
     * Free-form author tags. NOTHING has ever written this column, in any store,
     * at any point in its life — measured, with a `hashtags` positive control on
     * every census. It is no longer read: `PostRecord`, the repository mapping,
     * the DTO and `@mention/shared-types` all dropped it.
     *
     * The DECLARATION stays only because `drizzle-kit generate` would otherwise
     * emit `DROP COLUMN "tags"`, and that must not land yet: migrations run as a
     * one-shot BEFORE the rolling update, so the previous image — whose
     * `select()` still names the column — would answer `42703` on every post
     * read for the length of the rollout. Drop it in a LATER release, once no
     * running image selects it.
     */
    tags: text().array(),
    hashtags: text().array(),
    /** Prior body revisions, oldest first. Opaque strings. */
    editHistory: text().array(),
    /**
     * Who may reply/quote. An enum ARRAY with `default: ['anyone']`;
     * the CHECK below constrains the ELEMENTS, which a scalar enum column could
     * not express.
     *
     * The vocabulary rides on the BASE column (`text({ enum })...array()`, the
     * shape `reports.categories` uses) rather than living only in the CHECK. It
     * emits the same `text[]` DDL either way — drizzle-kit records both spellings
     * as a bare `"type": "text[]"` — but `allowedValues()` reads
     * `baseColumn.enumValues`, so the bare spelling made the pre-flight
     * `EnumAudit` on this column THROW ("has no enumValues") and abort the whole
     * `posts` audit at its eleventh entry, taking the ten after it with it.
     */
    replyPermission: text({ enum: REPLY_PERMISSIONS })
      .array()
      .notNull()
      .default(sql`array['anyone']::text[]`),

    reviewReplies: boolean().notNull().default(false),
    quotesDisabled: boolean().notNull().default(false),

    /**
     * How many times this post's body has been CORRECTED — the public count a
     * channel post carries, denormalized here so a feed row can say "corrected"
     * without a per-post lookup.
     *
     * It counts corrections MADE, never rows retained. `post_corrections` keeps a
     * bounded window of superseded bodies (see that table), so an aggregate over
     * it would silently shrink the moment the cap bit — a trail that quietly
     * under-reports how often a publication rewrote itself is worse than no trail,
     * because it reads as authoritative. This column only ever increments.
     *
     * Zero for every post that has never been corrected, which is nearly all of
     * them, and for personal posts always: only a channel post records a
     * correction (see `updatePost`).
     */
    correctionCount: integer().notNull().default(0),
    /**
     * When the most recent correction was made.
     *
     * Distinct from `updated_at`, which moves for a pin, a lane change or a
     * settings write — none of which is a correction and none of which a reader
     * should be told about. NULL means never corrected.
     */
    lastCorrectedAt: timestamptz(),

    /**
     * The boosted original. CASCADE: a `type:'boost'` row carries an
     * intentionally EMPTY body and exists only to point here, so with the
     * original gone it can never render anything. Without CASCADE these would be left behind as
     * permanently blank cards.
     */
    repostOf: text().references((): AnyPgColumn => posts.id, { onDelete: 'cascade' }),

    /**
     * The quoted post. SET NULL: a quote has a body of its own and must survive
     * its subject. NULL is exactly "the quoted post is gone", which the client
     * already renders as an unavailable card.
     */
    quoteOf: text().references((): AnyPgColumn => posts.id, { onDelete: 'set null' }),

    /**
     * The author's own lane for this post — purely local curation. It never
     * federates, never enters an MTN record, and never changes who the post
     * reaches. Only ORIGINAL local posts carry one; replies and boosts are
     * refused at the write boundary.
     *
     * SET NULL: deleting a lane removes the CURATION, not the posts — so the
     * column is nulled rather than the row deleted. The FK below now says the
     * same thing for the same reason.
     */
    laneId: text().references(() => lanes.id, { onDelete: 'set null' }),

    /**
     * The community this post was published in — the Oxy account of a
     * federated ActivityPub `Group` (a Lemmy, PieFed or Mbin community), read
     * from the object's `audience` at ingest (`apCommunity.ts`). The post is
     * AUTHORED by its writer; this is where it was posted, not who posted it.
     *
     * No foreign key (an Oxy account id). NULL for every post that was not
     * written in a community, which is nearly all of them, so the index on it is
     * partial.
     */
    communityOxyUserId: text(),

    /**
     * The post this one replies to.
     *
     * `ON DELETE SET NULL`, and that is now SAFE because it is no longer the
     * thing root-feed membership is read from — see {@link isReply} directly
     * below, which is the discriminator this column's escalation asked for.
     *
     * The escalation, for the record: `SET NULL` PROMOTES an orphaned reply into
     * a root post wherever "is this a root?" is answered by
     * `parent_post_id IS NULL`, and `CASCADE` instead deletes reply subtrees that
     * survive today. `SET NULL` is kept because it loses no rows and is
     * repairable while CASCADE destroys user content irreversibly; the promotion
     * is closed by storing the answer instead of inferring it.
     */
    parentPostId: text().references((): AnyPgColumn => posts.id, { onDelete: 'set null' }),

    /**
     * Whether this post was WRITTEN as a reply. The root-vs-reply
     * discriminator — stored, never inferred.
     *
     * Set once by the writer from the post's own intent and never updated, so
     * `ON DELETE SET NULL` clearing `parent_post_id` cannot change it: an
     * orphaned reply stays a reply and stays out of For You / Following /
     * Explore, which is the intended behaviour and the condition the schema's
     * `SET NULL` choice was accepted under.
     *
     * It also SUBSUMES the second encoding of the same fact. `utils/postReply.ts`
     * already had to ask this question as a disjunction — `parentPostId` for a
     * native reply, `federation.inReplyTo` for a federated reply whose parent
     * Mention never imported — because either alone misclassifies posts in both
     * directions. One column answers for both, so the query layer stops
     * re-deriving the concept per call site.
     *
     * The CHECKs below make the storage direction unrepresentable rather than
     * conventional: a row that HAS a parent (in either encoding) and claims not
     * to be a reply fails the insert. The converse — `is_reply` with no parent
     * link — is legal and is exactly the two orphan states.
     */
    isReply: boolean().notNull().default(false),

    /**
     * The root of a self-thread. SET NULL for the same reason as `quote_of`: the
     * continuations are real posts with real bodies and must outlive the root.
     */
    threadId: text().references((): AnyPgColumn => posts.id, { onDelete: 'set null' }),

    scheduledFor: timestamptz(),

    // ── `stats` subdocument (see the module docblock for why it is kept) ──
    statsLikesCount: integer().notNull().default(0),
    statsRepostsCount: integer().notNull().default(0),
    /**
     * Of `statsBoostsCount`, the subset that arrived as inbound ActivityPub
     * Announces. `boosts - federatedBoosts` is the native count, and the
     * discovery ranking expression weights the two differently.
     */
    statsFederatedRepostsCount: integer().notNull().default(0),
    statsCommentsCount: integer().notNull().default(0),
    statsViewsCount: integer().notNull().default(0),
    statsSharesCount: integer().notNull().default(0),
    statsSavesCount: integer().notNull().default(0),

    // ── `metadata` subdocument ──
    metadataIsSensitive: boolean().notNull().default(false),
    metadataIsPinned: boolean().notNull().default(false),
    metadataIsReposted: boolean().notNull().default(false),
    metadataIsCommented: boolean().notNull().default(false),
    metadataIsFollowingAuthor: boolean().notNull().default(false),
    metadataAuthorBlocked: boolean().notNull().default(false),
    metadataAuthorMuted: boolean().notNull().default(false),
    metadataHideEngagementCounts: boolean().notNull().default(false),

    /**
     * The collaborative-post federation lifecycle, and a REAL gap in the first
     * schema pass rather than a new feature.
     *
     * `PostMetadata` declares both, `PostCollaborationService` writes both, and
     * `maybeFederateOnResolve` READS both to decide whether a post fans out to
     * the fediverse — so dropping them silently breaks the two guarantees that
     * path exists for: an invitee must never be leaked to the fediverse before
     * consenting (`collab_federation_deferred`), and a solo post that already
     * federated at creation must not federate a second time when a later invite
     * resolves (`federation_delivered`).
     *
     * `NOT NULL DEFAULT false`: the source data held them as ABSENT
     * or `true`, and every reader tests truthiness.
     */
    metadataCollabFederationDeferred: boolean().notNull().default(false),
    metadataFederationDelivered: boolean().notNull().default(false),

    // ── `federation` subdocument (federated posts only) ──
    /** The inbound AP activity URI. Globally unique where present. */
    federationActivityId: text(),
    /** The verified AP actor/signing URI that authored the activity. */
    federationActorUri: text(),
    /** The AP URI of the parent, for a reply whose parent Mention never imported. */
    federationInReplyTo: text(),
    /** The canonical web URL on the remote instance. */
    federationUrl: text(),
    federationSensitive: boolean(),
    /** The remote content warning. Mention's own CW gate reads this. */
    federationSpoilerText: text(),

    // ── `content` scalar leaves (the arrays live in `postContent.ts`) ──
    /**
     * The attached poll. No foreign key in this direction: `polls.post_id` is the
     * owning side and carries the constraint; a `content.pollId` /
     * `metadata.pollId` pair would be two mirrors of it that could disagree. One column,
     * one direction — the mirror is dropped.
     */
    contentPollId: text(),
    /** The long-form body. `articles.post_id` is the owning side, as with polls. */
    contentArticleId: text(),
    contentArticleTitle: text(),
    contentArticleExcerpt: text(),

    /**
     * The headline of a federated `Page` or `Article` (its AS2 `name`): a Lemmy
     * post's title, a blog article's. Kept apart from the body, never folded
     * into it.
     */
    contentTitle: text(),
    /**
     * The link a federated `Page` or `Article` is ABOUT (a Lemmy link post's
     * `attachment` of type `Link`). Hydration previews it like a link in the
     * body, and the title links to it.
     */
    contentLinkUrl: text(),

    contentEventId: text(),
    contentEventName: text(),
    /** An instant (the source data held an ISO date string). */
    contentEventDate: timestamptz(),
    contentEventLocation: text(),
    contentEventDescription: text(),
    contentEventCapacity: integer(),
    contentEventCancelled: boolean().notNull().default(false),
    contentEventRevision: integer().notNull().default(0),

    /** A Syra live room. Cross-service id (Syra owns rooms) — no foreign key. */
    contentRoomId: text(),
    contentRoomTitle: text(),
    contentRoomStatus: text({ enum: POST_ROOM_STATUSES }),
    contentRoomTopic: text(),
    contentRoomHost: text(),

    /** Opaque Homiio case reference. No address, snapshot, or foreign key. */
    contentHomiioCaseId: text(),

    /** Opaque Vibbr event id (`evt_…`). Vibbr owns the event; no snapshot, no foreign key. */
    contentVibbrEventId: text(),

    /** A Syra podcast show. Cross-service id — no foreign key. */
    contentPodcastSyraId: text(),
    // Legacy copies of Syra's show facts. Nothing reads them and every write
    // stores NULL; rows written before the reference-only change keep theirs
    // until a contract migration clears and drops the columns.
    contentPodcastTitle: text(),
    contentPodcastAuthor: text(),
    contentPodcastArtworkUrl: text(),
    contentPodcastShowUrl: text(),

    // ── Locations ──
    //
    // A post carries a `{ type: 'Point', coordinates: [lng, lat] }` twice: once as
    // `content.location` (shared BY the author, visible) and once as `location`
    // (capture metadata). Both are ported as NAMED coordinate columns plus a
    // GENERATED geography point, so the `(longitude, latitude)` ordering is
    // stated in exactly one place and a lat/lon swap becomes unrepresentable —
    // a write to the generated column fails with SQLSTATE 428C9 rather than
    // silently plotting the post in the wrong hemisphere.
    contentLocationLatitude: doublePrecision(),
    contentLocationLongitude: doublePrecision(),
    contentLocationAddress: text(),
    contentGeo: geography().generatedAlwaysAs(
      sql`ST_MakePoint(content_location_longitude, content_location_latitude)::geography`,
    ),

    locationLatitude: doublePrecision(),
    locationLongitude: doublePrecision(),
    locationAddress: text(),
    geo: geography().generatedAlwaysAs(
      sql`ST_MakePoint(location_longitude, location_latitude)::geography`,
    ),

    // ── `postClassification` subdocument ──
    /** Slug-only topic list (Stage A + B). The resolved form is a child table. */
    classificationTopics: text().array(),
    /**
     * EVERY detected/declared ISO 639-1 language, primary first. The
     * feed engine's language-overlap test is an `$in`, which a
     * `text[]` + GIN answers directly.
     */
    classificationLanguages: text().array(),
    /**
     * The ISO 639-1 base languages this post has a MACHINE translation in, kept
     * in step with its `machine` rows in `post_content_variants`. Separate from
     * `classificationLanguages` on purpose: that column is what the AUTHOR wrote
     * (federation, safety and ranking evidence read it); this one only answers
     * "can this reader read it", so a post translated into the reader's language
     * passes the feed's language gate. `null` when it has no translation.
     */
    translatedLanguages: text().array(),
    /**
     * The languages the AUTHOR targeted this post at, as base subtags, plus
     * `zxx` (no linguistic content) or `und` (everyone). NULL — almost every
     * post — is untargeted, read exactly as before this column existed.
     *
     * Set, it REPLACES the text-language test for a reader whose languages are
     * known: shown when it overlaps theirs or names `zxx`/`und`, never because
     * of what the caption is written in or translated into. The predicate is
     * `feedLanguage.ts`; `post_engagement_ranks.languages` carries it too.
     */
    audienceLanguages: text().array(),
    /** Coarse region/country code. Best-effort, frequently absent. */
    classificationRegion: text(),
    /** Canonical hashtags in the classification's own normalization. */
    classificationHashtagsNorm: text().array(),
    /**
     * The words and phrases trend detection measures over — the term space a
     * burst is counted in, distinct from `hashtags` because a trend can be a
     * bare term nobody hashtagged. Stage A derives it; `TrendingService` reads
     * it back with an array-overlap predicate, so it is GIN-indexed alongside
     * the other multikey arrays.
     */
    classificationTrendTerms: text().array(),
    classificationSensitive: boolean(),
    /**
     * The deterministic ruleset version that produced the Stage-A baseline.
     * Ranking refuses to honour scores stamped below `BASELINE_CLASSIFIER_VERSION`.
     */
    classificationVersion: integer(),
    classificationSentiment: text({ enum: POST_SENTIMENTS }).notNull().default('neutral'),
    classificationIntent: text({ enum: POST_INTENTS }).notNull().default('other'),
    classificationScoreToxicity: scoreColumn(),
    classificationScoreConstructiveness: scoreColumn(),
    classificationScoreSpam: scoreColumn(),
    classificationScoreQuality: scoreColumn(),
    classificationScoreControversy: scoreColumn(),
    classificationScoreNegativity: scoreColumn(),
    classificationConfidence: scoreColumn(),
    classificationStatus: text({ enum: POST_CLASSIFICATION_STATUSES }).notNull().default('pending'),
    /** Attempts so far, so a persistently failing post can be given up on. */
    classificationAttempts: integer().notNull().default(0),
    classificationClassifiedAt: timestamptz(),

    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    /**
     * `created_at` never carries precision a JavaScript `Date` cannot hold.
     *
     * This is the KEYSET axis — thirteen indexes below lead with it, and every
     * chronological cursor in the codebase is built by reading this column into
     * a `Date` and comparing against the result. `timestamptz` stores
     * microseconds and a `Date` holds milliseconds, so a value with microseconds
     * compares SMALLER than the row it came from: an ASC keyset then matches its
     * own anchor and pages forever (`backfill-mtn-records` did), and a DESC one
     * silently skips rows sharing the anchor's millisecond.
     *
     * `@oxy.so/db`'s `createdAt()` removes the precision at the source, in the
     * DEFAULT. This
     * constraint is what stops it coming back: a future writer reaching for raw
     * `now()` fails loudly here instead of arming the same trap for whichever
     * keyset is written next. Every current writer is either that default or an
     * explicit JS `Date`, so nothing legitimate is rejected.
     *
     * ## Why the DEFAULT changed everywhere but this CHECK is only on `posts`
     *
     * Deliberate asymmetry, not an oversight — do not read it as one, and do not
     * copy it to every table on the assumption it was forgotten. The default is
     * shared because it costs nothing and a table with no keyset today may grow
     * one tomorrow. The CONSTRAINT is narrow because it is a live rule on the
     * hottest write path in the schema, and it earns that only where the failure
     * it prevents is real: `posts` is the table every chronological cursor pages
     * over, and the one whose ASC keyset actually hung production code.
     *
     * The bar for adding it to a second table is the same: that table gets a
     * `(created_at, …)` keyset something reads a `Date` out of. Adding it
     * everywhere else buys a constraint check per insert against a defect that
     * cannot occur there, and a check nobody can name the failure for is the
     * kind that gets deleted by whoever next hits it.
     */
    check(
      'posts_event_capacity_check',
      sql`${t.contentEventCapacity} is null or ${t.contentEventCapacity} >= 1`,
    ),
    check('posts_event_revision_check', sql`${t.contentEventRevision} >= 0`),
    check(
      'posts_created_at_ms_precision_check',
      sql`${t.createdAt} = date_trunc('milliseconds', ${t.createdAt})`,
    ),
    check('posts_type_check', sql`${t.type} in (${sql.raw(inList(POST_TYPES))})`),
    check(
      'posts_visibility_check',
      sql`${t.visibility} in (${sql.raw(inList(POST_VISIBILITIES))})`,
    ),
    check('posts_status_check', sql`${t.status} in (${sql.raw(inList(POST_STATUSES))})`),
    check(
      'posts_room_status_check',
      sql`${t.contentRoomStatus} is null or ${t.contentRoomStatus} in (${sql.raw(inList(POST_ROOM_STATUSES))})`,
    ),
    check(
      'posts_classification_status_check',
      sql`${t.classificationStatus} in (${sql.raw(inList(POST_CLASSIFICATION_STATUSES))})`,
    ),
    check(
      'posts_classification_sentiment_check',
      sql`${t.classificationSentiment} in (${sql.raw(inList(POST_SENTIMENTS))})`,
    ),
    check(
      'posts_classification_intent_check',
      sql`${t.classificationIntent} in (${sql.raw(inList(POST_INTENTS))})`,
    ),
    // The ELEMENTS of the array, which is what an array-enum means. `<@`
    // is true for an empty array too (an empty list forbids
    // replies from nobody in particular — the application, not the schema,
    // decides that an empty list means "anyone").
    check(
      'posts_reply_permission_check',
      sql`${t.replyPermission} <@ array[${sql.raw(inList(REPLY_PERMISSIONS))}]::text[]`,
    ),
    // Every classification score is a probability. The model declared `min`/`max` on
    // each but only enforced them on document saves, so the same
    // production audit the `status` CHECK needs applies here.
    check(
      'posts_classification_scores_check',
      sql`${t.classificationScoreToxicity} between ${sql.raw(String(SCORE_MIN))} and ${sql.raw(String(SCORE_MAX))}
        and ${t.classificationScoreConstructiveness} between ${sql.raw(String(SCORE_MIN))} and ${sql.raw(String(SCORE_MAX))}
        and ${t.classificationScoreSpam} between ${sql.raw(String(SCORE_MIN))} and ${sql.raw(String(SCORE_MAX))}
        and ${t.classificationScoreQuality} between ${sql.raw(String(SCORE_MIN))} and ${sql.raw(String(SCORE_MAX))}
        and ${t.classificationScoreControversy} between ${sql.raw(String(SCORE_MIN))} and ${sql.raw(String(SCORE_MAX))}
        and ${t.classificationScoreNegativity} between ${sql.raw(String(SCORE_MIN))} and ${sql.raw(String(SCORE_MAX))}
        and ${t.classificationConfidence} between ${sql.raw(String(SCORE_MIN))} and ${sql.raw(String(SCORE_MAX))}`,
    ),
    // A coordinate pair is all-or-nothing. The model's validator allowed an empty
    // array and the federated insert path had to strip half-written pairs by
    // hand (`outbox.service.ts:904`); here the state is simply unrepresentable.
    check(
      'posts_content_location_pair_check',
      sql`(${t.contentLocationLatitude} is null) = (${t.contentLocationLongitude} is null)`,
    ),
    check(
      'posts_location_pair_check',
      sql`(${t.locationLatitude} is null) = (${t.locationLongitude} is null)`,
    ),
    check(
      'posts_content_location_range_check',
      sql`${t.contentLocationLatitude} is null or (
        ${t.contentLocationLatitude} between -90 and 90
        and ${t.contentLocationLongitude} between -180 and 180)`,
    ),
    check(
      'posts_location_range_check',
      sql`${t.locationLatitude} is null or (
        ${t.locationLatitude} between -90 and 90
        and ${t.locationLongitude} between -180 and 180)`,
    ),

    // The reply discriminator can never DISAGREE with a parent link that is
    // actually present. Written as two implications rather than an equivalence
    // because the reverse is legitimate: `is_reply` with neither link is an
    // orphan — a native reply whose parent was deleted (`ON DELETE SET NULL`
    // fired) or a federated reply whose parent Mention never imported — and both
    // must remain storable.
    check('posts_reply_discriminator_check', sql`${t.parentPostId} is null or ${t.isReply}`),
    check(
      'posts_federated_reply_discriminator_check',
      sql`${t.federationInReplyTo} is null or ${t.isReply}`,
    ),

    // Federation dedup: a partial unique index, and NULLs are distinct here
    // anyway so local posts are unaffected.
    uniqueIndex('posts_federation_activity_id_key')
      .on(t.federationActivityId)
      .where(sql`${t.federationActivityId} is not null`),

    // Source identity projection reads all posts for one immutable actor URI.
    // Keep local posts out of the index; reconciliation must not scan every
    // post twice for each resolved source actor. `oxy_user_id` rides in the key
    // (migration 0069) so the projection's "posts not yet carrying this author"
    // read is answered from the index entries instead of one heap page per post.
    index('posts_federation_actor_author_idx')
      .on(t.federationActorUri, t.oxyUserId)
      .where(sql`${t.federationActorUri} is not null`),

    // A remote note's web URL → our copy of it (`resolvePostIdFromNoteUrl`, the
    // only way a Threads quote resolves). Without it that lookup read the whole
    // table on every call — ~2 s and ~98k buffers each in production (#1158),
    // run from the inbox path. Partial for the same reason as the two above.
    index('posts_federation_url_idx')
      .on(t.federationUrl)
      .where(sql`${t.federationUrl} is not null`),

    // NodeInfo statistics (#1748), answered by index-only counts instead of a scan
    // of `posts`. Both are partial and keyed by `is_reply`, so one GROUP BY splits
    // posts from comments. The boundary is the row's own federation provenance:
    // a row is EXTERNAL when it carries a `federation_actor_uri` OR a
    // `federation_activity_id`, LOCAL when it carries neither. The actor URI alone
    // is not enough: 99% of the rows without one were measured (2026-11-02) to carry
    // an activity id and a URL, i.e. federated posts stored before the actor URI.
    index('posts_local_kind_idx')
      .on(t.isReply)
      .where(
        sql`${t.federationActorUri} is null and ${t.federationActivityId} is null and ${t.visibility} = 'public' and ${t.status} = 'published'`,
      ),
    index('posts_external_kind_idx')
      .on(t.isReply)
      .where(sql`${t.federationActorUri} is not null or ${t.federationActivityId} is not null`),

    // ── Hot paths ──
    // The names are kept stable so a DBA reading `pg_indexes` and a
    // developer reading the migration see the same ones. These declarations
    // are the only record.
    index('post_public_chrono_v1').on(t.visibility, t.status, t.createdAt.desc(), t.id.desc()),
    // The root-feed predicate, which is now a column test rather than the
    // `parent_post_id IS NULL` + `federation.inReplyTo` disjunction it used to
    // be. Partial rather than a fourth key column: every root feed fixes
    // `is_reply = false`, so the index is the size of the root set and the
    // manifest-named index above keeps serving the queries it was named for.
    index('posts_roots_chrono_idx')
      .on(t.visibility, t.status, t.createdAt.desc(), t.id.desc())
      .where(sql`${t.isReply} = false`),
    index('post_replies_chrono_v1').on(
      t.parentPostId,
      t.visibility,
      t.status,
      t.createdAt.desc(),
      t.id.desc(),
    ),
    // No index serves `has_links` or `type` (both dropped by 0073, unscanned in
    // production). A quarter of posts carry links and nearly a fifth are images
    // or videos, so search's `filter:links` and the Media feed fill a page from
    // the first few hundred entries of `post_public_chrono_v1` (0.1 ms and 28 ms
    // in production), and the Media feed's `type` test sits in an OR with two
    // EXISTS that no index can drive.
    index('posts_owner_chrono_idx').on(
      t.oxyUserId,
      t.visibility,
      t.status,
      t.createdAt.desc(),
      t.id.desc(),
    ),
    index('posts_created_at_idx').on(t.createdAt.desc()),
    /**
     * Which accounts published publicly inside a recent window — the question
     * `followerSnapshotJob.selectAuthorsToSample` asks every sweep (#1166).
     *
     * Without it that was a parallel sequential scan of all of `posts` (~135k
     * blocks, 5 s cold in production, 2026-09-26) to find the ~10% of rows in a
     * fourteen-day window. The predicate is that query's WHERE and `oxy_user_id`
     * rides in the key, so the window is an index-only range.
     *
     * Neither column is written after a post is created, so the index costs no
     * HOT update: the engagement counters that move constantly are not in it,
     * and must never be added (see 0051 for what that costs).
     */
    index('posts_public_author_recent_idx')
      .on(t.createdAt, t.oxyUserId)
      .where(sql`${t.visibility} = 'public' and ${t.status} = 'published'`),
    /**
     * The window scan of ORIGINAL public posts — what trending reads every
     * batch (`created_at >= now() - 48h`, public, published, not a boost).
     *
     * `post_public_chrono_v1` serves the first three predicates but cannot see
     * `repost_of`, so the planner walks every boost in the window and discards it
     * at the heap: 330k rows read to keep 60k, 169k blocks from disk, 31 s cold
     * against the 15 s statement timeout (EXPLAIN ANALYZE, production,
     * 2026-11-24) — the batch failed whenever the cache was cold. Boosts are
     * dominant in a window with a bridge posting them, and nothing about a
     * boost belongs in this read, so the predicate excludes them from the index.
     *
     * `created_at` and `repost_of` are not written after a post is created, so
     * HOT updates of the engagement counters are unaffected.
     */
    index('posts_public_originals_recent_idx')
      .on(t.createdAt)
      .where(
        sql`${t.visibility} = 'public' and ${t.status} = 'published' and ${t.repostOf} is null`,
      ),
    /**
     * The self-thread spine — `(thread_id, author)`, oldest first.
     *
     * PARTIAL on `thread_id is not null`, and the predicate is doing real work
     * rather than tidying: a thread is a rare shape, so the full index spent
     * ~90% of its entries on rows whose `thread_id` is NULL and which no query
     * reaching this index can ever return. Both consumers —
     * `feed.controller.getSelfThreadContinuations` and `ThreadSlicingService` —
     * spell it `eq(thread_id, X)`, which is strict, so Postgres proves the
     * implication and still chooses the index. Measured on 300k seeded posts
     * (30k threaded): 23 MB → 2992 kB, same `Index Scan using posts_thread_idx`
     * with `parent_post_id IS NOT NULL` still in the Index Cond.
     *
     * There is NO `thread_id is null` predicate anywhere in the tree, which is
     * what makes the narrowing safe — see `posts_repost_of_idx` below for the
     * case where there IS one and the index therefore stays full.
     */
    index('posts_thread_idx')
      .on(t.threadId, t.oxyUserId, t.parentPostId, t.createdAt)
      .where(sql`${t.threadId} is not null`),
    /**
     * DELIBERATELY NOT PARTIAL, unlike its three neighbours above and below.
     *
     * `repost_of` is NULL on ~95% of rows, so `where repost_of is not null` would
     * shrink this the way it shrank `posts_thread_idx` — and it is refused
     * anyway, because `notABoostSql()` (`utils/feedQueryBuilder.ts`) is
     * `isNull(posts.boostOf)` and runs on hot feed paths, with two more
     * `isNull(boostOf)` predicates in `PostClassificationService` and
     * `scripts/backfill-mtn-records.ts`. A partial index cannot serve a query
     * asking for the rows it excludes, and the failure has no symptom: those
     * queries would silently stop having this index available and get slower
     * under a row count no local corpus reproduces.
     *
     * The same reasoning holds `posts_quote_of_idx` full — `backfillQuotedPosts`
     * spells `isNull(posts.quoteOf)`. Both were measured and kept: the rule that
     * decides is "does anything ask for the NULL side", not the NULL fraction.
     */
    index('posts_repost_of_idx').on(t.repostOf, t.createdAt.desc()),
    // Account erasure re-attributes the posts an account wrote on someone
    // else's behalf (`erasureSteps` posts.writtenByOxyUserId). Without this the
    // step was a sequential scan of every post: ~14 s, ~1.1M blocks, and over
    // the statement timeout often enough that one erasure retried ~60 times an
    // hour (production, 2026-11-29). Nearly every row is NULL, so partial.
    index('posts_written_by_oxy_user_id_idx')
      .on(t.writtenByOxyUserId)
      .where(sql`${t.writtenByOxyUserId} is not null`),
    // Account erasure clears the live-room host an account was on other
    // people's posts (`erasureSteps` posts.contentRoomHost). Without this the
    // step was a sequential scan of all 14M posts (10 GB), past the 15 s
    // statement timeout every time: one erasure retried 82 times in 8 hours
    // and never finished (production, 2026-11-30). Every row but a live
    // room's is NULL, so partial.
    index('posts_content_room_host_idx')
      .on(t.contentRoomHost)
      .where(sql`${t.contentRoomHost} is not null`),
    /**
     * One NATIVE boost per account per post — the constraint that makes "have
     * you already boosted this?" answerable.
     *
     * `feed.controller` reads for an existing boost and then inserts, with
     * nothing between the two, so two concurrent boosts both read "no" and both
     * insert. Nothing downstream copes: unboost deletes ONE row and leaves the
     * other, so the user unboosts and the boost is still there, and
     * `stats.boosts_count` drifts by however many duplicates were made. No
     * amount of ordering fixes that — the read cannot be made authoritative,
     * only the index can, which is why the guard is now an optimisation and this
     * is the authority.
     *
     * **`federation_activity_id is null` is the load-bearing half of the
     * predicate, and leaving it out is a federation outage.** A federated boost
     * is a MIRROR of a remote actor's Announce, deduped by the Announce's own id
     * (`posts_federation_activity_id_key`) because that is the only identity the
     * remote instance guarantees. Mastodon's unboost-then-reboost emits a NEW
     * Announce id, so if the intervening `Undo(Announce)` never arrived — an
     * ordinary federation failure — two rows for one (actor, original) is the
     * CORRECT state, not a defect. A wider index rejects that insert with a
     * 23505 inside the BullMQ inbox worker, which retries it forever. Caught by
     * `backfillFederatedRepostCounts.test.ts`, whose fixture is two Announces
     * from one booster; that fixture is right and the first version of this
     * index was wrong.
     *
     * So this constrains Mention's OWN boost action, which is the only one
     * Mention decides. `type = 'boost'` and `repost_of is not null` narrow it
     * further: `repost_of` is NULL on every other post and Postgres treats NULLs
     * as distinct, so those two would work by accident — stating them says what
     * the rule IS and keeps the index the size of the native-boost set.
     */
    uniqueIndex('posts_one_repost_per_account_key')
      .on(t.oxyUserId, t.repostOf)
      .where(
        sql`${t.type} = 'boost' and ${t.repostOf} is not null and ${t.federationActivityId} is null`,
      ),
    // The same rule over both names of the stored type while 'boost' is renamed to 'repost':
    // the index above only sees 'boost' rows, so a row written as 'repost' needs this one.
    // It replaces the one above, which goes in the rename's last release (docs/repost-rename.md).
    uniqueIndex('posts_one_repost_per_account_v2_key')
      .on(t.oxyUserId, t.repostOf)
      .where(
        sql`${t.type} in ('boost', 'repost') and ${t.repostOf} is not null and ${t.federationActivityId} is null`,
      ),
    index('posts_quote_of_idx').on(t.quoteOf, t.createdAt.desc()),
    index('posts_scheduled_idx').on(t.scheduledFor).where(sql`${t.status} = 'scheduled'`),

    /**
     * ONE ACCOUNT'S QUEUE — `GET /posts/scheduled`, which reads the caller's own
     * pending posts UNION those of every channel they operate.
     *
     * `posts_scheduled_idx` above serves the SWEEP, which wants every due post
     * regardless of owner, and it cannot serve this: with only that index the
     * planner walks the entire site-wide scheduled set in `scheduled_for` order
     * and filters by owner, so one member's queue read costs a scan proportional
     * to how much EVERYBODY ELSE has scheduled. Measured on 403k posts of which
     * 3k scheduled, reading 20 accounts' entries: 200 rows returned, **2,800
     * removed by filter**, 0.407 ms — against 0.125 ms and no wasted rows here.
     * The absolute numbers are small; the coupling is the defect, because it
     * grows with global scheduled volume rather than with the caller's own.
     *
     * PARTIAL on `status = 'scheduled'`, which is what makes it nearly free: a
     * post enters the index when it is scheduled and leaves when it publishes, so
     * this indexes a set that drains every 60 seconds rather than the table. The
     * query carries `status = 'scheduled'` as a literal term, so the planner can
     * prove eligibility.
     *
     * `scheduled_for` second gives the ORDER BY for free per account; `id` is
     * deliberately NOT a third column — it is the sort's tie-break only, and it
     * holds both pre-cutover ObjectId hex and post-cutover uuid v7, so it is not
     * a chronological axis worth widening every index entry for.
     */
    index('post_owner_scheduled_v1')
      .on(t.oxyUserId, t.scheduledFor)
      .where(sql`${t.status} = 'scheduled'`),

    /**
     * The lane tab's keyset — `laneSource` pages ONE lane on `(created_at, id)`,
     * and this serves the predicate and the order end to end.
     *
     * PARTIAL on `lane_id is not null`, which is the
     * whole point: nearly every post carries no lane, so a full index would be
     * the size of the table to serve a set that is a rounding error of it. `null` IS "no lane",
     * so there is no second "absent" state to diverge from it.
     */
    index('post_lane_chrono_v1')
      .on(t.laneId, t.visibility, t.status, t.createdAt.desc(), t.id.desc())
      .where(sql`${t.laneId} is not null`),

    /**
     * A community's posts, newest first — the third branch of the profile feed
     * (`fetchAuthored`). Partial for the same reason as the lane index: the
     * column is NULL on nearly every row, so a non-community author's branch is
     * an empty index probe.
     */
    index('post_community_chrono_v1')
      .on(t.communityOxyUserId, t.createdAt.desc(), t.id.desc())
      .where(sql`${t.communityOxyUserId} is not null`),

    // Multikey → GIN. These are the array predicates the feed engine actually
    // runs (`hashtags: {$in}`, `postClassification.languages: {$in}`,
    // `postClassification.topics: {$in}`), and a btree cannot serve any of them.
    index('posts_hashtags_gin').using('gin', t.hashtags),
    index('posts_classification_topics_gin').using('gin', t.classificationTopics),
    index('posts_classification_languages_gin').using('gin', t.classificationLanguages),
    // Partial: only translated posts carry the column, and `&&` is strict, so a
    // predicate on it proves `is not null` and can use this index.
    index('posts_translated_languages_gin')
      .using('gin', t.translatedLanguages)
      .where(sql`${t.translatedLanguages} is not null`),
    // Partial for the same reason: only targeted posts carry it. The discovery
    // language predicate is a disjunction over the three arrays, and Postgres
    // can serve a disjunction with a BitmapOr only when every arm has an index.
    // Built CONCURRENTLY by the migrator, not by a migration: its column is new
    // in the same release (`db/concurrentIndexes.ts`).
    index('posts_audience_languages_gin')
      .using('gin', t.audienceLanguages)
      .where(sql`${t.audienceLanguages} is not null`),
    index('posts_classification_trend_terms_gin').using('gin', t.classificationTrendTerms),
    /**
     * TRIGRAM, not membership — `GET /hashtags/search` (`routes/hashtags.ts`)
     * asks a different question than `posts_hashtags_gin` above answers.
     * That one serves `hashtags @> {'x'}`/`&&`, exact membership; hashtag
     * SEARCH is `lower(tag) LIKE '%needle%'` per unnested element, a
     * per-element SUBSTRING match no membership index (or btree) can accelerate.
     * `pg_trgm`'s `gin_trgm_ops` can accelerate `LIKE`/`ILIKE` — but only
     * against a real expression, and `unnest()` produces one per QUERY, not one
     * per ROW, so there is nothing here to index per element. This indexes the
     * CONCATENATION instead, via `posts_hashtags_search_text` — a thin
     * IMMUTABLE SQL wrapper the migration defines around `array_to_string`
     * (itself only STABLE, so it cannot appear directly in an index
     * expression) — which narrows candidate POSTS cheaply; the query still
     * runs the exact per-element `unnest` + `LIKE` recheck itself;
     * concatenation can only ever expand which rows this index passes through
     * (a boundary match across two tags, e.g.), never narrow past a real
     * answer — see `db/extensions.ts`'s `pg_trgm` entry for why this needs a
     * new extension `posts_hashtags_gin` did not.
     *
     * PARTIAL on the exact scope `taggedPublicPosts()` searches: public posts
     * that carry at least one hashtag. A private post or one with an empty
     * array can never surface from this search regardless, so indexing it
     * would only cost write-time maintenance for no read ever satisfied.
     */
    index('posts_hashtags_trgm_gin')
      .using('gin', hashtagsSearchTextSql(t.hashtags))
      .where(sql`${t.visibility} = 'public' and coalesce(cardinality(${t.hashtags}), 0) > 0`),
    /**
     * PARTIAL on `classification_region is not null`. The only two predicates
     * are `eq(posts.classificationRegion, region)` (`forYouCandidateSources`,
     * `relatedSources`) — strict, so the implication is provable — and nothing
     * anywhere asks for the unclassified-region side. Measured on the seeded
     * corpus (22% of rows carry a region): 9264 kB → 2080 kB, still
     * `Index Scan using posts_classification_region_idx`.
     *
     * `TrendingService` and `discoverySources` also name the column, but as a
     * SELECT projection and inside a `case when` scoring expression — neither is
     * a predicate and neither can reach an index either way.
     */
    index('posts_classification_region_idx')
      .on(t.classificationRegion, t.createdAt.desc())
      .where(sql`${t.classificationRegion} is not null`),
    // NO index serves the Stage-B classification queue (`PostClassificationService`):
    // the baseline worker is off in production (`POST_CLASSIFICATION_ENABLED`
    // unset), so every post stays `pending` and the old partial index on the
    // pending set held all of `posts` without ever being scanned (dropped by 0073).
    // Turning the worker on means adding back
    // `(classification_status, created_at) where classification_status = 'pending'`
    // in the same change.

    // `curated` is SPARSE. A partial index keeps
    // the index the size of the curated set rather than the whole table.
    index('posts_curated_idx').on(t.createdAt.desc()).where(sql`${t.curated} is true`),

    /**
     * The popular/discovery scan's ORDER BY, made index-satisfiable.
     *
     * `runPopular` (`mtn/feed/engine/sources/discoverySources.ts`) sorts by
     * {@link engagementRankSql} then `created_at`, `id`. A computed expression is
     * not a column, so with no index over it the planner has exactly one option:
     * read every candidate row and top-N sort them. That is bounded by the TABLE
     * and not by the page, which is the whole defect — the cost grows with the
     * archive while the answer stays 60 rows.
     *
     * It is reached through `fetchWithRecencyFallback`, whose last pass drops the
     * recency bound ENTIRELY so a sparse instance is never served a blank page.
     * That pass is the expensive one and it is not rare: the windows are tested
     * AFTER the viewer's language filter, so a reader whose languages are thinly
     * represented underfills 7d and 30d and reaches the unbounded scan on every
     * page they turn. Production measured it at 17.25s.
     *
     * Measured here on 275k posts (`drizzle/0028_the_popular_scan_stops_at_the_page.sql`
     * carries the numbers): 7d 20-28ms -> 0.25-0.34ms, 30d 50-53ms -> 0.13-0.37ms,
     * unbounded 77-89ms -> 0.11-0.26ms, and the unbounded scan drops from ~11,600
     * buffers to 63. The shape matters more than the ratio: after this the work is
     * proportional to the PAGE, so it stops growing with the corpus.
     *
     * PARTIAL on the visibility/status pair every one of those scans fixes, which
     * keeps it the size of the servable set.
     *
     * It indexes four counters on the hottest write path in the schema, so the
     * write side was measured too rather than assumed: 20,000 counter increments
     * took 737-844ms with it and 764-935ms without — no difference this bench can
     * resolve.
     *
     * That bench missed what production showed (2026-11-28): an index over the
     * counters makes every counter bump a NON-HOT update, a new entry in all 34
     * indexes of `posts` (2% of `posts` updates HOT, 23.8 kB of WAL per like).
     * {@link postEngagementRanks} below carries the same key off the table; this
     * index stays only until the readers have moved (`FEED_ENGAGEMENT_RANKS=on`)
     * and is then dropped by a `post` migration.
     */
    index('posts_engagement_rank_idx')
      .on(
        // The extra parentheses are not decoration: drizzle-kit compares index
        // expressions TEXTUALLY against the recorded snapshot, and
        // `0028_the_popular_scan_stops_at_the_page.sql` wraps the cast — so
        // without them every future `db:generate` emits a spurious
        // DROP/CREATE of this index.
        sql`(${engagementRankSql(t)}) desc`,
        t.createdAt.desc(),
        t.id.desc(),
      )
      .where(sql`${t.visibility} = 'public' and ${t.status} = 'published'`),

    /**
     * The two spatial indexes, replacing the `2dsphere` pair. GiST over the
     * GENERATED point, so there is nothing to keep in sync.
     *
     * PARTIAL on `is not null`, and here the predicate is worth more than
     * anywhere else on this table: a location is rare (2.2% and 1.3% of the
     * seeded corpus), and a GiST index indexes the NULLs too, so the full form
     * paid a GiST insert on every ordinary post to store an entry no
     * `ST_DWithin` can ever match. Measured: `posts_geo_gist` 20 MB → 488 kB,
     * `posts_content_geo_gist` 19 MB → 264 kB — the two largest single wins in
     * the audit, and together most of the 352 MB → 287 MB it recovered.
     *
     * `ST_DWithin` is strict, so Postgres proves the implication; the `nearby`
     * controller's OR over BOTH columns (`posts.controller.ts`) still plans as a
     * `BitmapOr` of the two, which was checked rather than assumed because that
     * is the shape a naive narrowing would break.
     *
     * `postgis.test.ts` asserts these two by NAME (`am.amname = 'gist'`), so it
     * keeps passing; `hotPathIndexes.test.ts` is what pins the predicate.
     */
    // Cross-post collapse is read as `crosspost_collapsed is not true` on every
    // feed and search query, and is TRUE for a vanishing fraction of rows. The
    // index therefore covers only the collapsed ones — it exists so the planner
    // can count them and so the reconciliation report can enumerate them, not so
    // the feed can scan it. Indexing the other 99.99% would be indexing absence,
    // which `0025_posts_indexes_stop_indexing_absence` already removed once.
    index('posts_crosspost_collapsed_idx')
      .on(t.crosspostCollapsed)
      .where(sql`${t.crosspostCollapsed}`),
    index('posts_geo_gist').using('gist', t.geo).where(sql`${t.geo} is not null`),
    index('posts_content_geo_gist')
      .using('gist', t.contentGeo)
      .where(sql`${t.contentGeo} is not null`),
  ],
);

/**
 * `post_engagement_ranks` — the popular scans' ORDER BY, kept off `posts`.
 *
 * One row per post that a popular scan can rank above or below the zero mass:
 * `visibility = 'public'`, `status = 'published'` and an {@link engagementRankSql}
 * that is NOT zero. It holds that rank and the post's `created_at`, and its
 * `post_engagement_ranks_rank_idx` is `posts_engagement_rank_idx` moved to a
 * table of its own: the same `(rank desc, created_at desc, id desc)` key.
 *
 * ## Why it exists: HOT updates on `posts`
 *
 * A counter bump (`update posts set stats_likes_count = …`) can be a HOT update,
 * writing one heap tuple and no index entry, only while no index on `posts`
 * covers a column it changes. `posts_engagement_rank_idx` covers all four
 * counters, so every like, repost and comment count change wrote a new entry
 * into each of the 34 indexes on the table: 2% of `posts` updates were HOT in
 * production (2026-11-28), at about 24 kB of WAL per like. Here a bump writes the
 * `posts` tuple (HOT when its page has room, which `fillfactor = 90` reserves)
 * and one narrow row in this table.
 *
 * ## Why it is exact
 *
 * Triggers on `posts` (`drizzle/0147_posts_engagement_rank_triggers.sql`) write
 * it in the writing transaction, from the row the write produced, so every
 * snapshot that sees a `posts` row sees its rank row. Rows with rank 0 (70% of
 * production's public posts, and almost every new one) are NOT stored: the
 * popular scans read them from `posts` by `created_at`, which is the order they
 * already have among themselves (`db/posts/engagementRankScan.ts`). The one
 * thing that can put a wrong row here is the unlocked backfill copying a post
 * while it leaves the set; `scripts/backfillPostEngagementRanks.ts` `--mode=verify`
 * finds and repairs those, and the readers switch over only once it reports none.
 *
 * ## No foreign key, and that is a decision
 *
 * A foreign key would make every insert here take a `FOR KEY SHARE` lock on its
 * `posts` row (a heap write and WAL record per row, 4.1 million of them for the
 * backfill) and would fire a cascade lookup for EVERY deleted post, rank 0 or
 * not. The delete trigger removes the row only for a post that has one, and the
 * truncate trigger empties the table with `posts`.
 */
export const postEngagementRanks = pgTable(
  'post_engagement_ranks',
  {
    postId: text().primaryKey(),
    /** {@link engagementRankSql} of the post, as `post_engagement_rank()` computes it. Never 0. */
    engagementRank: doublePrecision().notNull(),
    /** The post's `created_at`, so a recency window is an index range here. */
    createdAt: timestamptz().notNull(),
    /** The post's `is_reply`: the roots-only lanes skip replies inside the index. */
    isReply: boolean().notNull(),
    /**
     * What the reader-language predicate (`feedLanguage.ts`) tests, so a
     * reader-language lane skips unreadable posts inside the index:
     *  - an untargeted post: its `classification_languages` followed by its
     *    `translated_languages` (NULL read as empty);
     *  - a targeted post (`audience_languages` set): that audience, or `{*}`
     *    when it names `zxx` or `und`. `*` is no language tag, so only the
     *    reader list `readerLanguageKeys` builds ever matches it.
     * `languages && readerLanguageKeys($reader)` holds exactly when the
     * predicate does over `posts` (`drizzle/0241`).
     */
    languages: text().array().notNull(),
    /**
     * Whether the post has a `post_media` row of type `video`. A PREFILTER, never
     * the predicate: the video lane still states its full media condition over
     * `posts`, so this only has to be true for every post that condition can
     * accept (it may be true for one it rejects, never false for one it accepts).
     * Kept by the `posts` triggers when a row is inserted (a post's first
     * engagement) and by the `post_media` triggers when a post's media change
     * (`drizzle/0163`-`0164`). Without it the video lane walked every ranked post
     * and paid a `posts` and a `post_media` lookup for each to keep the few
     * percent that are videos (#2119, production 2026-11-30).
     */
    hasVideo: boolean().notNull().default(false),
  },
  (t) => [
    /**
     * The order, then the two prefilter columns. `post_id` is unique, so the
     * trailing keys never order anything; they are KEY columns rather than
     * `INCLUDE` only because drizzle cannot declare `INCLUDE`. Either way the
     * scan is index-only: a candidate a lane would reject for being a reply or in
     * a language the reader cannot read costs one index tuple, where it cost a
     * `posts` heap fetch through `posts_engagement_rank_idx`.
     */
    index('post_engagement_ranks_rank_idx').on(
      t.engagementRank.desc(),
      t.createdAt.desc(),
      t.postId.desc(),
      t.isReply,
      t.languages,
    ),
    // A recent window with few matches can exhaust the all-time rank
    // order before it fills a page. Start from the date range in that
    // case. Keep language, score and id in the index so only matches
    // need a post lookup. The rank-first index still serves dense pages.
    index('post_engagement_ranks_recent_roots_idx')
      .on(t.createdAt.desc(), t.engagementRank.desc(), t.postId.desc(), t.languages)
      .where(sql`${t.isReply} = false and ${t.engagementRank} > 0`),
  ],
);

/** `post_equivalence_clusters.kind`. */
export const POST_EQUIVALENCE_KINDS = ['crosspost'] as const;

/**
 * `post_equivalence_clusters.confidence` — the evidence hierarchy, STRONGEST
 * FIRST. The order is load-bearing: `services/posts/PostEquivalenceService` takes the
 * strongest evidence available and refuses to weaken an existing cluster.
 *
 *  - `declared`        the source states it: an explicit cross-post / canonical
 *                      / original-post relation on the object itself.
 *  - `shared-media-id` both objects name the same first-party stable media or
 *                      content identifier.
 *  - `canonical-link`  one object links the other's permalink as its source.
 *  - `fingerprint`     the conservative FALLBACK: same verified person, one
 *                      Instagram object and one Threads object, inside a narrow
 *                      window, identical normalized text, compatible media, and
 *                      a deterministic media-equality signal. Everything else is
 *                      refused.
 */
export const POST_EQUIVALENCE_CONFIDENCES = [
  'declared',
  'shared-media-id',
  'canonical-link',
  'fingerprint',
] as const;

/**
 * `post_equivalence_clusters` — one piece of writing that reached us as two
 * objects on two networks.
 *
 * ## Storage keeps both. Only the reader surface collapses.
 *
 * An Instagram post and the Threads copy of it have independent permalinks,
 * protocol ids, edits, deletes, replies, likes, boosts, moderation state and
 * potentially different media fidelity. Merging them would destroy all of that
 * to fix a rendering problem. So neither object is touched: the cluster records
 * that they are equivalent, one member is marked `preferred`, and the feed shows
 * that one.
 *
 * ## Equivalence is first-class and auditable, not an in-memory feed hack
 *
 * Every cluster names the evidence that created it and which member each piece
 * of evidence came from, because the question somebody asks about a collapsed
 * card is "why are these two posts one feed item?" and the answer has to survive
 * the request that made the decision.
 *
 * ## A false positive is worse than a duplicate
 *
 * Two people posting the same meme, similar text, a close perceptual hash,
 * matching usernames, the same author repeating themselves a day later — none of
 * those may create a cluster. The fallback exists only INSIDE a verified
 * cross-network identity link, and even there it demands exact text and a
 * deterministic media signal. Showing a duplicate is a blemish; collapsing two
 * different people's posts into one card attributes somebody's writing to
 * somebody else.
 */
export const postEquivalenceClusters = pgTable(
  'post_equivalence_clusters',
  {
    id: generatedId(),
    kind: text({ enum: POST_EQUIVALENCE_KINDS }).notNull().default('crosspost'),
    confidence: text({ enum: POST_EQUIVALENCE_CONFIDENCES }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'post_equivalence_clusters_kind_check',
      sql`${t.kind} in (${sql.raw(inList(POST_EQUIVALENCE_KINDS))})`,
    ),
    check(
      'post_equivalence_clusters_confidence_check',
      sql`${t.confidence} in (${sql.raw(inList(POST_EQUIVALENCE_CONFIDENCES))})`,
    ),
  ],
);

/**
 * `post_equivalence_members` — one post's membership of a cluster, and why.
 *
 * `post_id` is UNIQUE: a post belongs to at most one cluster. Two clusters
 * claiming one post would make "which card renders" depend on query order, which
 * is the same class of bug as letting arrival order decide canonicality.
 *
 * `preferred` marks the rendered representative, and the partial unique index is
 * what makes "exactly one" a schema fact rather than a convention. Choosing it is
 * DETERMINISTIC (see `services/posts/PostEquivalenceService`) — a declared original
 * first, then the richer media, then the earliest publication, then the id — so
 * that re-running the choice on the same members always lands on the same post.
 * Arrival order is deliberately not part of it.
 */
export const postEquivalenceMembers = pgTable(
  'post_equivalence_members',
  {
    id: generatedId(),
    clusterId: text()
      .notNull()
      .references(() => postEquivalenceClusters.id, { onDelete: 'cascade' }),
    postId: text()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' })
      .unique('post_equivalence_members_post_id_key'),
    /** The network this variant came from (`instagram.com`, `threads.net`). */
    networkDomain: text().notNull(),
    /** The rendered representative. Exactly one per cluster. */
    preferred: boolean().notNull().default(false),
    /** Why this member joined, verbatim — the audit trail for one collapse. */
    evidence: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('post_equivalence_members_cluster_id_idx').on(t.clusterId),
    uniqueIndex('post_equivalence_members_preferred_key')
      .on(t.clusterId)
      .where(sql`${t.preferred}`),
  ],
);

/**
 * `author_post_counts` — an author's public post counts, one row per author,
 * read by primary key.
 *
 * The profile page and a profile's structured data show three numbers drawn
 * from the author's public, published, uncollapsed posts
 * (`db/posts/authorPostCounts.ts`). Counting them from `posts` read one heap
 * page per post: the buckets and `crosspost_collapsed` live on the heap, and an
 * author's posts are scattered across it. A 2,747-post author cost 2,567 heap
 * pages, 6.4 s cold, and the count was in the slow-query log 1,351 times a day
 * (production, 2026-10-14/15). See migration 0068.
 *
 * MAINTAINED ON WRITE by the `posts_author_counts_*` triggers (0068): a post
 * entering the counted set adds its contribution and a post leaving it
 * subtracts it, in the writing transaction. A row exists only for an author who
 * has had a counted post; a missing row reads as zero. Nothing else may write
 * these columns: the next trigger delta would land on top of the write and the
 * counts would silently stop matching `posts`.
 */
export const authorPostCounts = pgTable('author_post_counts', {
  oxyUserId: text().primaryKey(),
  /** Counted posts that are not replies (`is_reply = false`). */
  postsCount: integer().notNull().default(0),
  /** Counted posts that are replies (`is_reply = true`). */
  repliesCount: integer().notNull().default(0),
  /** Counted posts of `type = 'boost'`; each is also in one of the two counts above. */
  repostsCount: integer().notNull().default(0),
});
