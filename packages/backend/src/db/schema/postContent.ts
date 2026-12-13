/**
 * The child tables of `posts` — every array-valued part of a post.
 *
 * Each was an array of subdocuments (`content.variants`, `content.media`,
 * `content.attachments`, `content.sources`, `authorship`,
 * `postClassification.topicRefs`) or an array of ids (`mentions`). The
 * migration contract forbids both a jsonb array of objects with a known shape
 * and a jsonb id array, and every one of these is queried by element today —
 * the author feed matches `authorship` with `$elemMatch`, the videos feed
 * matches `content.media` with `$elemMatch`, the topic page matches
 * `postClassification.topicRefs.name`, and search runs a text index over
 * `content.variants.text`.
 *
 * `position` preserves the array ORDER, which is load-bearing in two places:
 * `post_content_variants.position = 0` is the PRIMARY rendition (what
 * federates, what is signed onto the MTN chain, what a reader with no matching
 * language falls back to), and `post_media` order is the order the client
 * renders the gallery in.
 */

import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import type { MediaItem } from '@mention/shared-types';
import type { StoredTextFacet } from '@mention/shared-types/textEntities';
import { createdAt, generatedId, inList, timestamptz, tsvector, updatedAt } from '@oxy.so/db';
import { posts } from './posts';

/** `PostAuthorRole` — exactly one `owner` per post, plus up to 5 collaborators. */
export const POST_AUTHOR_ROLES = ['owner', 'collaborator'] as const;

/** `PostAuthorStatus`. */
export const POST_AUTHOR_STATUSES = ['accepted', 'pending', 'declined', 'stopped'] as const;

/** `PostVariantSource` — author-written vs machine-translated. */
export const POST_VARIANT_SOURCES = ['author', 'machine'] as const;

/** `MediaItem.type`. */
export const MEDIA_TYPES = ['image', 'video', 'gif'] as const;

/** `MediaItem.orientation`, derived at ingest from width/height. */
export const MEDIA_ORIENTATIONS = ['portrait', 'landscape', 'square'] as const;

/**
 * The two media vocabularies above ARE `@mention/shared-types`, pinned.
 *
 * Neither has an enum declaration of its own, so they are compared against the
 * TypeScript type here, where `tsc` reads the comparison (`tsconfig.json`
 * excludes `src/__tests__`, so a test file could not).
 *
 * `satisfies` alone would only prove the members are assignable, which accepts a
 * set that is MISSING a value — half of what this is for. The assignment in both
 * directions is what makes it an equality.
 */
const _mediaTypesMatchTheContract: readonly MediaItem['type'][] = MEDIA_TYPES;
const _mediaTypesCoverTheContract: readonly (typeof MEDIA_TYPES)[number][] = [
  'image',
  'video',
  'gif',
] satisfies readonly MediaItem['type'][];
const _orientationsMatchTheContract: readonly NonNullable<MediaItem['orientation']>[] =
  MEDIA_ORIENTATIONS;
const _orientationsCoverTheContract: readonly (typeof MEDIA_ORIENTATIONS)[number][] = [
  'portrait',
  'landscape',
  'square',
] satisfies readonly NonNullable<MediaItem['orientation']>[];
void _mediaTypesMatchTheContract;
void _mediaTypesCoverTheContract;
void _orientationsMatchTheContract;
void _orientationsCoverTheContract;

/**
 * `MediaItem.withheld` — why Oxy no longer serves a media item's file
 * (ADR 0043 D9/D10). The precedence a file event applies is the order here:
 * `deleted` is terminal, `blocked` is a takedown only Oxy lifts, `trashed` and
 * `private` are the owner's own and lifted by the owner.
 */
export const MEDIA_WITHHELD_REASONS = ['deleted', 'blocked', 'trashed', 'private'] as const;

/** Pinned to `@mention/shared-types` both ways, like the two vocabularies above. */
const _withheldMatchesTheContract: readonly NonNullable<MediaItem['withheld']>[] =
  MEDIA_WITHHELD_REASONS;
const _withheldCoversTheContract: readonly (typeof MEDIA_WITHHELD_REASONS)[number][] = [
  'deleted',
  'blocked',
  'trashed',
  'private',
] satisfies readonly NonNullable<MediaItem['withheld']>[];
void _withheldMatchesTheContract;
void _withheldCoversTheContract;

/**
 * `PostAttachmentType`.
 *
 * EIGHT values, not the seven the old model enum declared: `models/Post.ts`
 * `AttachmentSchema` omitted `'room'` while `@mention/shared-types`
 * `PostAttachmentType` includes it. Same class as `posts.status` — the narrower
 * list is the one that was never enforced, so the CHECK takes the union and a
 * production `distinct` is required before the backfill.
 */
export const POST_ATTACHMENT_TYPES = [
  'media',
  'poll',
  'article',
  'event',
  'location',
  'sources',
  'room',
  'podcast',
  'homiioCase',
  'job',
  'commerce',
  'vibbrEvent',
] as const;

/** `ClassificationTopicRef.type`. */
export const CLASSIFICATION_TOPIC_REF_TYPES = ['topic', 'entity'] as const;

/** `ClassificationTopicRef.relevance` is AI-discovered on a 1..10 scale. */
const TOPIC_RELEVANCE_MIN = 1;
const TOPIC_RELEVANCE_MAX = 10;

/**
 * `post_authorships` — the canonical multi-author list.
 *
 * Always exactly one `owner` with status `accepted`; `posts.oxy_user_id` is the
 * denormalized copy of that row's user. `AGENTS.md` states the array is REQUIRED
 * on every post and that there is no read-time legacy fallback, so this table is
 * the authority and the denormalized column is the projection.
 */
