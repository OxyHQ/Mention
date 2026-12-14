/**
 * The engagement relationships: `likes`, `bookmarks` (and the viewer's
 * `bookmark_folders`), `post_subscriptions`, `pokes`, `mutes`, `mute_words`,
 * `entity_follows`; and `post_origin_engagement`, the totals an imported post's
 * own network reports.
 *
 * Every one of these is a (user, thing) edge with a compound unique key. The
 * interesting parts are
 * the ON DELETE choices, which follow `deletePost`'s own best-effort cascade
 * (`controllers/posts.controller.ts:1741-1747`) — likes and bookmarks are
 * deleted with their post today, so they CASCADE.
 */

import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  smallint,
  text,
  unique,
} from 'drizzle-orm/pg-core';
import { createdAt, generatedId, inList, numericInList, timestamptz, updatedAt } from '@oxy.so/db';
import { posts } from './posts';

/**
 * `Like.value`: `1`, a like. `-1` is a downvote stored before Mention retired
 * them; nothing writes one any more (`PostEngagementCommandService`).
 */
export const LIKE_VALUES = [1, -1] as const;

/** `post_origin_engagement.source`: the network an imported post's totals are read from. */
export const POST_ORIGIN_SOURCES = ['atproto', 'activitypub', 'x'] as const;

export type PostOriginSource = (typeof POST_ORIGIN_SOURCES)[number];

/**
 * `likes.provenance`: where a vote was made. NULL is the other value, "made on
 * Mention"; see the column.
 */
export const LIKE_PROVENANCES = ['origin'] as const;

/** The entity kinds a follow row may name. This declaration is the authority. */
export const ENTITY_FOLLOW_TYPES = ['hashtag', 'list'] as const;

/** `MuteWord.targets` element. */
export const MUTE_WORD_TARGETS = ['content', 'tag'] as const;

/** `MuteWord.actorTarget`. */
export const MUTE_WORD_ACTOR_TARGETS = ['all', 'exclude-following'] as const;

/** The longest bookmark-folder name; `BookmarkFolderService` trims and checks it first. */
export const BOOKMARK_FOLDER_NAME_MAX_LENGTH = 100;

/** `MuteWord.value` length ceiling. */
const MUTE_WORD_MAX_LENGTH = 100;

/**
 * `likes` — a like (`value: 1`) on a post. A row with `value: -1` is a downvote
 * stored before Mention retired them: never written, counted or shown, and
 * excluded by every read that wants likes (`value = 1`).
 */