export const postAuthorships = pgTable(
  'post_authorships',
  {
    id: generatedId(),
    postId: text()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    /** An Oxy account id — no foreign key (see `posts.ts`). */
    oxyUserId: text().notNull(),
    role: text({ enum: POST_AUTHOR_ROLES }).notNull(),
    status: text({ enum: POST_AUTHOR_STATUSES }).notNull(),
    invitedAt: timestamptz(),
    respondedAt: timestamptz(),

    /**
     * A copy of `posts.created_at`, and the ONLY reason it exists is that an
     * index cannot span two tables.
     *
     * The profile feed asks "this author's posts, newest first". The author lives
     * here and the timestamp lives on `posts`, so with no shared column the
     * planner has two bad choices and picks whichever the statistics favour:
     * walk a chronological index over the WHOLE table probing this one per
     * candidate row (measured 84–99 ms for an ordinary account, 42,394 probes to
     * return 21 rows), or gather every one of the author's posts and sort them
     * (cost proportional to their lifetime output, 243 ms at 20,000 posts).
     * Neither is bounded by the page. Carrying the timestamp HERE lets
     * `post_authorships_author_chrono_idx` answer the whole question — author,
     * status, order — and the join to `posts` becomes 21 primary-key lookups.
     *
     * Measured on 624k posts, page of 21, flat where the alternatives were not:
     *
     *   ordinary account (2,003 posts)    5.0 ms  →  0.81–0.95 ms
     *   prolific account (20,000 posts)   5.8 ms  →  0.93–1.00 ms
     *
     * ## Keeping it true
     *
     * `posts.created_at` is written once and never updated (`@oxy.so/db`: "set by
     * the database on insert, never updated"), which is what makes a copy safe at
     * all — there is no update path to miss. It is written by the two functions
     * that write authorship rows, `insertChildRows` and `replacePostAuthorship`,
     * both inside the same transaction as the row they describe.
     *
     * Nullable, and deliberately not `NOT NULL`: the backfill fills it for
     * existing rows, and a `NOT NULL` column with no default cannot be added to a
     * populated table without rewriting it under an ACCESS EXCLUSIVE lock. A NULL
     * sorts last under `DESC NULLS LAST` rather than corrupting an order, and
     * `__tests__/authorshipChronoSync.test.ts` is what stops one being written.
     */
    postCreatedAt: timestamptz(),
  },
  (t) => [
    check('post_authorships_role_check', sql`${t.role} in (${sql.raw(inList(POST_AUTHOR_ROLES))})`),
    check(
      'post_authorships_status_check',
      sql`${t.status} in (${sql.raw(inList(POST_AUTHOR_STATUSES))})`,
    ),
    // One entry per (post, user); nothing wants a duplicate.
    unique('post_authorships_post_id_oxy_user_id_key').on(t.postId, t.oxyUserId),
    // Exactly one owner per post — the invariant `getOwnerId` assumes. A second `owner` row now fails the insert.
    uniqueIndex('post_authorships_one_owner_per_post').on(t.postId).where(sql`${t.role} = 'owner'`),
    // The author feed's `$elemMatch` on (oxyUserId, status) becomes this.
    index('post_authorships_author_idx').on(t.oxyUserId, t.status),
    /**
     * The profile feed's whole question in one index: this author, accepted,
     * newest first. See {@link postAuthorships.postCreatedAt} for why the
     * timestamp is here at all.
     *
     * `desc()` emits `DESC NULLS LAST`, so the query that reads it must be
     * spelled `desc nulls last` too — a bare `desc()` means `DESC NULLS FIRST`
     * and matches nothing, which is the same trap `CursorBuilder.chronoOrderBy`
     * exists for. `post_id` is the tiebreak that makes the order total, and
     * carrying it here rather than joining for it is what keeps the scan
     * index-only until the page is chosen.
     */
    index('post_authorships_author_chrono_idx').on(
      t.oxyUserId,
      t.status,
      t.postCreatedAt.desc(),
      t.postId.desc(),
    ),
  ],
);

/**
 * `post_content_variants` — one localized rendition of the body.
 *
 * `position = 0` is the PRIMARY. Author renditions precede machine
 * translations; that ordering is a stored `position` the writer sets, because Postgres has no array to
 * reorder and the primary must be addressable by a predicate rather than by
 * `[0]`.
 *
 * The language column is `tag`, deliberately not `language`: renaming
 * the column would gratuitously diverge from the wire contract that calls it
 * `tag`.
 */
export const postContentVariants = pgTable(
  'post_content_variants',
  {
    id: generatedId(),
    postId: text()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    /** 0 is the primary rendition. */
    position: integer().notNull(),
    /**
     * ISO 639-1 / BCP-47 tag. ABSENT when the post has no resolvable language —
     * a body too short to detect, or a federated Note that declares none. At
     * most one variant is untagged and it is the primary.
     */
    tag: text(),
    source: text({ enum: POST_VARIANT_SOURCES }).notNull(),
    body: text().notNull().default(''),
    /** Localized long-form. `articles` is the same entity, never duplicated. */
    articleTitle: text(),
    articleBody: text(),
    articleExcerpt: text(),
    /**
     * The rendition's own timestamp. The source data held it as a STRING; it is
     * an instant here. The backfill must parse it and write NULL when it cannot —
     * a value that is not a date is not a date in either store.
     */
    variantCreatedAt: timestamptz(),
    /**
     * A copy of `posts.created_at`, so the posts search can bound a text match by
     * time on THIS table (#1158).
     *
     * The text index lives here and the timestamp on `posts`, and an index cannot
     * span two tables: every search therefore fetched every rendition matching
     * its words (3,910 for "climate" in production) and every one of their posts
     * before it could keep the newest 21 — 9,209 buffer reads and 6.0 s cold. With
     * the copy, the GIN index and a btree on this column intersect as bitmaps and
     * only the matches inside a recent window are fetched (85 in the last week).
     *
     * The same shape as `post_authorships.post_created_at` and
     * `post_media.post_created_at`, and safe for the same reason: `posts.created_at`
     * is written once and never updated, and the one writer
     * (`postRepository`'s `postCreatedAtSql`) reads it back out of `posts` in the
     * statement that inserts the rendition.
     *
     * NULLABLE: added to a populated table without a rewrite, and backfilled in
     * batches by `scripts/backfillVariantPostCreatedAt.ts` outside the migrator.
     */
    postCreatedAt: timestamptz(),
    /**
     * The body's entities (mentions, links, hashtags, cashtags) by their offsets in `body`, found ONCE when the body is
     * written (`toStoredFacets`, the shared scan with Clarity's link detector), so a read builds the served
     * `content.plainText` and `content.facets` without scanning (`postTextFromStored`).
     *
     * A jsonb array of objects, which this file's contract otherwise refuses, because it is a derived READ CACHE of
     * `body` and nothing queries it by element: it is rebuilt from the body at any time. Every write of `body` goes
     * through `variantBodyColumns` (`db/posts/variantBody.ts`), which writes both, and `variantBodyWrites.test.ts`
     * fails on one that does not. NULL only on rows written before migration 0195: `backfillBodyFacets` fills them,
     * and reads scan those until it has.
     */
    bodyFacets: jsonb().$type<StoredTextFacet[]>(),
    /**
     * The full-text index over the rendition's body.
     *
     * GENERATED, so no write path can produce a row whose search vector
     * disagrees with its body. The configuration is the LITERAL `'english'`:
     * the one-argument `to_tsvector` reads
     * `default_text_search_config` at runtime and is therefore STABLE, which
     * Postgres refuses in a generated column.
     *
     * Its statistics target is 1000, not the default 100 (migration 0066 —
     * drizzle has no way to declare it): at 100 the planner estimated every
     * rare word at ~2,400 matches and walked the oldest search window for it.
     */
    searchVector: tsvector().generatedAlwaysAs(sql`to_tsvector('english', coalesce(body, ''))`),
  },
  (t) => [
    check(
      'post_content_variants_source_check',
      sql`${t.source} in (${sql.raw(inList(POST_VARIANT_SOURCES))})`,
    ),
    check('post_content_variants_position_check', sql`${t.position} >= 0`),
    unique('post_content_variants_post_id_position_key').on(t.postId, t.position),
    // At most one rendition per language per post. A tagless primary is exempt
    // (NULLs are distinct).
    uniqueIndex('post_content_variants_post_id_tag_key')
      .on(t.postId, t.tag)
      .where(sql`${t.tag} is not null`),
    index('post_content_variants_search_gin').using('gin', t.searchVector),
    // The posts search's time windows: intersected with the GIN index above as
    // a BitmapAnd, so a text match fetches only the renditions inside the
    // window (`services/search/postSearch.ts`, #1158). Built CONCURRENTLY in
    // production by `scripts/backfillVariantPostCreatedAt.ts`.
    index('post_content_variants_post_created_at_idx').on(t.postCreatedAt),
    // "Give me the primary body for these posts" — the hydration hot path.
    index('post_content_variants_primary_idx').on(t.postId).where(sql`${t.position} = 0`),
  ],
);

/**
 * `post_media` — the post's SHARED media set, in render order.
 *
 * The entry shape is documented in `@mention/shared-types` `MediaItem` and enforced
 * nowhere. These are the fields that are actually PERSISTED; `url`, `thumbUrl`,
 * `posterUrl`, `fullUrl` and `hlsUrl` on the DTO are resolved at read time by
 * `utils/mediaResolver.ts` and are deliberately absent here.
 */