export const likes = pgTable(
  'likes',
  {
    id: generatedId(),
    /** An Oxy account id — no foreign key. */
    userId: text().notNull(),
    postId: text()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    value: integer().notNull().default(1),
    /**
     * Monotonic relationship revision, the input to the deterministic outbox id.
     * The model says `min: 1, default: 1`, with legacy rows starting at zero — so the
     * CHECK is `>= 0`, not `>= 1`, and the code's own comment says why ("Legacy
     * rows start at zero and receive revision 1 on their next transition").
     */
    revision: integer().notNull().default(1),
    /**
     * The feed descriptor the like happened on (`videos`, `for_you`,
     * `author|<id>`). Surface-aware recommendation attribution. Absent on legacy
     * rows and on likes with no surface context.
     */
    source: text(),
    /**
     * Where the vote was made: NULL on Mention, `'origin'` when it mirrors one
     * made on another network (an inbound ActivityPub `Like`, a Bluesky like
     * read or streamed). `PostEngagementCommandService` is the one writer, and a
     * vote changed on Mention becomes NULL.
     *
     * Rows written before migration 0151 are NULL whatever made them, mirrored
     * ones included: nothing backfills them in the migration, so whoever counts
     * a post's NULL rows as made on Mention marks its mirrored ones first
     * (`db/posts/originEngagementRepository.ts`).
     */
    provenance: text({ enum: LIKE_PROVENANCES }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // Rendered FROM `LIKE_VALUES` rather than restating it. The tuple existed
    // beside a CHECK that spelled the same two numbers out independently, so
    // nothing referenced it and neither side would have noticed the other
    // changing; the backfill's numeric audit now reads it, which turns that
    // latent drift into a live one. `numericInList` emits `1, -1`, byte-identical
    // to the applied DDL, so this is not a migration.
    check('likes_value_check', sql`${t.value} in (${sql.raw(numericInList(LIKE_VALUES))})`),
    check('likes_revision_check', sql`${t.revision} >= 0`),
    // NULL passes. Added NOT VALID by 0151 and validated by 0152.
    check('likes_provenance_check', sql`${t.provenance} in (${sql.raw(inList(LIKE_PROVENANCES))})`),
    unique('likes_user_id_post_id_key').on(t.userId, t.postId),
    // Counting/listing likes BY POST — the likes-list endpoint and engagement
    // reconciliation. The compound above cannot serve it (wrong leading field).
    index('likes_post_id_idx').on(t.postId),
    // `friendsEngaged` scans "likes by these users in this window".
    index('likes_user_id_created_at_idx').on(t.userId, t.createdAt.desc()),
  ],
);

/**
 * `post_origin_engagement`: what an imported post's own network says its
 * engagement is, kept apart from `posts.stats_*` (which count only what Mention
 * holds) and combined with it at read time, in ONE place:
 * `services/engagement/displayedEngagement.ts`.
 *
 * At most one row per post, created by whoever reads the origin. A post with no
 * row shows its stored counters.
 *
 * ## Columns
 *
 *  - `likes` / `reposts` / `replies` / `quotes`: the origin's totals. NULL is
 *    "unknown" (the network does not publish it, or no read has returned it),
 *    which is not zero.
 *  - `included_likes` / `included_reposts`: how many of the likes and reposts
 *    MADE ON MENTION the totals above already count, as of `observed_at`. Only a
 *    network Mention sends them to can include any (ActivityPub); for Bluesky and
 *    X it stays 0. A like mirrored FROM the origin is never counted here: it is
 *    part of the origin's total, which is why it must not be subtracted. Written
 *    only together with the totals it describes, except that withdrawing a
 *    mirrored like here adds one (`releaseMirroredLike`).
 *  - `local_likes`: how many of the post's `likes` rows are likes made on
 *    Mention (`provenance` NULL) NOW. Whoever creates the row counts them;
 *    afterwards `PostEngagementCommandService` and
 *    `accountRelationshipRemoval` move it in the transaction that moves the row
 *    (`db/posts/originEngagementRepository.ts` states the locking). Reposts need
 *    no such column: `stats_reposts_count - stats_federated_reposts_count`.
 *  - `observed_at`: when the stored totals were read from the origin. A read that
 *    returns the same totals writes nothing, so it is not the last time the
 *    origin was asked.
 *  - `miss_count`: consecutive reads that did not find the post there, counted
 *    up to `MAX_MISS_COUNT` (`db/posts/originEngagementRepository.ts`).
 *
 * ## Why it is a table of its own, with no secondary index
 *
 * Refreshes and local likes update these rows often. With the primary key as the
 * only index every update of the other columns can be HOT (one heap tuple, no
 * index entry), and `fillfactor = 80` (set in the migration, which drizzle cannot
 * declare) keeps room on the page for the next version. A secondary index on a
 * column that moves, `observed_at` included, would end that. Nothing here is
 * copied to `posts`, which gets no index or trigger for it.
 */
export const postOriginEngagement = pgTable(
  'post_origin_engagement',
  {
    postId: text()
      .primaryKey()
      .references(() => posts.id, { onDelete: 'cascade' }),
    source: text({ enum: POST_ORIGIN_SOURCES }).notNull(),
    likes: integer(),
    reposts: integer(),
    replies: integer(),
    quotes: integer(),
    includedLikes: integer().notNull().default(0),
    includedReposts: integer().notNull().default(0),
    localLikes: integer().notNull().default(0),
    observedAt: timestamptz().notNull(),
    missCount: smallint().notNull().default(0),
  },
  (t) => [
    check(
      'post_origin_engagement_source_check',
      sql`${t.source} in (${sql.raw(inList(POST_ORIGIN_SOURCES))})`,
    ),
    // A NULL (unknown) total passes; a negative number anywhere does not.
    check(
      'post_origin_engagement_counts_check',
      sql`${t.likes} >= 0 and ${t.reposts} >= 0 and ${t.replies} >= 0 and ${t.quotes} >= 0 and ${t.includedLikes} >= 0 and ${t.includedReposts} >= 0 and ${t.localLikes} >= 0 and ${t.missCount} >= 0`,
    ),
  ],
);

/** `bookmarks` — a user saved a post, optionally into a named folder. */
/**
 * `bookmark_folders` — the folders a viewer files saved posts into.
 *
 * A folder used to exist only as a value on `bookmarks.folder`, so the list of
 * folders was "the distinct values over my bookmarks" — and a folder with no
 * bookmark in it could not exist at all. The Saved screen let a viewer create
 * one anyway, held it in memory, and lost it on reload (OxyHQ/Mention#1124).
 * The folder is its own row now, and the list reads only this table.
 *
 * The name IS the folder's identity for its owner (`bookmarks.folder` names it),
 * hence the unique (owner, name) pair the bookmark foreign key targets.
 */
export const bookmarkFolders = pgTable(
  'bookmark_folders',
  {
    id: generatedId(),
    /** An Oxy account id — no foreign key. */
    userId: text().notNull(),
    name: text().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('bookmark_folders_user_id_name_key').on(t.userId, t.name),
    check(
      'bookmark_folders_name_check',
      sql`${t.name} = btrim(${t.name}) and length(${t.name}) between 1 and ${sql.raw(String(BOOKMARK_FOLDER_NAME_MAX_LENGTH))}`,
    ),
  ],
);

export const bookmarks = pgTable(
  'bookmarks',
  {
    id: generatedId(),
    /** An Oxy account id — no foreign key. */
    userId: text().notNull(),
    postId: text()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    /**
     * NULL means the default (unfiled) folder, and it must stay NULL rather than `''` — an empty string is
     * a VALUE, so it would become a folder literally named "".
     *
     * A non-NULL value must name one of the owner's `bookmark_folders` — the
     * composite foreign key below — so a bookmark can never sit in a folder the
     * folder list does not know about. `RESTRICT` on delete: a folder that
     * still holds bookmarks is not deleted out from under them; the account
     * erasure removes bookmarks (phase `engagement`) before folders (`account`).
     */
    folder: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('bookmarks_user_id_post_id_key').on(t.userId, t.postId),
    index('bookmarks_user_id_created_at_idx').on(t.userId, t.createdAt.desc()),
    // The saves-count reconciliation groups by post.
    index('bookmarks_post_id_idx').on(t.postId),
    // The folder list (`Bookmark.distinct('folder', { userId, folder: {$ne:null} })`).
    index('bookmarks_user_id_folder_idx')
      .on(t.userId, t.folder)
      .where(sql`${t.folder} is not null`),
    foreignKey({
      name: 'bookmarks_folder_fkey',
      columns: [t.userId, t.folder],
      foreignColumns: [bookmarkFolders.userId, bookmarkFolders.name],
    }).onDelete('restrict'),
  ],
);

/**
 * `post_subscriptions` — notify me about this AUTHOR's new posts.
 *
 * NOTE for the query phase: `deletePost` calls
 * `PostSubscription.deleteMany({ postId })`, but this model has no `postId`
 * field at all — it is `(subscriberId, authorId)`. That call has always matched
 * zero documents. It is dead code, not a relation, and must NOT be ported into
 * a cascade.
 */
export const postSubscriptions = pgTable(
  'post_subscriptions',
  {
    id: generatedId(),
    /** Oxy account ids — no foreign keys. */
    subscriberId: text().notNull(),
    authorId: text().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('post_subscriptions_subscriber_id_author_id_key').on(t.subscriberId, t.authorId),
    // "Who subscribed to this author" — the notification fan-out direction.
    index('post_subscriptions_author_id_idx').on(t.authorId),
  ],
);

/** `pokes` — one active poke per ordered user pair. */
export const pokes = pgTable(
  'pokes',
  {
    id: generatedId(),
    /** Oxy account ids — no foreign keys. */
    pokerId: text().notNull(),
    pokedId: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('pokes_poker_id_poked_id_key').on(t.pokerId, t.pokedId),
    index('pokes_poked_id_created_at_idx').on(t.pokedId, t.createdAt.desc()),
  ],
);

/** `mutes` — user A has muted user B. */
export const mutes = pgTable(
  'mutes',
  {
    id: generatedId(),
    /** Oxy account ids — no foreign keys. */
    userId: text().notNull(),
    mutedId: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('mutes_user_id_muted_id_key').on(t.userId, t.mutedId),
    // The reverse direction ("who has muted me").
    index('mutes_muted_id_idx').on(t.mutedId),
  ],
);

/**
 * `mute_words` — a word or phrase muted from the viewer's feeds.
 *
 * `targets` stays a `text[]`: it is a small unordered set of two possible
 * values, never joined and never queried by element in SQL (the matcher loads
 * the whole row). `MuteWord` has no expiry field, so there is no sweep entry.
 *
 * Its vocabulary rides on the BASE column rather than living only in the CHECK,
 * for the reason spelled out on `posts.reply_permission`: `allowedValues()`
 * reads `baseColumn.enumValues`, so the bare `text().array()` spelling is not
 * auditable at all — and the DDL is identical.
 */
export const muteWords = pgTable(
  'mute_words',
  {
    id: generatedId(),
    /** An Oxy account id — no foreign key. */
    userId: text().notNull(),
    value: text().notNull(),
    targets: text({ enum: MUTE_WORD_TARGETS }).array().notNull().default(sql`array[]::text[]`),
    actorTarget: text({ enum: MUTE_WORD_ACTOR_TARGETS }).notNull().default('all'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'mute_words_actor_target_check',
      sql`${t.actorTarget} in (${sql.raw(inList(MUTE_WORD_ACTOR_TARGETS))})`,
    ),
    check(
      'mute_words_targets_check',
      sql`${t.targets} <@ array[${sql.raw(inList(MUTE_WORD_TARGETS))}]::text[]`,
    ),
    check(
      'mute_words_value_length_check',
      sql`length(${t.value}) <= ${sql.raw(String(MUTE_WORD_MAX_LENGTH))}`,
    ),
    unique('mute_words_user_id_value_key').on(t.userId, t.value),
  ],
);

/**
 * `entity_follows` — following a hashtag, or SUBSCRIBING to a list.
 *
 * `ENTITY_FOLLOW_TYPES` is deliberately two values: rows with
 * `entityType: 'feed'` were written historically and read by nothing (a feed
 * subscription is a `FeedLike` row). The narrowed CHECK is a REMOVAL of legacy
 * baggage, and it is the one place in this schema where the backfill must
 * actively drop rows rather than copy them — a legacy `'feed'` row would
 * otherwise fail the constraint.
 *
 * `entity_id` is polymorphic (a hashtag STRING or an `account_lists.id`), so it
 * carries no foreign key. That is a real cost: deleting a list leaves its
 * subscriptions behind, exactly as today. `ListSubscriptionService` already
 * tolerates a missing list.
 */
export const entityFollows = pgTable(
  'entity_follows',
  {
    id: generatedId(),
    /** An Oxy account id — no foreign key. */
    userId: text().notNull(),
    entityType: text({ enum: ENTITY_FOLLOW_TYPES }).notNull(),
    /** A hashtag string, or an `account_lists.id`. Polymorphic — no foreign key. */
    entityId: text().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'entity_follows_entity_type_check',
      sql`${t.entityType} in (${sql.raw(inList(ENTITY_FOLLOW_TYPES))})`,
    ),
    unique('entity_follows_user_id_entity_type_entity_id_key').on(
      t.userId,
      t.entityType,
      t.entityId,
    ),
    // "Who follows this entity" — the subscriber-count maintenance direction.
    index('entity_follows_entity_idx').on(t.entityType, t.entityId),
    // "What does this user follow of this kind" — the feed-merge direction.
    index('entity_follows_user_type_idx').on(t.userId, t.entityType),
  ],
);