export const postMedia = pgTable(
  'post_media',
  {
    id: generatedId(),
    postId: text()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    position: integer().notNull(),
    /**
     * The Oxy file id, OR a raw remote URL for federated media the cache has not
     * rewritten yet. Two id spaces in one column, which is what the application
     * stores and what `MediaMetadataService.isOxyFileId` discriminates.
     */
    mediaId: text().notNull(),
    type: text({ enum: MEDIA_TYPES }).notNull(),
    /** Author-written alt text (the Bluesky-style ALT badge). */
    alt: text(),
    width: integer(),
    height: integer(),
    durationSec: doublePrecision(),
    /** 64-bit: a film's original passes 2 GiB. */
    sizeBytes: bigint('byte_size', { mode: 'number' }),
    /**
     * The 32-bit column `byte_size` replaces: widening it in place would rewrite
     * the table under an exclusive lock. Read only as `byte_size`'s fallback for
     * rows `backfillMediaByteSize` has not copied yet; never written.
     */
    legacySizeBytes: integer('size_bytes'),
    orientation: text({ enum: MEDIA_ORIENTATIONS }),
    aspectRatio: doublePrecision(),
    mime: text(),
    /**
     * Whether the video has an audio track, from Oxy's probe (`hasAudio` in
     * `POST /assets/service/by-ids`). NULL until Oxy probed it; `false` makes
     * the video GIF-like (`isGifLikeMedia`), so no Videos lane recommends it.
     */
    hasAudio: boolean(),
    /**
     * When Oxy finished transcoding this video's adaptive HLS ladder.
     *
     * NULL means "no adaptive stream", and the DTO resolver reads it that way:
     * it emits `hlsUrl` only for a stamped row. The manifest URL is derivable
     * from the media id, so the resolver used to emit it unconditionally — and
     * because transcoding is asynchronous and swallows per-rendition failures,
     * for many videos it pointed at nothing. Every play of such a video paid a
     * 403, a player error and a fallback to the progressive original.
     *
     * Written by the reconciler from Oxy's own record, never inferred from the
     * media's shape: only Oxy knows whether the transcode finished.
     */
    hlsReadyAt: timestamptz(),
    /**
     * The ready time of the poster the video's owner chose on Oxy, NULL for the
     * automatic poster. The resolver adds it as the `revision` of `thumbUrl` and
     * `posterUrl`, so no cache keeps the previous poster. Written from Oxy's
     * answer (`posterRevision`), like `hls_ready_at`.
     */
    posterRevision: timestamptz(),
    /** The origin URL, kept when the media cache rewrote `media_id` to a file id. */
    remoteUrl: text(),
    cachedFromFederation: boolean(),
    /**
     * Why Oxy no longer serves this file (`MEDIA_WITHHELD_REASONS`), or NULL
     * while it does. A COPY of `oxy_file_states.withheld` for this media id,
     * kept so readers filter on the row they already hold:
     *
     *  - the file-event webhook (`services/media/oxyFiles/fileEvents.ts`) rewrites it
     *    on every row with this media id when a file starts or stops being
     *    withheld;
     *  - the `*_withheld_from_file_state` BEFORE INSERT trigger (migration
     *    0077) copies it onto every new row, so an edit — which deletes and
     *    re-inserts the whole media set — can never un-withhold an item, and a
     *    new post cannot show a file Oxy took down.
     *
     * The row itself stays: the post still uses the file (and keeps its Oxy
     * reference, which is how `file.unblocked` / `file.restored` reach Mention).
     * `resolveMediaItems` and the ActivityPub serializer drop withheld items.
     */
    withheld: text({ enum: MEDIA_WITHHELD_REASONS }),
    /**
     * A copy of `posts.created_at`, for the same single reason its twin on
     * `post_authorships` exists: an index cannot span two tables.
     *
     * The global Videos feed asks "video media matching these filters, newest
     * first". The filters live HERE and the timestamp lives on `posts`, so with
     * no shared column the planner walks a chronological index over `posts` and
     * probes this table once per candidate — measured on 275k posts (39,285 of
     * them video), page of 60 with a full 1,000-id seen set: 7,494 posts probed
     * and 32,459 buffers to return 60 rows. Carrying the timestamp here lets
     * `post_media_video_chrono_idx` answer the whole question, and the join to
     * `posts` becomes a primary-key lookup per row: 398 media rows walked, 1,995
     * buffers.
     *
     * WHY A COPY IS SAFE, which is not a general licence. `posts.created_at` is
     * written once by an insert default and never updated — 35 `update(posts)`
     * sites and not one of them sets it — so there is no update path for a copy
     * to miss. `insertChildRows` reads the value back out of `posts` in the same
     * statement rather than accepting one from the caller, so a caller cannot
     * pass a value that disagrees, and `mediaChronoSync.test.ts` asserts the
     * agreement rather than trusting it.
     *
     * NULLABLE, deliberately, and the ordering is what makes that safe: the scan
     * JOINS on `post_id` and only ORDERS on this column, so a NULL cannot drop a
     * row from the feed — under `DESC NULLS LAST` it sorts last, which surfaces
     * as a video at the bottom of the lane rather than as a missing one. See
     * `drizzle/0029_the_videos_lane_walks_its_own_index.sql` for the deploy
     * window that can produce one, and how it is repaired.
     */
    postCreatedAt: timestamptz(),
  },
  (t) => [
    check('post_media_type_check', sql`${t.type} in (${sql.raw(inList(MEDIA_TYPES))})`),
    check(
      'post_media_orientation_check',
      sql`${t.orientation} is null or ${t.orientation} in (${sql.raw(inList(MEDIA_ORIENTATIONS))})`,
    ),
    // A numeric dimension must be positive.
    check(
      'post_media_positive_dimensions_check',
      sql`(${t.width} is null or ${t.width} > 0)
        and (${t.height} is null or ${t.height} > 0)
        and (${t.durationSec} is null or ${t.durationSec} > 0)
        and (${t.legacySizeBytes} is null or ${t.legacySizeBytes} > 0)
        and (${t.aspectRatio} is null or ${t.aspectRatio} > 0)`,
    ),
    check('post_media_byte_size_check', sql`${t.sizeBytes} is null or ${t.sizeBytes} > 0`),
    check('post_media_position_check', sql`${t.position} >= 0`),
    check(
      'post_media_withheld_check',
      sql`${t.withheld} is null or ${t.withheld} in (${sql.raw(inList(MEDIA_WITHHELD_REASONS))})`,
    ),
    unique('post_media_post_id_position_key').on(t.postId, t.position),
    // The videos feed's `$elemMatch` on (type, orientation, durationSec) plus a
    // width/height floor. Leading with `type` because every such query fixes it.
    index('post_media_video_idx').on(t.type, t.orientation, t.durationSec),
    /**
     * The global Videos lane's whole question in one index: video media of this
     * orientation, newest first.
     *
     * The keys are the two the lane fixes (`type`, `orientation`) followed by the
     * order it pages on. `duration_sec` is deliberately NOT a key: the lane's
     * duration term is `>= min OR IS NULL`, a range with a null arm, so it cannot
     * narrow a btree prefix and would only push `post_created_at` out of the
     * ordered position that makes the scan stop at the page. It stays a filter
     * over the rows this index already returns in order.
     *
     * `DESC NULLS LAST` on both trailing keys, spelled out, because drizzle emits
     * `.desc()` in DDL as `DESC NULLS LAST` while a query's `desc()` means
     * `DESC NULLS FIRST` — an index that disagrees on NULLS placement exists,
     * looks right, and is silently unusable for the order the code asks for.
     */
    index('post_media_video_chrono_idx').on(
      t.type,
      t.orientation,
      t.postCreatedAt.desc(),
      t.postId.desc(),
    ),
    // "Which posts use this file": the federated-media deletion check and the
    // file-event webhook's withholding rewrite (`services/media/oxyFiles/`).
    index('post_media_media_id_idx').on(t.mediaId),
    // The hourly video metadata repair (`scripts/lib/reconcileVideoMetadata.ts`)
    // pages video files in media_id order. Through `post_media_media_id_idx` each
    // 100-video page also walked every image row in between: 1,339 blocks and
    // 54 ms on production (2026-11-29), about 2.5M block reads an hour. Through
    // this one it is an index-only scan: 88 blocks, 0.84 ms. Partial: about 12%
    // of the rows are video.
    index('post_media_video_media_id_idx').on(t.mediaId).where(sql`${t.type} = 'video'`),
  ],
);

/**
 * `post_variant_media` — a language variant's media OVERRIDE (a different
 * infographic per language). Absent means the variant shows the shared set.
 *
 * Mutually exclusive with `post_variant_alt_texts` by application rule
 * (`validateAuthorVariants`): a replaced set carries its own alt text.
 */
export const postVariantMedia = pgTable(
  'post_variant_media',
  {
    id: generatedId(),
    variantId: text()
      .notNull()
      .references(() => postContentVariants.id, { onDelete: 'cascade' }),
    position: integer().notNull(),
    mediaId: text().notNull(),
    type: text({ enum: MEDIA_TYPES }).notNull(),
    alt: text(),
    width: integer(),
    height: integer(),
    durationSec: doublePrecision(),
    /** 64-bit: a film's original passes 2 GiB. */
    sizeBytes: bigint('byte_size', { mode: 'number' }),
    /**
     * The 32-bit column `byte_size` replaces: widening it in place would rewrite
     * the table under an exclusive lock. Read only as `byte_size`'s fallback for
     * rows `backfillMediaByteSize` has not copied yet; never written.
     */
    legacySizeBytes: integer('size_bytes'),
    orientation: text({ enum: MEDIA_ORIENTATIONS }),
    aspectRatio: doublePrecision(),
    mime: text(),
    /** Same contract as `post_media.has_audio` — see the doc there. */
    hasAudio: boolean(),
    /** Same contract as `post_media.hls_ready_at` — see the doc there. */
    hlsReadyAt: timestamptz(),
    /** Same contract as `post_media.poster_revision` — see the doc there. */
    posterRevision: timestamptz(),
    remoteUrl: text(),
    cachedFromFederation: boolean(),
    /** Same contract as `post_media.withheld` — see the doc there. */
    withheld: text({ enum: MEDIA_WITHHELD_REASONS }),
  },
  (t) => [
    check('post_variant_media_type_check', sql`${t.type} in (${sql.raw(inList(MEDIA_TYPES))})`),
    check(
      'post_variant_media_orientation_check',
      sql`${t.orientation} is null or ${t.orientation} in (${sql.raw(inList(MEDIA_ORIENTATIONS))})`,
    ),
    check(
      'post_variant_media_positive_dimensions_check',
      sql`(${t.width} is null or ${t.width} > 0)
        and (${t.height} is null or ${t.height} > 0)
        and (${t.durationSec} is null or ${t.durationSec} > 0)
        and (${t.legacySizeBytes} is null or ${t.legacySizeBytes} > 0)
        and (${t.aspectRatio} is null or ${t.aspectRatio} > 0)`,
    ),
    check('post_variant_media_byte_size_check', sql`${t.sizeBytes} is null or ${t.sizeBytes} > 0`),
    check('post_variant_media_position_check', sql`${t.position} >= 0`),
    check(
      'post_variant_media_withheld_check',
      sql`${t.withheld} is null or ${t.withheld} in (${sql.raw(inList(MEDIA_WITHHELD_REASONS))})`,
    ),
    unique('post_variant_media_variant_id_position_key').on(t.variantId, t.position),
    // The federated-media deletion drain's reference check ("does any variant
    // still use this file?"), run under per-file advisory locks — without it, a
    // scan of the table while those locks are held. Not partial: a reference
    // counts whatever flag the row carries.
    index('post_variant_media_media_id_idx').on(t.mediaId),
  ],
);

/**
 * `post_variant_alt_texts` — localized alt text for the SHARED media set,
 * keyed by media id.
 *
 * The wire shape is a `Record<mediaId, string>` —
 * a MAP with a known key and value type, so it becomes a child table —
 * jsonb would make "does this media item have localized alt in language X"
 * unanswerable by an index.
 */
export const postVariantAltTexts = pgTable(
  'post_variant_alt_texts',
  {
    id: generatedId(),
    variantId: text()
      .notNull()
      .references(() => postContentVariants.id, { onDelete: 'cascade' }),
    /** The `post_media.media_id` this describes. */
    mediaId: text().notNull(),
    description: text().notNull(),
  },
  (t) => [unique('post_variant_alt_texts_variant_id_media_id_key').on(t.variantId, t.mediaId)],
);

/**
 * `post_attachments` — the ordered attachment descriptors.
 *
 * A thin pointer list: `media` entries carry an id and a media type, the rest
 * are markers that a poll/article/event/room/podcast exists on the post (the
 * data itself is in the `content_*` columns or an owning table).
 */
export const postAttachments = pgTable(
  'post_attachments',
  {
    id: generatedId(),
    postId: text()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    position: integer().notNull(),
    type: text({ enum: POST_ATTACHMENT_TYPES }).notNull(),
    /** Media id, or the SDK-formatted stable reference for commerce. */
    attachmentId: text(),
    mediaType: text({ enum: MEDIA_TYPES }),
  },
  (t) => [
    check(
      'post_attachments_type_check',
      sql`${t.type} in (${sql.raw(inList(POST_ATTACHMENT_TYPES))})`,
    ),
    check(
      'post_attachments_media_type_check',
      sql`${t.mediaType} is null or ${t.mediaType} in (${sql.raw(inList(MEDIA_TYPES))})`,
    ),
    // `id`/`mediaType` are required only when `type === 'media'` — a CHECK
    // rather than a validator function.
    check(
      'post_attachments_media_fields_check',
      sql`${t.type} <> 'media' or (${t.attachmentId} is not null and ${t.mediaType} is not null)`,
    ),
    check('post_attachments_position_check', sql`${t.position} >= 0`),
    unique('post_attachments_post_id_position_key').on(t.postId, t.position),
  ],
);

/**
 * `post_link_previews` — the link cards a FEDERATED post arrived with (an
 * ActivityPub FEP-8967 preview, a Bluesky external embed), in order: the text of
 * the card the author's server rendered for a link the post carries. Written by
 * the federated ingest only (`connectors/shared/linkPreviews.ts`).
 *
 * A fallback, never the source: hydration shows one only while Clarity has no
 * document for that link, and only on this post. Keyed by post, not by URL, so
 * one server's card for a link never reaches anyone else's post that carries it.
 * No image column on purpose — a remote image URL would send every reader's
 * request to a host the author chose.
 */
export const postLinkPreviews = pgTable(
  'post_link_previews',
  {
    id: generatedId(),
    postId: text()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    position: integer().notNull(),
    url: text().notNull(),
    title: text(),
    description: text(),
    /**
     * The same card as stored in Clarity (`POST /v1/documents/observations`), which every Oxy app reads link
     * information from: the reference that replaces `title` and `description` once reads move there. Written beside
     * them while both are kept (dual write), NULL until Clarity has answered for this card (`backfillClarityObservations`
     * fills the older rows). Read only by id, so the card stays this post's, as here.
     */
    clarityObservationId: text(),
  },
  (t) => [
    check('post_link_previews_position_check', sql`${t.position} >= 0`),
    check(
      'post_link_previews_card_check',
      sql`${t.title} is not null or ${t.description} is not null`,
    ),
    unique('post_link_previews_post_id_position_key').on(t.postId, t.position),
  ],
);

/**
 * `clarity_observation_deletions` — the Clarity observations (a federated card stored there, `post_link_previews`'
 * `clarity_observation_id`) that Mention no longer holds and Clarity must forget: written in the SAME transaction that
 * removes the card, when its post is deleted (`deletePostRows`, the only DELETE on `posts`, account erasure included)
 * or its card is replaced by an edit (`replacePostLinkPreviews`), and drained by `ClarityObservationDeletionJob`,
 * which calls Clarity's `DELETE /v1/documents/observations/:id` (safe to repeat) and removes the row once it answered.
 * A failed call stays queued and is tried again, `attempts` counting the tries.
 */
export const clarityObservationDeletions = pgTable('clarity_observation_deletions', {
  observationId: text().primaryKey(),
  queuedAt: timestamptz().notNull().defaultNow(),
  attempts: integer().notNull().default(0),
});

/** `post_sources` — external sources cited in the post, in author order. */
export const postSources = pgTable(
  'post_sources',
  {
    id: generatedId(),
    postId: text()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    position: integer().notNull(),
    url: text().notNull(),
    title: text(),
  },
  (t) => [
    check('post_sources_position_check', sql`${t.position} >= 0`),
    unique('post_sources_post_id_position_key').on(t.postId, t.position),
  ],
);

/**
 * `post_source_keys` — the network-level identity of a post that can reach
 * Mention by more than one road: its upstream post key (`x:<tweet id>`,
 * `instagram:<shortcode>`, `bluesky:<at-uri>`; `connectors/shared/upstreamPostKey.ts`),
 * written by every transport whose object id names it. The UNIQUE key makes the
 * second arrival collide instead of duplicating the post, whichever road it
 * took; it is written in the same transaction as the post, so the collision
 * rolls the whole post back.
 *
 * A row is either FILLED (`post_id` set: this post IS that source) or a CLAIM
 * (`post_id` NULL, `claimed_until` + `claim_token` set): the Graph import claims
 * a key BEFORE it downloads and re-hosts the media, so a bridge push racing it
 * collides on the claim instead of both roads uploading and one upload being
 * orphaned. The claimant fills its own claim when it inserts the post; a claim
 * past `claimed_until` belongs to a dead worker and anyone may take the key.
 * `post_source_keys_claim_shape_check` keeps the two shapes apart.
 *
 * A child table rather than a `posts` column on purpose: adding the column and
 * its unique index to `posts` would hold ACCESS EXCLUSIVE on `posts` for the
 * whole index build inside the transactional migrator — blocking every read.
 * A new table takes no such lock, and it only ever holds the posts that have a
 * second road (a tiny fraction), so it stays small.
 */
export const postSourceKeys = pgTable(
  'post_source_keys',
  {
    id: generatedId(),
    /** The upstream post key. Case-sensitive: Instagram shortcodes are. */
    sourceKey: text().notNull().unique('post_source_keys_source_key_key'),
    /** The post that IS this source; NULL while the key is only claimed. */
    postId: text()
      .unique('post_source_keys_post_id_key')
      .references(() => posts.id, { onDelete: 'cascade' }),
    /** A claim's expiry. NULL once filled. */
    claimedUntil: timestamptz(),
    /** Who holds the claim — only its holder may fill it before it expires. */
    claimToken: text(),
    /**
     * When a sync first found this post MISSING from the source's listing. A
     * deletion is irreversible, so one observation only marks it; the post is
     * removed when the NEXT sync still does not list it, and the mark is
     * cleared if it reappears.
     */
    missingSince: timestamptz(),
    createdAt: createdAt(),
  },
  (t) => [
    check(
      'post_source_keys_claim_shape_check',
      sql`(${t.postId} is not null and ${t.claimedUntil} is null and ${t.claimToken} is null)
        or (${t.postId} is null and ${t.claimedUntil} is not null and ${t.claimToken} is not null)`,
    ),
  ],
);

/** What one transport's copy of an upstream post said — see `postTransportCopies`. */
export interface TransportCopyFacts {
  /** 0: the network's own protocol or API (native atproto, Graph); 1: a bridge. */
  rank: 0 | 1;
  publishedAt?: string;
  url?: string;
  inReplyTo?: string;
  /** The LOCAL post the copy quotes. */
  quoteOf?: string;
  /** The LOCAL post the copy replies to, and that post's thread. */
  replyTo?: { parentPostId: string; threadId: string };
  /** The primary body as the transport delivered it. */
  text: string;
  media: Array<{ type: string; alt?: string }>;
  language?: string;
  sensitive: boolean;
  spoilerText?: string;
}

/**
 * `post_transport_copies` — every transport copy that asserts one upstream post.
 *
 * A post held under an upstream key (`post_source_keys`) can be delivered by
 * several transports — bird.makeup under two handle spellings, a Bluesky post
 * natively and through Bridgy Fed, an Instagram post through kilogram.makeup and
 * the Graph API. The post is ONE row whose fields are merged from every copy
 * (`connectors/shared/transportCopies.ts`); this table keeps what each copy
 * said, so the merge is recomputed from all of them in a fixed order whatever
 * order they arrived in, an edit from any one of them re-merges, and a Delete
 * from one transport removes only its copy while another still asserts the post.
 *
 * Written only once a SECOND copy arrives: until then the post row is exactly
 * its one copy. `object_uri` is the copy's own object id.
 */
export const postTransportCopies = pgTable(
  'post_transport_copies',
  {
    objectUri: text().primaryKey(),
    postId: text()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    /** The transport actor that delivered the copy; only it may edit or delete the copy. */
    actorUri: text().notNull(),
    facts: jsonb().$type<TransportCopyFacts>().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('post_transport_copies_post_id_idx').on(t.postId)],
);

/**
 * `post_mentions` — the resolved @mention allowlist.
 *
 * The post's `mentions` are Oxy user ids, queried
 * by element for the mentions feed and for notification fan-out. An id array is
 * a junction table by the contract; it also gets the per-user index a `text[]`
 * could only approximate with GIN.
 */
export const postMentions = pgTable(
  'post_mentions',
  {
    id: generatedId(),
    postId: text()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    /** An Oxy account id — no foreign key. */
    oxyUserId: text().notNull(),
  },
  (t) => [
    unique('post_mentions_post_id_oxy_user_id_key').on(t.postId, t.oxyUserId),
    // "Posts that mention me", newest first — the mentions surface.
    index('post_mentions_oxy_user_id_idx').on(t.oxyUserId),
  ],
);

/**
 * `post_recipients` — who a `direct` post (a private mention) is addressed to.
 *
 * The read ACL for a direct post: its author and these Oxy accounts, nobody
 * else (`PostHydrationService`). For a federated note they are its `to`/`cc`
 * actors, resolved to Oxy users the way its mentions are; for a native post,
 * the people it mentions; for a reply, also everyone in the parent's
 * conversation. The author is never a row. Written once with the post.
 */
export const postRecipients = pgTable(
  'post_recipients',
  {
    postId: text()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    /** An Oxy account id — no foreign key. */
    oxyUserId: text().notNull(),
  },
  (t) => [
    primaryKey({ name: 'post_recipients_pkey', columns: [t.postId, t.oxyUserId] }),
    // "Private mentions addressed to me" — the conversations surface.
    index('post_recipients_oxy_user_id_idx').on(t.oxyUserId),
  ],
);

/**
 * `post_hashtags` — one row per (public post, hashtag), newest first per tag.
 *
 * A hashtag page asks for the newest public posts carrying ONE tag.
 * `posts.hashtags` can only answer that through its GIN index, which finds every
 * post with the tag but cannot order them: a common tag walked the public
 * chronological index filtering `hashtags @>` (18k rows read for 21 kept,
 * 1.1 s cold), and a less common one fetched every match's heap page and
 * sorted (1k pages, 0.7 s cold; production, 2026-10-15). With
 * `post_hashtags_tag_recent_idx` a page is one index range of its own length.
 *
 * MAINTAINED ON WRITE by the `posts_hashtags_*` triggers (migration 0071): the
 * statement that publishes, hides, collapses, re-tags or re-dates a post
 * rewrites that post's rows here, in the same transaction, and
 * `ON DELETE CASCADE` removes them with the post. Rows exist only while the post
 * is public, published and not a collapsed crosspost variant — the hashtag
 * page's own filter. Posts written before the triggers existed are copied by
 * `scripts/backfillPostHashtags.ts`.
 */
export const postHashtags = pgTable(
  'post_hashtags',
  {
    postId: text()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    /** One element of `posts.hashtags`, exactly as stored. */
    tag: text().notNull(),
    /** The post's `created_at`, so the page orders without visiting `posts`. */
    createdAt: timestamptz().notNull(),
  },
  (t) => [
    primaryKey({ name: 'post_hashtags_pkey', columns: [t.postId, t.tag] }),
    index('post_hashtags_tag_recent_idx').on(t.tag, t.createdAt.desc(), t.postId.desc()),
  ],
);

/**
 * `post_classification_topic_refs` — the RESOLVED form of
 * `postClassification.topics`.
 *
 * Carries the slug plus the Topic-registry id when the name resolved. The
 * registry lives in Oxy, so `topic_id` is a cross-service id with no foreign
 * key; the slug-only list stays on `posts.classification_topics` because
 * candidate fetching matches it as a set.
 */
export const postClassificationTopicRefs = pgTable(
  'post_classification_topic_refs',
  {
    id: generatedId(),
    postId: text()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    /** The canonical lowercase topic slug. */
    name: text().notNull(),
    /** The Oxy Topic-registry id, when the slug resolved to one. */
    topicId: text(),
    relevance: integer(),
    type: text({ enum: CLASSIFICATION_TOPIC_REF_TYPES }),
  },
  (t) => [
    check(
      'post_classification_topic_refs_type_check',
      sql`${t.type} is null or ${t.type} in (${sql.raw(inList(CLASSIFICATION_TOPIC_REF_TYPES))})`,
    ),
    check(
      'post_classification_topic_refs_relevance_check',
      sql`${t.relevance} is null or ${t.relevance} between ${sql.raw(String(TOPIC_RELEVANCE_MIN))} and ${sql.raw(String(TOPIC_RELEVANCE_MAX))}`,
    ),
    unique('post_classification_topic_refs_post_id_name_key').on(t.postId, t.name),
    // The canonical topic-page lookup (`postClassification.topicRefs.name`).
    index('post_classification_topic_refs_name_idx').on(t.name),
    index('post_classification_topic_refs_topic_id_idx')
      .on(t.topicId)
      .where(sql`${t.topicId} is not null`),
  ],
);

/**
 * How many repliers the projection keeps per post.
 *
 * Lives next to the table it constrains and is the ONE declaration of the cap:
 * `PostRecentReplierService` enforces it on write and honours it on read. A
 * CHECK cannot count sibling rows, so this is application-enforced by necessity
 * rather than by preference — which is exactly why it must not exist twice.
 */
export const POST_RECENT_REPLIER_LIMIT = 3;

/**
 * `post_recent_repliers` — the ≤3 most recent distinct repliers, per post.
 *
 * One ROW per (post, replier), with the cap enforced by the writer rather than
 * an ordered array spliced in place.
 */
export const postRecentRepliers = pgTable(
  'post_recent_repliers',
  {
    id: generatedId(),
    postId: text()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    /** An Oxy account id — no foreign key. */
    oxyUserId: text().notNull(),
    repliedAt: timestamptz().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('post_recent_repliers_post_id_oxy_user_id_key').on(t.postId, t.oxyUserId),
    // The read is always "this post's repliers, newest first".
    index('post_recent_repliers_post_idx').on(t.postId, t.repliedAt.desc()),
    // Account erasure removes the account from other people's reply strips
    // (`erasureSteps` eraseRecentRepliers, `eq(postRecentRepliers.oxyUserId, id)`).
    // Without this each page of that walk was a sequential scan of 2.6M rows,
    // ~10 s (production, 2026-11-30).
    index('post_recent_repliers_oxy_user_id_idx').on(t.oxyUserId),
  ],
);

/**
 * `post_corrections` — the PUBLIC record of how a channel post's body has
 * changed since it was published.
 *
 * A channel is a publication, and a publication corrects in the open. Its posts
 * are editable for their whole life (the 30-minute window personal posts carry
 * does not apply — see `updatePost`), and this table is the price of that: every
 * correction leaves a row saying what the post said BEFORE it, so a reader can
 * see that it changed and read the version they were shown.
 *
 * ## One row per correction, holding the body it SUPERSEDED
 *
 * `previous_text` is the primary rendition as it read immediately before this
 * correction, so revision 1 holds the post AS PUBLISHED and the live post is the
 * newest version. The full history is therefore
 * `[revision 1, revision 2, …, the post itself]` and nothing needs to duplicate
 * the current body here.
 *
 * ## `corrected_by_oxy_user_id` is stored and NEVER served
 *
 * A channel's writer is disclosed only when the channel sets
 * `UserSettings.channel.signPosts`, which is why `posts.written_by_oxy_user_id`
 * is absent from the post DTO. A correction is made by exactly such a writer, so
 * shipping it here would route around that setting and end the anonymity of every
 * channel that did not opt in — the same reasoning, one table over. It exists for
 * operator audit and stays server-side; see `listPostCorrections`, which does not
 * select it.
 *
 * ## Retention
 *
 * Bounded per post by `MAX_RETAINED_POST_CORRECTIONS`, oldest-superseded-first,
 * with revision 1 exempt — the version as published is the one a correction trail
 * exists to preserve. `posts.correction_count` counts corrections MADE, so the
 * cap can never make a publication look like it rewrote itself less often than it
 * did; only the intermediate bodies become unreadable, and the gap in `revision`
 * says exactly where.
 *
 * Append-only: a row records that something happened at a moment, so it carries
 * `created_at` alone (the CONVENTIONS contract for an append-only table) and that
 * timestamp IS when the correction was made.
 */
export const postCorrections = pgTable(
  'post_corrections',
  {
    id: generatedId(),
    postId: text()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    /**
     * 1-based, in the order the corrections happened. NOT a row count: retention
     * deletes intermediate rows and never renumbers, so a gap is a dropped body
     * rather than a miscount.
     */
    revision: integer().notNull(),
    /** The primary rendition as it read BEFORE this correction. */
    previousText: text().notNull(),
    /**
     * The human who made the correction — an Oxy account id, no foreign key.
     * Stored for audit, never served; see the module docblock.
     */
    correctedByOxyUserId: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    check('post_corrections_revision_check', sql`${t.revision} >= 1`),
    // One row per revision of a post, and the only read this table serves —
    // "this post's trail, in order" — is a leading-prefix scan of it. A separate
    // index on `post_id` would be redundant with it.
    unique('post_corrections_post_id_revision_key').on(t.postId, t.revision),
  ],
);
