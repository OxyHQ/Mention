import { toStoredFacets } from '@mention/shared-types/textEntities';
import { rememberVariantFacets } from './variantFacets';
import { commerceReferencesFromAttachments } from '../../utils/commerceReferences';
import {
  recordNewFederationImport,
  observeFederationImportReason,
} from '../federation/importProvenanceRepository';
import { sanitizeHomiioCase, homiioCaseFromText } from '@mention/shared-types/homiio';
import { sanitizeVibbrEvent, vibbrEventFromText } from '@mention/shared-types/vibbr';
/**
 * The ONLY module that knows a post is nine tables.
 *
 * Everything above it — hydration, creation, the controllers, and (once their
 * batches land) the feed engine and the federation connectors —
 * reads and writes a whole {@link PostRecord}. That boundary is the point: the
 * normalized shape is a storage decision, and letting it leak would put an
 * eight-way join in every consumer and make the child tables impossible to
 * change without touching all of them.
 *
 * ## Three traps this module is written against, each already paid for
 *
 * 1. **A correlated predicate that silently matches nothing.** A drizzle column
 *    interpolated into `sql` renders BARE when its table is not in that
 *    statement's `FROM`, so the predicate compares two columns of the
 *    subquery's own table and returns `[]` with no error.
 *
 *    This DOES reproduce at the pinned drizzle-orm (0.45.2) — an earlier note
 *    here said otherwise, and it was measuring the wrong shapes. What is safe is
 *    a reference inside a BUILDER `.where()` or a drizzle subquery, where the
 *    outer table is part of the statement drizzle is composing. What breaks is a
 *    raw `sql` template that writes its own `FROM`: rendering
 *    ``sql`select … from user_link_metadata where ${a.userId} = ${b.id}` ``
 *    emits `where "user_id" = "id"`, both bare, and `"id"` then binds to the
 *    subquery's own table. That is what shipped in the sibling oxy-api port and
 *    read follow counts as zero on every public profile.
 *
 *    It is avoided structurally rather than by discipline: every read below is a
 *    plain `select().from().where(inArray(...))` with the correlation done in
 *    TypeScript, and the one correlated predicate (`authoredBy`) delegates to
 *    `followedAuthorsSql`, which builds its subquery through drizzle's own
 *    `exists()` — verified by rendering, not assumed.
 * 2. **A raw JS array bound into `sql` becomes a ROW constructor**, so
 *    `= any(${arr})` and `<> all(${arr})` are both wrong. Every set membership
 *    below goes through `inArray`.
 * 3. **Drizzle keys `values()`/`set()` by column PROPERTY and silently ignores
 *    an unknown key.** Every write here is built from a typed object literal
 *    whose type is the table's own `$inferInsert`, so a misspelled or stale
 *    property fails `tsc` instead of writing nothing.
 *
 * ## Ordering
 *
 * Postgres sorts NULLs LAST on an ascending sort, which silently starves the
 * never-touched rows of a batch-bounded sweep. Nothing in this module sorts on a nullable
 * column: the child tables are ordered by their `NOT NULL` `position`, and post
 * lists are ordered by `created_at` (also `NOT NULL`). A future caller that
 * needs a nullable sort key must say `nulls first` explicitly.
 */

import {
  and,
  asc,
  eq,
  getTableColumns,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import {
  enqueueFederatedMediaDeletions,
  enqueueFederatedMediaDeletionsForPosts,
  FederatedMediaGoneError,
  federatedMediaIdsOfPost,
  findGoneFederatedMedia,
} from '../federation/mediaDeletionRepository';
import { unionAll, type AnyPgColumn, type PgTable } from 'drizzle-orm/pg-core';
import { PostType, PostVisibility } from '@mention/shared-types';
import type {
  MediaCaption,
  MediaItem,
  PostAttachmentDescriptor,
  PostAuthorshipEntry,
  PostContentVariant,
  PostSourceLink,
  PostStats,
  ReplyPermission,
  StoredPostContent,
} from '@mention/shared-types';
import { followedAuthorsSql } from '../../utils/postAuthorship';
import {
  insertPostRecipients,
  loadParentAudience,
  loadPostRecipients,
  mayJoinConversation,
  resolvePostAudience,
} from './postAudience';
import { ApiError } from '../../utils/error';
import { postTextHasLink } from '../../utils/postSearchMetadata';
import { translatedBaseLanguages } from '../../services/posts/postVariants';
import { getDb, type DatabaseOrTransaction, type Transaction } from '../postgres';
import { countPostRows, deletePostRows, inPostRemovalTransaction } from './postCounters';
import { mapWithConcurrencyByKey } from '../../utils/concurrency';
import { uuidv7 } from '@oxy.so/db';
import { posts } from '../schema/posts';
import { bookmarks, likes } from '../schema/engagement';
import {
  postAttachments,
  postAuthorships,
  postClassificationTopicRefs,
  postContentVariants,
  postMedia,
  postMentions,
  postRecipients,
  postSourceKeys,
  postSources,
  postVariantAltTexts,
  postVariantMedia,
} from '../schema/postContent';
import {
  derivesReplyIntent,
  type PostRecord,
  type PostRecordClassification,
  type PostRecordFederation,
  type PostRecordInput,
  type PostRecordTopicRef,
} from './postRecord';
// A repository importing a service is the reverse of this codebase's usual
// route→service→repository direction — accepted here on purpose: invalidation
// belongs at the single choke point every existing AND FUTURE write path goes
// through, not duplicated at every caller that happens to remember it. See
// `services/posts/postDetailCache.ts`'s own doc comment for what it does and does not
// invalidate.
import {
  invalidate as invalidatePostDetailCache,
  invalidateMany as invalidatePostDetails,
} from '../../services/posts/postDetailCache';
import { findRetiredGifFileRedirects } from '../oxyFiles/gifCacheRetirementRepository';
import {
  fileCaptionSets,
  groupCaptions,
  replaceFileCaptions,
} from '../oxyFiles/fileCaptionsRepository';
import { oxyFileCaptions } from '../schema/oxyFiles';

type PostRow = typeof posts.$inferSelect;
type PostInsert = typeof posts.$inferInsert;
/**
 * Every rendition column hydration reads: all of them but `search_vector`.
 *
 * The vector is the text index's input, read by nothing in the app, and at
 * ~364 bytes it is about half the row and larger than the body it is derived
 * from (production sample, 2026-10-15). A bare `select()` shipped and parsed it
 * for every rendition of every post every feed hydrates.
 */
const { searchVector: _searchVector, ...variantReadColumns } = getTableColumns(postContentVariants);
export { variantReadColumns };
type VariantRow = Omit<typeof postContentVariants.$inferSelect, 'searchVector'>;
type MediaRow = typeof postMedia.$inferSelect;
type VariantMediaRow = typeof postVariantMedia.$inferSelect;

/** The shared default every code path agrees an absent reply policy means. */
const DEFAULT_REPLY_PERMISSION: ReplyPermission[] = ['anyone'];

/**
 * The column's literal union → the shared-types ENUM the DTO is typed with.
 *
 * Written as an exhaustive record rather than a cast on purpose: `satisfies
 * Record<PostRow['type'], PostType>` makes the compiler check BOTH directions,
 * so adding a value to the schema's `POST_TYPES` tuple without deciding what it
 * means on the wire fails `tsc` here instead of silently widening the DTO. A
 * plain `as PostType` would have accepted it.
 */
const POST_TYPE_BY_COLUMN = {
  text: PostType.TEXT,
  image: PostType.IMAGE,
  video: PostType.VIDEO,
  poll: PostType.POLL,
  boost: PostType.REPOST,
  repost: PostType.REPOST,
  quote: PostType.QUOTE,
} as const satisfies Record<PostRow['type'], PostType>;

const POST_VISIBILITY_BY_COLUMN = {
  public: PostVisibility.PUBLIC,
  followers_only: PostVisibility.FOLLOWERS_ONLY,
  private: PostVisibility.PRIVATE,
  direct: PostVisibility.DIRECT,
} as const satisfies Record<PostRow['visibility'], PostVisibility>;

/**
 * Drop `undefined` keys from an object literal.
 *
 * The DTOs in `@mention/shared-types` mark absent fields OPTIONAL, and the
 * contract OMITS an absent optional rather than sending `null` — the SDK's zod
 * parse rejects a null where it expects "not there". Drizzle hands back `null`
 * for every nullable column, so the record assembly converts `null → undefined`
 * and then this removes the key entirely.
 */
function compact<T extends object>(value: T): T {
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined) result[key] = entry;
  }
  return result as T;
}

/** `null` (what a nullable column reads as) → `undefined` (what a DTO omits). */
function optional<T>(value: T | null): T | undefined {
  return value === null ? undefined : value;
}

/**
 * A media row (shared or variant-override) as the DTO's {@link MediaItem}.
 *
 * `url`/`thumbUrl`/`posterUrl`/`fullUrl`/`hlsUrl` are deliberately absent: they
 * are RESOLVED at read time by `utils/mediaResolver.ts` and were never stored.
 */
function toMediaItem(
  row: MediaRow | VariantMediaRow,
  captions?: ReadonlyMap<string, MediaCaption[]>,
): MediaItem {
  const tracks = row.type === 'video' ? captions?.get(row.mediaId) : undefined;
  return compact({
    id: row.mediaId,
    type: row.type,
    alt: optional(row.alt),
    width: optional(row.width),
    height: optional(row.height),
    durationSec: optional(row.durationSec),
    sizeBytes: optional(row.sizeBytes),
    orientation: optional(row.orientation),
    aspectRatio: optional(row.aspectRatio),
    mime: optional(row.mime),
    hasAudio: optional(row.hasAudio),
    // A `Date` on the row, ISO on the wire: the DTO is JSON and the resolver
    // only asks whether it is set.
    hlsReadyAt: row.hlsReadyAt ? row.hlsReadyAt.toISOString() : undefined,
    posterRevision: row.posterRevision ? row.posterRevision.toISOString() : undefined,
    // The file's tracks (`oxy_file_captions`), read with the post.
    captions: tracks && tracks.length > 0 ? tracks : undefined,
    remoteUrl: optional(row.remoteUrl),
    cachedFromFederation: optional(row.cachedFromFederation),
    withheld: optional(row.withheld),
  });
}

/** The insert columns a {@link MediaItem} fills, shared by both media tables. */
function mediaColumns(item: MediaItem, position: number) {
  return {
    position,
    mediaId: String(item.id),
    type: item.type,
    alt: item.alt ?? null,
    width: item.width ?? null,
    height: item.height ?? null,
    durationSec: item.durationSec ?? null,
    sizeBytes: item.sizeBytes ?? null,
    orientation: item.orientation ?? null,
    aspectRatio: item.aspectRatio ?? null,
    mime: item.mime ?? null,
    hasAudio: item.hasAudio ?? null,
    // Written by the reconciler, not by a writer of posts: a caller inserting
    // media cannot know whether a transcode that has not started yet will
    // finish, so an incoming value is accepted only when it is already there.
    hlsReadyAt: item.hlsReadyAt ? new Date(item.hlsReadyAt) : null,
    // Oxy's answer, carried like `hlsReadyAt`; never a client's (`mediaInput.ts`).
    posterRevision:
      item.posterRevision && !Number.isNaN(Date.parse(item.posterRevision))
        ? new Date(item.posterRevision)
        : null,
    remoteUrl: item.remoteUrl ?? null,
    cachedFromFederation: item.cachedFromFederation ?? null,
  };
}

/**
 * Every child row a post owns, as one read produces them.
 *
 * Keyed by POST id, except {@link variantMedia} and {@link variantAltTexts},
 * which are keyed by VARIANT id — those two tables hang off a rendition, not off
 * the post, and folding them onto the post would lose which language each
 * override belongs to. The property names say so; the types do not, which is why
 * the distinction is stated here rather than left to be inferred at the call
 * site.
 */
interface PostChildRows {
  authorships: Map<string, PostAuthorshipEntry[]>;
  variants: Map<string, VariantRow[]>;
  media: Map<string, MediaRow[]>;
  /** Keyed by `post_content_variants.id`. */
  variantMedia: Map<string, VariantMediaRow[]>;
  /** Keyed by `post_content_variants.id`. */
  variantAltTexts: Map<string, Array<{ mediaId: string; description: string }>>;
  attachments: Map<string, PostAttachmentDescriptor[]>;
  sources: Map<string, PostSourceLink[]>;
  mentions: Map<string, string[]>;
  recipients: Map<string, string[]>;
  topicRefs: Map<string, NonNullable<PostRecordClassification['topicRefs']>>;
  /** Keyed by Oxy file id: the caption tracks of the posts' videos. */
  captions: Map<string, MediaCaption[]>;
}

/** Group rows by a foreign key, preserving the order the query returned them in. */
function groupBy<Row, Value>(
  rows: readonly Row[],
  key: (row: Row) => string,
  value: (row: Row) => Value,
): Map<string, Value[]> {
  const grouped = new Map<string, Value[]>();
  for (const row of rows) {
    const id = key(row);
    const bucket = grouped.get(id);
    if (bucket) {
      bucket.push(value(row));
    } else {
      grouped.set(id, [value(row)]);
    }
  }
  return grouped;
}

/** A child table's column map, as `getTableColumns` (or a projection of it) returns it. */
type ChildColumns = Record<string, AnyPgColumn>;

/** One decoded row of a {@link ChildColumns} projection: what `db.select(columns)` returns. */
type ChildRow<TColumns extends ChildColumns> = {
  [Key in keyof TColumns]: TColumns[Key]['_']['notNull'] extends true
    ? TColumns[Key]['_']['data']
    : TColumns[Key]['_']['data'] | null;
};

/**
 * One child table's rows for the batch, as ONE scalar subquery yielding a JSON
 * array in the order the table's own read ordered them.
 *
 * The rows are selected through drizzle's builder, so every column renders
 * qualified against its own `FROM` (trap 1 in the module doc cannot happen) and
 * under the shared casing, and each is aliased to its PROPERTY name — the key
 * {@link decodeChildRows} reads back. The order is stated INSIDE the aggregate:
 * an ordered subquery feeding `json_agg` only "usually" keeps its order, and the
 * order is part of the contract (`variants[0]` is the primary rendition).
 */
function childRowsJson(
  db: DatabaseOrTransaction,
  table: PgTable,
  columns: ChildColumns,
  where: SQL,
  orderBy: SQL,
): SQL {
  const aliased = Object.fromEntries(
    Object.entries(columns).map(([key, column]) => [key, sql`${column}`.as(key)]),
  );
  const rows = db.select(aliased).from(table).where(where);
  return sql`(select coalesce(json_agg(child order by ${orderBy}), '[]'::json) from (${rows}) child)`;
}

/** `child."<property>"` — a column of {@link childRowsJson}'s aliased row, for its `ORDER BY`. */
function childColumn(property: string): SQL {
  return sql`child.${sql.identifier(property)}`;
}

/**
 * Decode {@link childRowsJson}'s array into the rows `db.select(columns)` would
 * have returned: each value through its own column's `mapFromDriverValue`,
 * exactly as drizzle's result mapping does (`null` stays `null`), so a
 * `timestamptz` is a `Date`, an `integer` a number, and so on. Every child
 * column is text, integer, double precision, boolean or timestamptz, and JSON
 * renders each of those losslessly (`float8` with the same shortest-exact digits
 * as its text form).
 */
function decodeChildRows<TColumns extends ChildColumns>(
  columns: TColumns,
  raw: unknown,
): ChildRow<TColumns>[] {
  const rows = (typeof raw === 'string' ? JSON.parse(raw) : (raw ?? [])) as Record<
    string,
    unknown
  >[];
  const entries = Object.entries(columns);
  return rows.map(
    (row) =>
      Object.fromEntries(
        entries.map(([key, column]) => {
          const value = row[key];
          return [
            key,
            value === null || value === undefined ? null : column.mapFromDriverValue(value),
          ];
        }),
      ) as ChildRow<TColumns>,
  );
}

const authorshipColumns = getTableColumns(postAuthorships);
const mediaRowColumns = getTableColumns(postMedia);
const attachmentColumns = getTableColumns(postAttachments);
const sourceColumns = getTableColumns(postSources);
const mentionColumns = getTableColumns(postMentions);
const recipientColumns = getTableColumns(postRecipients);
const topicRefColumns = getTableColumns(postClassificationTopicRefs);
const variantMediaColumns = getTableColumns(postVariantMedia);
const variantAltColumns = getTableColumns(postVariantAltTexts);
const captionColumns = getTableColumns(oxyFileCaptions);

/**
 * Every child table's rows for a set of post ids, in ONE statement — never one
 * per post, and no longer one per table.
 *
 * It used to be ten statements issued together, which made every assembly — a
 * post page, each page of a feed, each reply list — ten round trips and up to
 * ten pooled connections at once, and ten statements' worth of parse, bind,
 * executor start-up and lock work on the database for what are, for most posts,
 * empty index probes. One statement does the same index probes in one backend:
 * measured on production (2026-11-28, 300 sampled posts, warm), 146 ms of
 * executor time as ten statements per post and 70 ms as one — before counting
 * the nine protocol round trips the wire no longer carries.
 *
 * Each table is ordered exactly as its own read was: by `position`, or, for the
 * position-less tables, by the stable key noted beside it, so `variants[0]` is
 * the primary rendition and the media gallery renders in the order the author
 * arranged it. The variant-owned tables key on the VARIANT, not the post, and
 * are reached through a subquery over the post ids, in the same statement.
 *
 * Exported for the equivalence suite (`postChildRowsSingleStatement.test.ts`),
 * which compares it, table by table, with the per-table reads it replaced.
 */
export async function readPostChildTables(db: DatabaseOrTransaction, postIds: readonly string[]) {
  const ids = [...postIds];
  // The ids bind as ONE array per filter. As an `IN` list, ten filters over one
  // statement would pass Postgres' 65,535-parameter ceiling at about 6,500
  // posts, which a long drafts or scheduled queue reaches.
  const ofPosts = (column: AnyPgColumn): SQL => sql`${column} = any(${sql.param(ids)}::text[])`;
  const variantIdsOfPosts = db
    .select({ id: postContentVariants.id })
    .from(postContentVariants)
    .where(ofPosts(postContentVariants.postId));
  const [row] = await db.execute<Record<string, unknown>>(sql`select
    ${childRowsJson(
      db,
      postAuthorships,
      authorshipColumns,
      ofPosts(postAuthorships.postId),
      // Owner FIRST — the byline order `getHeaderAuthorshipEntries` renders and
      // the order `getOwner` finds. That half is guaranteed by the explicit rank,
      // not by the id: alphabetically 'collaborator' sorts BEFORE 'owner'.
      //
      // COLLABORATORS AMONG THEMSELVES ARE ARBITRARY, NOT IN INVITE ORDER:
      // `uuidv7()` (`@oxy.so/db`) is a millisecond timestamp plus randomness with
      // no monotonic counter, and every authorship row of a post is written by ONE
      // multi-row insert, so their ids share a millisecond. It is STABLE per post
      // (an id never changes); if true insertion order ever matters, it needs a
      // `position` column and a migration, not a different sort.
      sql`case ${childColumn('role')} when 'owner' then 0 else 1 end, ${childColumn('id')} asc`,
    )} as authorships,
    ${childRowsJson(
      db,
      postContentVariants,
      variantReadColumns,
      ofPosts(postContentVariants.postId),
      sql`${childColumn('position')} asc`,
    )} as variants,
    ${childRowsJson(
      db,
      postMedia,
      mediaRowColumns,
      ofPosts(postMedia.postId),
      sql`${childColumn('position')} asc`,
    )} as media,
    ${childRowsJson(
      db,
      postAttachments,
      attachmentColumns,
      ofPosts(postAttachments.postId),
      sql`${childColumn('position')} asc`,
    )} as attachments,
    ${childRowsJson(
      db,
      postSources,
      sourceColumns,
      ofPosts(postSources.postId),
      sql`${childColumn('position')} asc`,
    )} as sources,
    ${childRowsJson(
      db,
      postMentions,
      mentionColumns,
      ofPosts(postMentions.postId),
      sql`${childColumn('id')} asc`,
    )} as mentions,
    ${childRowsJson(
      db,
      postRecipients,
      recipientColumns,
      ofPosts(postRecipients.postId),
      sql`${childColumn('oxyUserId')} asc`,
    )} as recipients,
    ${childRowsJson(
      db,
      postClassificationTopicRefs,
      topicRefColumns,
      ofPosts(postClassificationTopicRefs.postId),
      // The table has no `position` column for the order the classifier
      // emitted. `relevance DESC` recovers the MEANING of that order wherever the
      // classifier supplied one, with `name` as a deterministic tie-break so a
      // page never reshuffles between reads. If true insertion order ever
      // matters, it needs a `position` column and a migration.
      sql`${childColumn('relevance')} desc nulls last, ${childColumn('name')} asc`,
    )} as topic_refs,
    ${childRowsJson(
      db,
      postVariantMedia,
      variantMediaColumns,
      inArray(postVariantMedia.variantId, variantIdsOfPosts),
      sql`${childColumn('position')} asc`,
    )} as variant_media,
    ${childRowsJson(
      db,
      postVariantAltTexts,
      variantAltColumns,
      inArray(postVariantAltTexts.variantId, variantIdsOfPosts),
      sql`${childColumn('mediaId')} asc`,
    )} as variant_alt_texts,
    ${childRowsJson(
      db,
      oxyFileCaptions,
      captionColumns,
      // The tracks of the batch's VIDEOS, shared or a variant's override.
      or(
        inArray(
          oxyFileCaptions.fileId,
          db
            .select({ id: postMedia.mediaId })
            .from(postMedia)
            .where(and(ofPosts(postMedia.postId), eq(postMedia.type, 'video'))),
        ),
        inArray(
          oxyFileCaptions.fileId,
          db
            .select({ id: postVariantMedia.mediaId })
            .from(postVariantMedia)
            .where(
              and(
                inArray(postVariantMedia.variantId, variantIdsOfPosts),
                eq(postVariantMedia.type, 'video'),
              ),
            ),
        ),
      ) as SQL,
      sql`${childColumn('fileId')} asc, ${childColumn('lang')} asc`,
    )} as captions`);
  return {
    authorships: decodeChildRows(authorshipColumns, row?.authorships),
    variants: decodeChildRows(variantReadColumns, row?.variants),
    media: decodeChildRows(mediaRowColumns, row?.media),
    attachments: decodeChildRows(attachmentColumns, row?.attachments),
    sources: decodeChildRows(sourceColumns, row?.sources),
    mentions: decodeChildRows(mentionColumns, row?.mentions),
    recipients: decodeChildRows(recipientColumns, row?.recipients),
    topicRefs: decodeChildRows(topicRefColumns, row?.topic_refs),
    variantMedia: decodeChildRows(variantMediaColumns, row?.variant_media),
    variantAltTexts: decodeChildRows(variantAltColumns, row?.variant_alt_texts),
    captions: decodeChildRows(captionColumns, row?.captions),
  };
}

/** Read every child table for a set of post ids and group each by its owner. */
async function loadChildRows(
  db: DatabaseOrTransaction,
  postIds: readonly string[],
): Promise<PostChildRows> {
  const {
    authorships: authorshipRows,
    variants: variantRows,
    media: mediaRows,
    attachments: attachmentRows,
    sources: sourceRows,
    mentions: mentionRows,
    recipients: recipientRows,
    topicRefs: topicRefRows,
    variantMedia: variantMediaRows,
    variantAltTexts: variantAltRows,
    captions: captionRows,
  } = await readPostChildTables(db, postIds);

  return {
    authorships: groupBy(
      authorshipRows,
      (row) => row.postId,
      (row): PostAuthorshipEntry =>
        compact({
          oxyUserId: row.oxyUserId,
          role: row.role,
          status: row.status,
          invitedAt: row.invitedAt?.toISOString(),
          respondedAt: row.respondedAt?.toISOString(),
        }),
    ),
    variants: groupBy(
      variantRows,
      (row) => row.postId,
      (row) => row,
    ),
    media: groupBy(
      mediaRows,
      (row) => row.postId,
      (row) => row,
    ),
    variantMedia: groupBy(
      variantMediaRows,
      (row) => row.variantId,
      (row) => row,
    ),
    variantAltTexts: groupBy(
      variantAltRows,
      (row) => row.variantId,
      (row) => ({ mediaId: row.mediaId, description: row.description }),
    ),
    attachments: groupBy(
      attachmentRows,
      (row) => row.postId,
      (row): PostAttachmentDescriptor =>
        compact({
          type: row.type,
          id: optional(row.attachmentId),
          mediaType: optional(row.mediaType),
        }),
    ),
    sources: groupBy(
      sourceRows,
      (row) => row.postId,
      (row): PostSourceLink => compact({ url: row.url, title: optional(row.title) }),
    ),
    mentions: groupBy(
      mentionRows,
      (row) => row.postId,
      (row) => row.oxyUserId,
    ),
    recipients: groupBy(
      recipientRows,
      (row) => row.postId,
      (row) => row.oxyUserId,
    ),
    captions: groupCaptions(captionRows),
    topicRefs: groupBy(
      topicRefRows,
      (row) => row.postId,
      (row) =>
        compact({
          name: row.name,
          topicId: optional(row.topicId),
          relevance: optional(row.relevance),
          type: optional(row.type),
        }),
    ),
  };
}

/** Rebuild one post's `content.variants` from its variant rows. */
function assembleVariants(
  variantRows: readonly VariantRow[],
  children: PostChildRows,
): PostContentVariant[] {
  return variantRows.map((row) => {
    const overrideMedia = children.variantMedia.get(row.id);
    const altRows = children.variantAltTexts.get(row.id);
    const alt =
      altRows && altRows.length > 0
        ? Object.fromEntries(altRows.map((entry) => [entry.mediaId, entry.description]))
        : undefined;
    const article =
      row.articleTitle !== null || row.articleBody !== null || row.articleExcerpt !== null
        ? compact({
            title: optional(row.articleTitle),
            body: optional(row.articleBody),
            excerpt: optional(row.articleExcerpt),
          })
        : undefined;

    const variant = compact<PostContentVariant>({
      tag: optional(row.tag),
      source: row.source,
      text: row.body,
      alt,
      media:
        overrideMedia && overrideMedia.length > 0
          ? overrideMedia.map((media) => toMediaItem(media, children.captions))
          : undefined,
      article,
      createdAt: row.variantCreatedAt?.toISOString(),
    });
    // Beside the object, never on it: it travels to every consumer of the post (`variantFacets.ts`).
    rememberVariantFacets(variant, row.bodyFacets);
    return variant;
  });
}

/** Rebuild one post's `content` from its scalar columns plus its child rows. */
function assembleContent(row: PostRow, children: PostChildRows): StoredPostContent {
  const variantRows = children.variants.get(row.id) ?? [];
  const mediaRows = children.media.get(row.id) ?? [];
  const attachments = children.attachments.get(row.id) ?? [];
  const commerce = commerceReferencesFromAttachments(attachments);
  const sources = children.sources.get(row.id) ?? [];

  const article =
    row.contentArticleId !== null ||
    row.contentArticleTitle !== null ||
    row.contentArticleExcerpt !== null
      ? compact({
          articleId: optional(row.contentArticleId),
          title: optional(row.contentArticleTitle),
          excerpt: optional(row.contentArticleExcerpt),
        })
      : undefined;

  const event =
    row.contentEventName !== null && row.contentEventDate !== null
      ? compact({
          eventId: optional(row.contentEventId),
          name: row.contentEventName,
          date: row.contentEventDate.toISOString(),
          location: optional(row.contentEventLocation),
          description: optional(row.contentEventDescription),
          capacity: row.contentEventCapacity,
          cancelled: row.contentEventCancelled,
          revision: row.contentEventRevision,
        })
      : undefined;

  const room =
    row.contentRoomId !== null && row.contentRoomTitle !== null
      ? compact({
          roomId: row.contentRoomId,
          title: row.contentRoomTitle,
          status: optional(row.contentRoomStatus),
          topic: optional(row.contentRoomTopic),
          host: optional(row.contentRoomHost),
        })
      : undefined;

  const podcast = row.contentPodcastSyraId
    ? { syraPodcastId: row.contentPodcastSyraId }
    : undefined;

  // GeoJSON, rebuilt from the NAMED coordinate columns in `[longitude, latitude]`
  // order. The generated `content_geo` point is the same fact and is never read
  // back for the DTO — one representation on the wire, one in the index.
  const location =
    row.contentLocationLatitude !== null && row.contentLocationLongitude !== null
      ? compact({
          type: 'Point' as const,
          coordinates: [row.contentLocationLongitude, row.contentLocationLatitude] as [
            number,
            number,
          ],
          address: optional(row.contentLocationAddress),
        })
      : undefined;

  return compact<StoredPostContent>({
    variants: variantRows.length > 0 ? assembleVariants(variantRows, children) : undefined,
    title: optional(row.contentTitle),
    linkUrl: optional(row.contentLinkUrl),
    media:
      mediaRows.length > 0
        ? mediaRows.map((media) => toMediaItem(media, children.captions))
        : undefined,
    article,
    pollId: optional(row.contentPollId),
    location,
    sources: sources.length > 0 ? sources : undefined,
    event,
    room,
    podcast,
    homiioCase: sanitizeHomiioCase({ caseId: row.contentHomiioCaseId }),
    vibbrEvent: sanitizeVibbrEvent({ eventId: row.contentVibbrEventId }),
    attachments: attachments.length > 0 ? attachments : undefined,
    commerce: commerce.length > 0 ? commerce : undefined,
  });
}

/** Rebuild `federation`, or `undefined` for a native post. */
function assembleFederation(row: PostRow): PostRecordFederation | undefined {
  if (
    row.federationActivityId === null &&
    row.federationActorUri === null &&
    row.federationInReplyTo === null &&
    row.federationUrl === null &&
    row.federationSensitive === null &&
    row.federationSpoilerText === null
  ) {
    return undefined;
  }
  return compact<PostRecordFederation>({
    activityId: optional(row.federationActivityId),
    actorUri: optional(row.federationActorUri),
    inReplyTo: optional(row.federationInReplyTo),
    url: optional(row.federationUrl),
    sensitive: optional(row.federationSensitive),
    spoilerText: optional(row.federationSpoilerText),
  });
}

/** Turn one `posts` row plus its children into the record consumers read. */
function assembleRecord(row: PostRow, children: PostChildRows): PostRecord {
  const topicRefs = children.topicRefs.get(row.id);

  return compact<PostRecord>({
    id: row.id,
    oxyUserId: row.oxyUserId,
    authorship: children.authorships.get(row.id) ?? [],

    type: POST_TYPE_BY_COLUMN[row.type],
    visibility: POST_VISIBILITY_BY_COLUMN[row.visibility],
    status: row.status,
    isReply: row.isReply,

    hasLinks: row.hasLinks,
    isEdited: row.isEdited,
    language: optional(row.language),
    translatedLanguages: row.translatedLanguages ?? [],
    curated: optional(row.curated),
    hashtags: row.hashtags ?? [],
    editHistory: row.editHistory ?? [],
    replyPermission: (row.replyPermission ?? DEFAULT_REPLY_PERMISSION) as ReplyPermission[],
    reviewReplies: row.reviewReplies,
    quotesDisabled: row.quotesDisabled,
    correctionCount: row.correctionCount,
    lastCorrectedAt: row.lastCorrectedAt,

    boostOf: row.repostOf,
    writtenByOxyUserId: row.writtenByOxyUserId,
    laneId: row.laneId,
    communityOxyUserId: row.communityOxyUserId,
    quoteOf: row.quoteOf,
    parentPostId: row.parentPostId,
    threadId: row.threadId,
    scheduledFor: row.scheduledFor,

    content: assembleContent(row, children),
    mentions: children.mentions.get(row.id) ?? [],
    recipients: children.recipients.get(row.id) ?? [],

    stats: {
      likesCount: row.statsLikesCount,
      downvotesCount: row.statsDownvotesCount,
      boostsCount: row.statsRepostsCount,
      federatedBoostsCount: row.statsFederatedRepostsCount,
      commentsCount: row.statsCommentsCount,
      viewsCount: row.statsViewsCount,
      sharesCount: row.statsSharesCount,
      savesCount: row.statsSavesCount,
    },

    metadata: compact({
      isSensitive: row.metadataIsSensitive,
      isPinned: row.metadataIsPinned,
      isBoosted: row.metadataIsReposted,
      isCommented: row.metadataIsCommented,
      isFollowingAuthor: row.metadataIsFollowingAuthor,
      authorBlocked: row.metadataAuthorBlocked,
      authorMuted: row.metadataAuthorMuted,
      hideEngagementCounts: row.metadataHideEngagementCounts,
      collabFederationDeferred: row.metadataCollabFederationDeferred,
      federationDelivered: row.metadataFederationDelivered,
      // The CW label lives on the federation columns; the DTO surfaces it here
      // too because `PostMetadata` is where every renderer looks for it.
      spoilerText: optional(row.federationSpoilerText),
    }),

    federation: assembleFederation(row),

    postClassification: compact<PostRecordClassification>({
      status: row.classificationStatus,
      attempts: row.classificationAttempts,
      topics: optional(row.classificationTopics),
      topicRefs: topicRefs && topicRefs.length > 0 ? topicRefs : undefined,
      languages: optional(row.classificationLanguages),
      region: optional(row.classificationRegion),
      hashtagsNorm: optional(row.classificationHashtagsNorm),
      trendTerms: optional(row.classificationTrendTerms),
      sensitive: optional(row.classificationSensitive),
      version: optional(row.classificationVersion),
      sentiment: row.classificationSentiment,
      intent: row.classificationIntent,
      scores: {
        toxicity: row.classificationScoreToxicity,
        constructiveness: row.classificationScoreConstructiveness,
        spam: row.classificationScoreSpam,
        quality: row.classificationScoreQuality,
        controversy: row.classificationScoreControversy,
        negativity: row.classificationScoreNegativity,
      },
      confidence: row.classificationConfidence,
      classifiedAt: optional(row.classificationClassifiedAt),
    }),

    location:
      row.locationLatitude !== null && row.locationLongitude !== null
        ? compact({
            type: 'Point' as const,
            coordinates: [row.locationLongitude, row.locationLatitude] as [number, number],
            address: optional(row.locationAddress),
          })
        : undefined,

    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}

/**
 * Assemble records for a set of `posts` rows the caller has already selected.
 *
 * This is the seam the FEED batch needs: a feed source runs its own ranked,
 * cursored query against `posts` and hands the rows here, so ranking stays where
 * it belongs and assembly stays here.
 */
export async function assemblePostRecords(
  rows: readonly PostRow[],
  db: DatabaseOrTransaction = getDb(),
): Promise<PostRecord[]> {
  if (rows.length === 0) return [];
  const children = await loadChildRows(
    db,
    rows.map((row) => row.id),
  );
  return rows.map((row) => assembleRecord(row, children));
}

/**
 * Every child-row Map empty, reused by {@link assembleShellRecords} so
 * `assembleRecord` folds every child-table-derived field — `authorship`,
 * `mentions`, and the child-table halves of `content` (variants/media/
 * attachments/sources) and `postClassification` (`topicRefs`) — down to its
 * `[]`/`undefined` default instead of a live lookup.
 */
const NO_CHILD_ROWS: PostChildRows = {
  authorships: new Map(),
  variants: new Map(),
  media: new Map(),
  variantMedia: new Map(),
  variantAltTexts: new Map(),
  attachments: new Map(),
  sources: new Map(),
  mentions: new Map(),
  recipients: new Map(),
  topicRefs: new Map(),
  captions: new Map(),
};

/**
 * Text/media evidence for gates evaluating bounded shell candidates. Four batched
 * reads, plus optional source/variant-alt batches only for filters needing them.
 * Query count is independent of post count; no author, network or full-record hydration.
 * This is a partial content projection, never a replacement for public hydration.
 */
export async function loadPostGateContent(
  postIds: readonly string[],
  db: DatabaseOrTransaction = getDb(),
  options: { sources?: boolean; variantAlt?: boolean } = {},
): Promise<Map<string, Pick<StoredPostContent, 'variants' | 'media' | 'attachments' | 'sources'>>> {
  const ids = [...new Set(postIds)];
  if (!ids.length) return new Map();
  const variantIds = db
    .select({ id: postContentVariants.id })
    .from(postContentVariants)
    .where(inArray(postContentVariants.postId, ids));
  const [variants, media, variantMedia, attachments, sources, variantAlt] = await Promise.all([
    db
      .select(variantReadColumns)
      .from(postContentVariants)
      .where(inArray(postContentVariants.postId, ids))
      .orderBy(asc(postContentVariants.position)),
    db
      .select()
      .from(postMedia)
      .where(inArray(postMedia.postId, ids))
      .orderBy(asc(postMedia.position)),
    db
      .select()
      .from(postVariantMedia)
      .where(inArray(postVariantMedia.variantId, variantIds))
      .orderBy(asc(postVariantMedia.position)),
    db
      .select()
      .from(postAttachments)
      .where(inArray(postAttachments.postId, ids))
      .orderBy(asc(postAttachments.position)),
    options.sources
      ? db
          .select()
          .from(postSources)
          .where(inArray(postSources.postId, ids))
          .orderBy(asc(postSources.position))
      : Promise.resolve([]),
    options.variantAlt
      ? db
          .select()
          .from(postVariantAltTexts)
          .where(inArray(postVariantAltTexts.variantId, variantIds))
      : Promise.resolve([]),
  ]);
  const children: PostChildRows = {
    ...NO_CHILD_ROWS,
    variantMedia: groupBy(
      variantMedia,
      (row) => row.variantId,
      (row) => row,
    ),
    variantAltTexts: groupBy(
      variantAlt,
      (row) => row.variantId,
      (row) => ({ mediaId: row.mediaId, description: row.description }),
    ),
  };
  const variantsByPost = groupBy(
    variants,
    (row) => row.postId,
    (row) => row,
  );
  const mediaByPost = groupBy(
    media,
    (row) => row.postId,
    (row) => toMediaItem(row),
  );
  const sourcesByPost = groupBy(
    sources,
    (row) => row.postId,
    (row): PostSourceLink => compact({ url: row.url, title: optional(row.title) }),
  );
  const attachmentsByPost = groupBy(
    attachments,
    (row) => row.postId,
    (row): PostAttachmentDescriptor =>
      compact({
        type: row.type,
        id: optional(row.attachmentId),
        mediaType: optional(row.mediaType),
      }),
  );
  return new Map(
    ids.map((id) => [
      id,
      {
        variants: assembleVariants(variantsByPost.get(id) ?? [], children),
        media: mediaByPost.get(id),
        attachments: attachmentsByPost.get(id),
        ...(options.sources ? { sources: sourcesByPost.get(id) } : {}),
      },
    ]),
  );
}

/**
 * The `posts` row a shell was assembled from, carried on the shell so that
 * completing it needs only the child tables — see {@link completeShellRecords}.
 */
const SHELL_ROW = Symbol('postShellRow');

interface ShellRowCarrier {
  [SHELL_ROW]?: PostRow;
}

/**
 * Assemble a set of `posts` rows WITHOUT their child tables — every flat
 * column (author, visibility, stats, the flat halves of `content` and
 * `postClassification`, etc.) is populated; `authorship`, `mentions`, and the
 * child-table halves of `content`/`postClassification` are left empty.
 *
 * This is the first phase of a two-phase candidate read: a feed source that
 * only needs these fields to rank, dedup and slice can skip the 6-9
 * child-table queries {@link assemblePostRecords} would otherwise run per
 * source, and pay for full assembly (via {@link loadPostRecords}) exactly
 * once, for exactly the page it ends up rendering — see
 * `mtn/feed/feeds/forYouCandidateSources.ts` and
 * `PostHydrationService.hydrateSlices`.
 *
 * A caller ranking on these must know that `mediaBoost`/`portraitBoost`
 * (`services/feed/ranking/signals/optIn.ts`) and any topic-REF-based signal score
 * every shell neutrally, the same as a post that genuinely has none of that —
 * `content.media` and `postClassification.topicRefs` are child-table-only and
 * are not reconstructable without the join this function exists to skip. The
 * flat `postClassification.topics`/`sensitive`/`trendTerms` columns are NOT
 * affected; only the registry-linked `topicRefs` is.
 */
export function assembleShellRecords(rows: readonly PostRow[]): PostRecord[] {
  return rows.map((row) => {
    const shell: PostRecord & ShellRowCarrier = assembleRecord(row, NO_CHILD_ROWS);
    // Enumerable on purpose: a candidate is copied with object spread on its way
    // through ranking, and spread copies symbol keys too. `JSON.stringify` drops
    // it, so it never reaches a response or a cache entry.
    shell[SHELL_ROW] = row;
    return shell;
  });
}

/**
 * Finish the deferred half of a two-phase read: assemble full records for shells
 * from {@link assembleShellRecords}, keyed by id.
 *
 * The `posts` row is already in hand on every shell that still carries it, so
 * only the child tables are read — the page's posts are not selected a second
 * time. A shell that lost its row on the way (one copied through anything but
 * object spread) is loaded whole, which is what this did for every shell before.
 */
export async function completeShellRecords(
  shells: readonly PostRecord[],
  db: DatabaseOrTransaction = getDb(),
): Promise<Map<string, PostRecord>> {
  const rowsInHand: PostRow[] = [];
  const unrowed: string[] = [];
  for (const shell of shells) {
    const row = (shell as PostRecord & ShellRowCarrier)[SHELL_ROW];
    if (row) rowsInHand.push(row);
    else unrowed.push(shell.id);
  }
  const [assembled, loaded] = await Promise.all([
    assemblePostRecords(rowsInHand, db),
    loadPostRecords(unrowed, db),
  ]);
  return new Map([...assembled, ...loaded].map((record) => [record.id, record]));
}

/**
 * Load posts by id.
 *
 * Returned in the order `postIds` asked for, skipping ids with no row — the
 * caller's own ordering is the one that matters (a feed's ranking, a graph
 * walk's discovery order), and Postgres would otherwise hand them back in
 * whatever order the index scan produced.
 */
export async function loadPostRecords(
  postIds: readonly string[],
  db: DatabaseOrTransaction = getDb(),
): Promise<PostRecord[]> {
  if (postIds.length === 0) return [];
  // The child tables key on the post ids the caller already holds, so they are
  // read BESIDE the `posts` rows rather than after them: one wave of round trips
  // for a whole assembly instead of two. An id with no row costs a few empty
  // index probes and assembles nothing.
  const [rows, children] = await Promise.all([
    db
      .select()
      .from(posts)
      .where(inArray(posts.id, [...postIds])),
    loadChildRows(db, postIds),
  ]);
  const byId = new Map(rows.map((row) => [row.id, assembleRecord(row, children)]));
  return postIds.flatMap((id) => {
    const record = byId.get(id);
    return record ? [record] : [];
  });
}

/** Load one post, or `null` when no row matches. */
export async function loadPostRecord(
  postId: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<PostRecord | null> {
  const [record] = await loadPostRecords([postId], db);
  return record ?? null;
}

/** Parent links of published repost originals, for feed slice placement. */
export async function loadPublishedReplyLinks(
  postIds: readonly string[],
  db: DatabaseOrTransaction = getDb(),
): Promise<Array<Pick<PostRow, 'id' | 'parentPostId'>>> {
  if (postIds.length === 0) return [];
  return db
    .select({ id: posts.id, parentPostId: posts.parentPostId })
    .from(posts)
    .where(
      and(
        inArray(posts.id, [...postIds]),
        eq(posts.status, 'published'),
        isNotNull(posts.parentPostId),
      ),
    );
}

/**
 * The ids of the posts above `postId` in its reply chain, immediate parent first,
 * at most `maxDepth` of them — ONE recursive query instead of a read per hop.
 *
 * Says nothing about who may read them: the caller hydrates the chain and cuts it
 * at the first post the viewer may not read. The walk stops at a missing parent,
 * at the depth ceiling, and at the first id it has already seen (a cyclic chain).
 * The CTE spells its own columns rather than interpolating drizzle's (trap 1 in
 * the module doc).
 */
export async function loadAncestorPostIds(
  postId: string,
  maxDepth: number,
  db: DatabaseOrTransaction = getDb(),
): Promise<string[]> {
  if (!postId || maxDepth <= 0) return [];
  const rows = await db.execute<{ id: string }>(sql`
    with recursive chain(id, parent_post_id, depth) as (
      select a.id, a.parent_post_id, 1
      from ${posts} a
      where a.id = (select s.parent_post_id from ${posts} s where s.id = ${postId})
      union all
      select a.id, a.parent_post_id, c.depth + 1
      from chain c
      join ${posts} a on a.id = c.parent_post_id
      where c.depth < ${maxDepth}
    )
    select id from chain order by depth
  `);
  const seen = new Set<string>([postId]);
  const ids: string[] = [];
  for (const row of rows) {
    if (seen.has(row.id)) break;
    seen.add(row.id);
    ids.push(row.id);
  }
  return ids;
}

/** The unpublished states a claim can take a post out of. */
export type ClaimablePostStatus = 'scheduled' | 'draft';

/**
 * Flip ONE still-unpublished post to `published`, and return it only to the
 * caller that won the flip.
 *
 * This is a CLAIM, not an update: the publish pipeline behind it federates
 * and notifies, so two callers holding the same post must
 * not both run it. That is reachable in practice — the 60s sweep may load a due
 * post moments before its author taps "post now", and an author can tap
 * "publish" on the same draft from two devices.
 *
 * `status = from` in the WHERE is the mutual exclusion. The UPDATE takes a row
 * lock, so a second caller blocks until the first commits and then re-checks
 * the predicate against the COMMITTED row, which no longer says `scheduled` (or
 * `draft`) — it matches nothing and gets `null`. For a scheduled post that is
 * the same filter the sweep selects on, so the sweep is excluded too. No
 * advisory lock and no explicit transaction are needed for this: a single
 * UPDATE statement is already atomic.
 *
 * `from` names the ONE state the caller expects, never "either": the sweep
 * claims `scheduled` and must never publish a draft that happened to match an
 * id, and publishing a draft must not be able to reach into the queue. A
 * draft's `created_at` is restamped to the publish moment in the same
 * statement. It records when the draft was STARTED, and a post that goes out
 * today dated last week would sit below a week of newer posts in every
 * chronological read and tell its readers it is old.
 *
 * `ownerId` narrows the claim to one author for the request path. The sweep omits
 * it, since it publishes on nobody's behalf.
 * The caller may supply a transaction to keep draft validation and the claim
 * under the same content lock.
 *
 * Returns the whole record so the caller can run the pipeline without a second
 * read. `RETURNING id` then assembling is deliberate — a post is nine tables and
 * `RETURNING *` would still only give one of them.
 */
export async function claimUnpublishedPost(
  postId: string,
  ownerId: string | undefined,
  from: ClaimablePostStatus = 'scheduled',
  dueBy?: Date,
  db: DatabaseOrTransaction = getDb(),
): Promise<PostRecord | null> {
  const [claimed] = await db
    .update(posts)
    .set({
      status: 'published',
      ...(from === 'draft' ? { createdAt: new Date() } : {}),
    })
    .where(
      and(
        eq(posts.id, postId),
        eq(posts.status, from),
        // A scheduled reply whose parent is gone never goes out on its own, even
        // when the parent is deleted between the caller's check and this write
        // (`services/scheduling/scheduledChain`).
        ...(from === 'scheduled'
          ? [or(eq(posts.isReply, false), isNotNull(posts.parentPostId))]
          : []),
        ...(ownerId ? [eq(posts.oxyUserId, ownerId)] : []),
        // A sweep may have read this row just before the author rescheduled it.
        dueBy ? lte(posts.scheduledFor, dueBy) : undefined,
      ),
    )
    .returning({ id: posts.id });
  if (!claimed) return null;
  await invalidatePostDetailCache(postId);
  return loadPostRecord(claimed.id, db);
}

/**
 * Run an arbitrary predicate over `posts` and assemble the matches.
 *
 * The ordering and the limit are the caller's, because only the caller knows
 * which keyset its cursor is on. `orderBy` is required rather than defaulted: an
 * unordered paged read is a bug that only shows up as a duplicated or skipped
 * row at a page boundary.
 */
export async function findPostRecords(
  where: SQL | undefined,
  options: { orderBy: SQL[]; limit?: number; offset?: number },
  db: DatabaseOrTransaction = getDb(),
): Promise<PostRecord[]> {
  const base = db
    .select()
    .from(posts)
    .where(where)
    .orderBy(...options.orderBy);
  const limited = options.limit === undefined ? base : base.limit(options.limit);
  const rows = await (options.offset === undefined ? limited : limited.offset(options.offset));
  return assemblePostRecords(rows, db);
}

/** The scalar columns of one post, derived from a {@link PostRecordInput}. */
function toPostInsert(input: PostRecordInput, id: string): PostInsert {
  const content = input.content;
  const classification = input.postClassification;
  const scores = classification?.scores;
  const metadata = input.metadata ?? {};

  return {
    id,
    oxyUserId: input.oxyUserId,
    type: input.type,
    visibility: input.visibility,
    status: input.status,
    // Derived HERE and nowhere else, from the parent links the caller passed —
    // see `derivesReplyIntent`. A caller cannot set it independently, so the
    // stored discriminator can never disagree with the links the CHECK
    // constraints police.
    isReply: derivesReplyIntent(input),
    // Derived HERE and in `replacePostContent`, for the same reason `isReply` is:
    // it is a projection of the body, so a caller-supplied value could only ever
    // agree with the content in the same statement or be wrong. It WAS
    // caller-supplied, and only the outbox backfill remembered to supply it — so
    // every post written by any other path stored `has_links = false` however
    // many URLs it contained, and `filter:links` matched none of them.
    hasLinks: postTextHasLink(content.variants),
    translatedLanguages: translatedBaseLanguages(content.variants),
    isEdited: false,
    language: input.language ?? null,
    hashtags: input.hashtags ?? [],
    editHistory: [],
    replyPermission: input.replyPermission ?? DEFAULT_REPLY_PERMISSION,
    reviewReplies: input.reviewReplies ?? false,
    quotesDisabled: input.quotesDisabled ?? false,
    // A post cannot arrive already corrected: a correction is recorded by the
    // edit path against a post that already exists. Not a caller-supplied value.
    correctionCount: 0,
    lastCorrectedAt: null,

    repostOf: input.boostOf ?? null,
    // Ordinary nullable values. `post_lane_chrono_v1`'s filter is
    // `where lane_id is not null`, so NULL is exactly the state that stays out
    // of it: "absent" and "null" are one state rather than two that can
    // disagree.
    writtenByOxyUserId: input.writtenByOxyUserId ?? null,
    laneId: input.laneId ?? null,
    communityOxyUserId: input.communityOxyUserId ?? null,
    quoteOf: input.quoteOf ?? null,
    parentPostId: input.parentPostId ?? null,
    threadId: input.threadId ?? null,
    scheduledFor: input.scheduledFor ?? null,

    metadataIsSensitive: metadata.isSensitive ?? false,
    metadataIsPinned: metadata.isPinned ?? false,
    metadataIsReposted: metadata.isBoosted ?? false,
    metadataIsCommented: metadata.isCommented ?? false,
    metadataIsFollowingAuthor: metadata.isFollowingAuthor ?? false,
    metadataAuthorBlocked: metadata.authorBlocked ?? false,
    metadataAuthorMuted: metadata.authorMuted ?? false,
    metadataHideEngagementCounts: metadata.hideEngagementCounts ?? false,
    metadataCollabFederationDeferred: metadata.collabFederationDeferred ?? false,
    metadataFederationDelivered: metadata.federationDelivered ?? false,

    federationActivityId: input.federation?.activityId ?? null,
    federationActorUri: input.federation?.actorUri ?? null,
    federationInReplyTo: input.federation?.inReplyTo ?? null,
    federationUrl: input.federation?.url ?? null,
    federationSensitive: input.federation?.sensitive ?? null,
    federationSpoilerText: input.federation?.spoilerText ?? null,

    contentPollId: content.pollId ?? null,
    contentTitle: content.title ?? null,
    contentLinkUrl: content.linkUrl ?? null,
    contentArticleId: content.article?.articleId ?? null,
    contentArticleTitle: content.article?.title ?? null,
    contentArticleExcerpt: content.article?.excerpt ?? null,

    contentEventId: content.event?.eventId ?? null,
    contentEventName: content.event?.name ?? null,
    contentEventDate: content.event?.date ? new Date(content.event.date) : null,
    contentEventLocation: content.event?.location ?? null,
    contentEventDescription: content.event?.description ?? null,
    contentEventCapacity: content.event?.capacity ?? null,

    contentRoomId: content.room?.roomId ?? null,
    contentRoomTitle: content.room?.title ?? null,
    contentRoomStatus: content.room?.status ?? null,
    contentRoomTopic: content.room?.topic ?? null,
    contentRoomHost: content.room?.host ?? null,

    contentHomiioCaseId:
      sanitizeHomiioCase(content.homiioCase)?.caseId ??
      homiioCaseFromText(content.variants?.[0]?.text ?? '')?.caseId ??
      null,
    contentVibbrEventId:
      sanitizeVibbrEvent(content.vibbrEvent)?.eventId ??
      vibbrEventFromText(content.variants?.[0]?.text ?? '')?.eventId ??
      null,
    contentPodcastSyraId: content.podcast?.syraPodcastId ?? null,
    contentPodcastTitle: null,
    contentPodcastAuthor: null,
    contentPodcastArtworkUrl: null,
    contentPodcastShowUrl: null,

    // `[longitude, latitude]`, stated once. The generated geography point reads
    // these two columns, so a transposition here is a wrong point rather than a
    // constraint violation — which is exactly why the ORDER is spelled out at
    // the one place that writes them.
    contentLocationLongitude: content.location?.coordinates[0] ?? null,
    contentLocationLatitude: content.location?.coordinates[1] ?? null,
    contentLocationAddress: content.location?.address ?? null,

    locationLongitude: input.location?.coordinates[0] ?? null,
    locationLatitude: input.location?.coordinates[1] ?? null,
    locationAddress: input.location?.address ?? null,

    classificationTopics: classification?.topics ?? null,
    classificationLanguages: classification?.languages ?? null,
    classificationRegion: classification?.region ?? null,
    classificationHashtagsNorm: classification?.hashtagsNorm ?? null,
    classificationTrendTerms: classification?.trendTerms ?? null,
    classificationSensitive: classification?.sensitive ?? null,
    classificationVersion: classification?.version ?? null,
    classificationSentiment: classification?.sentiment ?? 'neutral',
    classificationIntent: classification?.intent ?? 'other',
    classificationScoreToxicity: scores?.toxicity ?? 0,
    classificationScoreConstructiveness: scores?.constructiveness ?? 0,
    classificationScoreSpam: scores?.spam ?? 0,
    classificationScoreQuality: scores?.quality ?? 0,
    classificationScoreControversy: scores?.controversy ?? 0,
    classificationScoreNegativity: scores?.negativity ?? 0,
    classificationConfidence: classification?.confidence ?? 0,
    classificationStatus: classification?.status ?? 'pending',
    classificationAttempts: classification?.attempts ?? 0,
    classificationClassifiedAt: classification?.classifiedAt ?? null,

    ...(input.createdAt ? { createdAt: input.createdAt } : {}),
    ...(input.updatedAt ? { updatedAt: input.updatedAt } : {}),
  };
}

/**
 * `post_authorships.post_created_at` (and the same copy on `post_media` and
 * `post_content_variants`) READ BACK FROM THE POST, in the statement that
 * writes the row.
 *
 * A denormalized copy is only as good as the thing that writes it, and the
 * obvious spelling — thread the `Date` in as a parameter — makes "the copy
 * disagrees with `posts.created_at`" a thing a caller can do by passing the
 * wrong value, silently, with the index then ordering a profile by a timestamp
 * that post never had. Deriving it from the authority in the same `INSERT`
 * removes the parameter, so there is nothing to pass wrongly: the row is written
 * from the post or it is not written at all.
 *
 * Safe in both writers because the `posts` row is already visible to the
 * transaction — `insertPostRecord` inserts it immediately before calling
 * {@link insertChildRows}, and `replacePostAuthorship` only ever runs against a
 * post that already exists. A subquery on the primary key costs a single index
 * lookup per statement.
 *
 * Returns a bare `SQL`, deliberately NOT `SQL<Date>`. A type argument on a raw
 * expression describes how the value DECODES, and this one is never decoded —
 * it goes out in an `INSERT` and never comes back. Annotating it `Date` would be
 * the same unfalsifiable assertion the SELECT-side sites carried, differing only
 * in that nothing here could ever contradict it; `src/__tests__/db/bareSqlDate.test.ts`
 * refuses the annotation everywhere rather than maintaining a list of the
 * positions where it happens to be harmless.
 */
function postCreatedAtSql(postId: string): SQL {
  return sql`(select ${posts.createdAt} from ${posts} where ${posts.id} = ${postId})`;
}

/**
 * What a post write does with a media id that is being (or was) deleted from
 * Oxy — which happens when an upload deduplicates onto a file this app is
 * deleting, e.g. while Oxy's delete route is down and files sit in `deleting`:
 *
 *  - `remote-url` (the default: ActivityPub and atproto, whose source URLs are
 *    stable): store the item under its original remote URL, served through the
 *    media proxy, exactly like media that was never re-hosted. The post is NOT
 *    lost — an inbox job that kept failing would exhaust its retries and drop it.
 *  - `refuse`: throw {@link FederatedMediaGoneError}. For a source whose URL
 *    EXPIRES (Instagram's signed CDN links), keeping the remote URL would store
 *    a dead link; the Graph import defers the post and re-uploads later.
 */
export type GoneMediaPolicy = 'remote-url' | 'refuse';

/** Swap tombstoned Oxy ids back to their remote URLs; drop an item that has none. */
function withoutGoneMedia(
  content: StoredPostContent,
  gone: ReadonlySet<string>,
): StoredPostContent {
  const replaced = new Map<string, string | null>();
  const swap = (items: MediaItem[] | undefined): MediaItem[] | undefined => {
    if (!items) return items;
    return items.flatMap((item) => {
      if (!gone.has(item.id)) return [item];
      const remote = item.remoteUrl;
      replaced.set(item.id, remote ?? null);
      if (!remote) return [];
      const { cachedFromFederation: _cached, ...rest } = item;
      return [{ ...rest, id: remote }];
    });
  };
  const media = swap(content.media);
  const swappedVariants = content.variants?.map((variant) =>
    variant.media ? { ...variant, media: swap(variant.media) } : variant,
  );
  // A variant's alt texts are keyed by media id (`post_variant_alt_texts.media_id`)
  // and may describe the post's own media as well as the variant's: remap them
  // with the SAME ids, once every item has been swapped, or the description is
  // stored under an id no item carries any more (lost).
  const variants = swappedVariants?.map((variant) => {
    if (!variant.alt) return variant;
    const alt = Object.fromEntries(
      Object.entries(variant.alt).flatMap(([mediaId, description]) => {
        if (!replaced.has(mediaId)) return [[mediaId, description]];
        const remote = replaced.get(mediaId);
        return remote ? [[remote, description]] : [];
      }),
    );
    return { ...variant, alt };
  });
  const attachments = content.attachments?.flatMap((attachment) => {
    const id = attachment.type === 'media' ? attachment.id : undefined;
    if (!id || !replaced.has(id)) return [attachment];
    const remote = replaced.get(id);
    return remote ? [{ ...attachment, id: remote }] : [];
  });
  return { ...content, media, variants, attachments };
}

/**
 * Replace media ids by `replacements` everywhere a post names them: its media,
 * each variant's media and alt-text keys, and the media attachment pointers —
 * together, or an alt text or attachment would point at an id no item carries.
 */
function withMediaIdsReplaced(
  content: StoredPostContent,
  replacements: ReadonlyMap<string, string>,
): StoredPostContent {
  const swap = (id: string): string => replacements.get(id) ?? id;
  const swapItems = (items: MediaItem[] | undefined): MediaItem[] | undefined =>
    items?.map((item) => (replacements.has(item.id) ? { ...item, id: swap(item.id) } : item));
  return {
    ...content,
    media: swapItems(content.media),
    variants: content.variants?.map((variant) => ({
      ...variant,
      ...(variant.media ? { media: swapItems(variant.media) } : {}),
      ...(variant.alt
        ? {
            alt: Object.fromEntries(
              Object.entries(variant.alt).map(([mediaId, description]) => [
                swap(mediaId),
                description,
              ]),
            ),
          }
        : {}),
    })),
    attachments: content.attachments?.map((attachment) =>
      attachment.type === 'media' && attachment.id && replacements.has(attachment.id)
        ? { ...attachment, id: swap(attachment.id) }
        : attachment,
    ),
  };
}

/**
 * Write every child row a post owns.
 *
 * Shared by insert and by the content-replacing half of {@link updatePostContent}
 * so the two can never write a differently-shaped child set — the failure mode
 * being an edit that silently drops a variant's localized alt text because only
 * one of the two paths knew about that table.
 */
async function insertChildRows(
  tx: DatabaseOrTransaction,
  postId: string,
  requestedContent: StoredPostContent,
  authorship: readonly PostAuthorshipEntry[],
  mentions: readonly string[],
  topicRefs: PostRecordClassification['topicRefs'],
  goneMedia: GoneMediaPolicy = 'remote-url',
): Promise<void> {
  if (authorship.length > 0) {
    await tx.insert(postAuthorships).values(
      authorship.map((entry) => ({
        postId,
        oxyUserId: entry.oxyUserId,
        role: entry.role,
        status: entry.status,
        invitedAt: entry.invitedAt ? new Date(entry.invitedAt) : null,
        respondedAt: entry.respondedAt ? new Date(entry.respondedAt) : null,
        postCreatedAt: postCreatedAtSql(postId),
      })),
    );
  }

  // Oxy files can be shared (Oxy dedupes by content hash) and may be mid-
  // deletion: lock EVERY media id this post will reference, BEFORE any media
  // row lands, so the deletion drain and this write cannot interleave
  // (`db/federation/mediaDeletionRepository.ts`). A tombstoned id is either
  // swapped back to the item's stable remote URL or refused — see
  // {@link GoneMediaPolicy}.
  const gone = await findGoneFederatedMedia(
    tx,
    [
      ...(requestedContent.media ?? []),
      ...(requestedContent.variants ?? []).flatMap((variant) => variant.media ?? []),
    ].map((item) => item.id),
  );
  if (gone.size > 0 && goneMedia === 'refuse') throw new FederatedMediaGoneError([...gone]);
  const kept = gone.size > 0 ? withoutGoneMedia(requestedContent, gone) : requestedContent;
  // A GIF file id from before the library moved to application-owned files
  // (a composer left open across the move) names a cache file the move
  // deletes: store its replacement instead.
  const redirects = await findRetiredGifFileRedirects(tx, [
    ...(kept.media ?? []).map((item) => item.id),
    ...(kept.variants ?? []).flatMap((variant) => (variant.media ?? []).map((item) => item.id)),
  ]);
  const content = redirects.size > 0 ? withMediaIdsReplaced(kept, redirects) : kept;

  const variants = content.variants ?? [];
  if (variants.length > 0) {
    const variantIds = variants.map(() => uuidv7());
    await tx.insert(postContentVariants).values(
      variants.map((variant, position) => ({
        id: variantIds[position],
        postId,
        position,
        tag: variant.tag ?? null,
        source: variant.source,
        body: variant.text,
        // Its entities, found once here so no read scans it again (`post_content_variants.body_facets`).
        bodyFacets: toStoredFacets(variant.text),
        articleTitle: variant.article?.title ?? null,
        articleBody: variant.article?.body ?? null,
        articleExcerpt: variant.article?.excerpt ?? null,
        variantCreatedAt: variant.createdAt ? new Date(variant.createdAt) : null,
        // The search's time bound; read back from `posts` like the two copies
        // above and below (`postCreatedAtSql`).
        postCreatedAt: postCreatedAtSql(postId),
      })),
    );

    const overrideRows = variants.flatMap((variant, index) =>
      (variant.media ?? []).map((item, position) => ({
        variantId: variantIds[index],
        ...mediaColumns(item, position),
      })),
    );
    if (overrideRows.length > 0) {
      await tx.insert(postVariantMedia).values(overrideRows);
    }

    const altRows = variants.flatMap((variant, index) =>
      Object.entries(variant.alt ?? {}).map(([mediaId, description]) => ({
        variantId: variantIds[index],
        mediaId,
        description,
      })),
    );
    if (altRows.length > 0) {
      await tx.insert(postVariantAltTexts).values(altRows);
    }
  }

  const media = content.media ?? [];
  if (media.length > 0) {
    await tx.insert(postMedia).values(
      media.map((item, position) => ({
        postId,
        // Read back out of `posts` in this same statement, exactly as the
        // authorship rows below do and for the same reason `0021` gives: a value
        // the caller hands in is a value the caller can get wrong, and a copy
        // that disagrees with its source is invisible until a feed pages badly.
        postCreatedAt: postCreatedAtSql(postId),
        ...mediaColumns(item, position),
      })),
    );
  }

  // The tracks Oxy reported for the videos, when the enrichment that built this
  // content asked it (`MediaMetadataService`); an item it did not ask about
  // carries none and leaves the file's stored tracks as they are.
  await replaceFileCaptions(
    tx,
    fileCaptionSets([...media, ...variants.flatMap((variant) => variant.media ?? [])]),
  );

  const attachments = content.attachments ?? [];
  if (attachments.length > 0) {
    await tx.insert(postAttachments).values(
      attachments.map((attachment, position) => ({
        postId,
        position,
        type: attachment.type,
        attachmentId: attachment.id ?? null,
        mediaType: attachment.mediaType ?? null,
      })),
    );
  }

  const sources = content.sources ?? [];
  if (sources.length > 0) {
    await tx.insert(postSources).values(
      sources.map((source, position) => ({
        postId,
        position,
        url: source.url,
        title: source.title ?? null,
      })),
    );
  }

  // Deduped: `post_mentions` is unique on `(post_id, oxy_user_id)`, and a caller
  // that reconciled its allowlist from free text can legitimately produce the
  // same id twice.
  const uniqueMentions = [...new Set(mentions)];
  if (uniqueMentions.length > 0) {
    await tx
      .insert(postMentions)
      .values(uniqueMentions.map((oxyUserId) => ({ postId, oxyUserId })));
  }

  if (topicRefs && topicRefs.length > 0) {
    await tx.insert(postClassificationTopicRefs).values(
      topicRefs.map((ref) => ({
        postId,
        name: ref.name,
        topicId: ref.topicId ?? null,
        relevance: ref.relevance ?? null,
        type: ref.type ?? null,
      })),
    );
  }
}

/**
 * Give post `postId` its source key, inside the post's own transaction.
 *
 * First FILL a claim this caller holds (`claimToken`), or one whose holder died
 * (`claimed_until` passed). Otherwise a plain INSERT — which raises a genuine
 * unique violation (23505) when the key is filled, or claimed by a live holder,
 * so every caller's existing `isUniqueViolation` "already here" branch applies.
 */
async function attachSourceKey(
  tx: DatabaseOrTransaction,
  sourceKey: string,
  postId: string,
  claimToken: string | undefined,
): Promise<void> {
  const claimable = claimToken
    ? or(eq(postSourceKeys.claimToken, claimToken), lt(postSourceKeys.claimedUntil, sql`now()`))
    : lt(postSourceKeys.claimedUntil, sql`now()`);
  const filled = await tx
    .update(postSourceKeys)
    .set({ postId, claimedUntil: null, claimToken: null })
    .where(and(eq(postSourceKeys.sourceKey, sourceKey), isNull(postSourceKeys.postId), claimable))
    .returning({ id: postSourceKeys.id });
  if (filled.length > 0) return;
  await tx.insert(postSourceKeys).values({ sourceKey, postId });
}

/**
 * Persist a new post and every row it owns, atomically.
 *
 * ONE transaction, deliberately: a post whose authorship row failed to land has
 * no owner, and `post_authorships` is the AUTHORITY that `posts.oxy_user_id`
 * merely projects — so a partially-written post is not a degraded post, it is an
 * unattributable one that no feed query can find and no ACL can evaluate.
 */
export async function insertPostRecord(
  input: PostRecordInput,
  db: DatabaseOrTransaction = getDb(),
): Promise<PostRecord> {
  const id = await writePostRecord(input, db);
  const record = await loadPostRecord(id, db);
  if (!record) {
    // Unreachable via the transaction in `writePostRecord`; a throw is still
    // correct because a caller that got an id back and no row would otherwise
    // proceed as if the post existed.
    throw new Error(`insertPostRecord: post ${id} was not readable after insert`);
  }
  return record;
}

/**
 * How many posts {@link insertPostRecords} writes at once.
 *
 * Every write is a transaction, and a transaction HOLDS one pool connection from
 * `begin` to `commit` across several round trips. The pool is
 * `PG_MAX_POOL_SIZE` (20) per task and is shared with every request the task is
 * serving, so a batch written all at once takes the whole pool: that is what the
 * federation outbox backfill did with its 20-post pages, and the request-path
 * lookups issued meanwhile queued behind it (issue #1158 — 0.1-0.5 ms statements
 * logged at 200-400 ms, in bursts of up to 90 a second, with the database idle).
 * Four leaves the rest of the pool to the request path while still overlapping
 * the writes' round trips.
 */
export const POST_BATCH_WRITE_CONCURRENCY = 4;

/**
 * Run `write` over a batch the way {@link insertPostRecords} does: at most
 * {@link POST_BATCH_WRITE_CONCURRENCY} at once, and one author's posts one after
 * another, in the order given. Index-aligned and settled per item.
 *
 * One author at a time because a post's insert upserts its author's
 * `author_post_counts` row (the `posts_author_counts_insert` trigger, migration
 * 0068) and holds that row until its transaction commits, after the post's child
 * rows. An outbox page is one author's posts, so its writes queued on that row
 * inside Postgres anyway (`Lock:transactionid` on `insert into "posts"`, each
 * waiter holding a pool connection). Queued here instead, they store the same
 * rows in the same order per author, and the waiting costs no connection.
 * Exported for its tests.
 */
export function writeByAuthor<R>(
  inputs: readonly PostRecordInput[],
  write: (input: PostRecordInput) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  return mapWithConcurrencyByKey(
    inputs,
    POST_BATCH_WRITE_CONCURRENCY,
    (input) => input.oxyUserId,
    write,
  );
}

/**
 * Persist several new posts — each in its OWN transaction, so one failure
 * (typically a unique violation on `federation_activity_id` from a concurrent
 * import) rolls back only that post — and read them all back in ONE batched
 * load.
 *
 * This is the batch form of {@link insertPostRecord}, and it exists for two
 * costs that form multiplies when called once per item:
 *
 *  - the writes run at most {@link POST_BATCH_WRITE_CONCURRENCY} at a time
 *    instead of all at once (see there for why the pool cannot absorb that), and
 *    one author's one after another ({@link writeByAuthor});
 *  - the read-back is one `loadPostRecords` — one `posts` query plus one per
 *    child table — instead of that same ~10 statements PER POST. A 20-post page
 *    was ~200 concurrent lookups; it is now ~10.
 *
 * Settled like `Promise.allSettled`, index-aligned with `inputs`, so a caller can
 * still classify each failure itself.
 */
export async function insertPostRecords(
  inputs: readonly PostRecordInput[],
  db: DatabaseOrTransaction = getDb(),
): Promise<PromiseSettledResult<PostRecord>[]> {
  const written = await writeByAuthor(inputs, (input) => writePostRecord(input, db));
  const ids = written.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
  const byId = new Map((await loadPostRecords(ids, db)).map((record) => [record.id, record]));
  return written.map((result): PromiseSettledResult<PostRecord> => {
    if (result.status === 'rejected') return result;
    const record = byId.get(result.value);
    return record
      ? { status: 'fulfilled', value: record }
      : {
          status: 'rejected',
          reason: new Error(
            `insertPostRecords: post ${result.value} was not readable after insert`,
          ),
        };
  });
}

/**
 * Write one post and every row it owns, atomically, and return its id. The
 * shared half of {@link insertPostRecord} and {@link insertPostRecords}, which
 * differ only in how they read the result back.
 */
async function writePostRecord(input: PostRecordInput, db: DatabaseOrTransaction): Promise<string> {
  const id = input.id ?? uuidv7();

  // WHO THE POST IS FOR, decided here for every creation path: a reply is never
  // wider than its parent, and a reply in a private-mention conversation is
  // addressed to everyone in it (`resolvePostAudience`). The parent's audience
  // never changes after it is written, so reading it outside the transaction
  // cannot race.
  const parent = input.parentPostId ? await loadParentAudience(input.parentPostId, db) : null;
  // Only the people in a private conversation can add to it from here. The
  // refusal reads as a missing post, so it says nothing about one the writer
  // cannot see. A federated reply is the remote author's own addressing and is
  // kept, still narrowed to the conversation.
  if (input.federation == null && parent && !mayJoinConversation(parent, input.oxyUserId)) {
    throw new ApiError(404, 'Post not found', 'NOT_FOUND');
  }
  const audience = resolvePostAudience(
    {
      authorId: input.oxyUserId,
      visibility: input.visibility,
      recipients: input.recipients,
      mentions: input.mentions,
    },
    parent,
  );
  const insert = toPostInsert({ ...input, visibility: audience.visibility }, id);

  const write = async (tx: DatabaseOrTransaction): Promise<void> => {
    await tx.insert(posts).values(insert);
    if (input.federation?.actorUri && input.federation.importReason) {
      await recordNewFederationImport(id, input.federation.importReason, tx);
    }
    // Native and remote references both establish a reason to preserve an
    // imported object. Keep evidence atomic with the relationship itself.
    if (input.parentPostId)
      await observeFederationImportReason([input.parentPostId], 'reply_dependency', tx);
    if (input.quoteOf) await observeFederationImportReason([input.quoteOf], 'quote_dependency', tx);
    if (input.boostOf)
      await observeFederationImportReason([input.boostOf], 'repost_dependency', tx);

    // A post reachable by a second road takes its source key IN THIS
    // TRANSACTION: a collision on `post_source_keys_source_key_key` rolls the
    // whole post back, so the other road's copy stays the only one.
    const sourceKey = input.federation?.sourcePostKey;
    if (sourceKey) {
      await attachSourceKey(tx, sourceKey, id, input.federation?.sourceKeyClaimToken);
    }
    await insertChildRows(
      tx,
      id,
      input.content,
      input.authorship,
      input.mentions ?? [],
      input.postClassification?.topicRefs,
      input.federation?.goneMediaPolicy,
    );
    await insertPostRecipients(id, audience.recipients, tx);
    // A reply counts on its parent and a repost on its original, from whichever
    // path created it and in the row's own transaction (`./postCounters`).
    await countPostRows([insert], 1, tx);
  };

  // A caller already inside a transaction passes its handle; a `Transaction` has
  // no `.transaction`, so the nesting is decided by the type rather than by a
  // runtime probe.
  if ('transaction' in db) {
    await db.transaction(write);
  } else {
    await write(db);
  }
  return id;
}

/** Fields a caller may change on an existing post's scalar row. */
export interface PostRecordPatch {
  status?: PostRecord['status'];
  visibility?: PostRecord['visibility'];
  language?: string | null;
  hashtags?: string[];
  isEdited?: boolean;
  editHistory?: string[];
  threadId?: string | null;
  scheduledFor?: Date | null;
  replyPermission?: ReplyPermission[];
  reviewReplies?: boolean;
  quotesDisabled?: boolean;
  metadata?: Partial<PostRecord['metadata']>;
  postClassification?: Partial<PostRecordClassification>;
  location?: PostRecord['location'] | null;
}

/**
 * Update a post's scalar columns.
 *
 * `metadata` and `postClassification` are MERGED key by key rather than
 * replaced, because they arrive as partials: a caller flipping
 * `federationDelivered` must not clear `isPinned`. It is explicit because
 * a dot path handed to drizzle's `set()` is an unknown property that
 * drizzle silently IGNORES, so the write does nothing and throws nothing.
 */
export async function updatePostRecord(
  postId: string,
  patch: PostRecordPatch,
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  const metadata = patch.metadata;
  const classification = patch.postClassification;
  const scores = classification?.scores;

  const values: Partial<PostInsert> = compact({
    status: patch.status,
    visibility: patch.visibility,
    language: patch.language,
    hashtags: patch.hashtags,
    isEdited: patch.isEdited,
    editHistory: patch.editHistory,
    threadId: patch.threadId,
    scheduledFor: patch.scheduledFor,
    replyPermission: patch.replyPermission,
    reviewReplies: patch.reviewReplies,
    quotesDisabled: patch.quotesDisabled,

    metadataIsSensitive: metadata?.isSensitive,
    metadataIsPinned: metadata?.isPinned,
    metadataIsReposted: metadata?.isBoosted,
    metadataIsCommented: metadata?.isCommented,
    metadataIsFollowingAuthor: metadata?.isFollowingAuthor,
    metadataAuthorBlocked: metadata?.authorBlocked,
    metadataAuthorMuted: metadata?.authorMuted,
    metadataHideEngagementCounts: metadata?.hideEngagementCounts,
    metadataCollabFederationDeferred: metadata?.collabFederationDeferred,
    metadataFederationDelivered: metadata?.federationDelivered,

    classificationTopics: classification?.topics,
    classificationLanguages: classification?.languages,
    classificationRegion: classification?.region,
    classificationHashtagsNorm: classification?.hashtagsNorm,
    classificationTrendTerms: classification?.trendTerms,
    classificationSensitive: classification?.sensitive,
    classificationVersion: classification?.version,
    classificationSentiment: classification?.sentiment,
    classificationIntent: classification?.intent,
    classificationScoreToxicity: scores?.toxicity,
    classificationScoreConstructiveness: scores?.constructiveness,
    classificationScoreSpam: scores?.spam,
    classificationScoreQuality: scores?.quality,
    classificationScoreControversy: scores?.controversy,
    classificationScoreNegativity: scores?.negativity,
    classificationConfidence: classification?.confidence,
    classificationStatus: classification?.status,
    classificationAttempts: classification?.attempts,
    classificationClassifiedAt: classification?.classifiedAt,

    ...(patch.location === undefined
      ? {}
      : patch.location === null
        ? { locationLongitude: null, locationLatitude: null, locationAddress: null }
        : {
            locationLongitude: patch.location.coordinates[0],
            locationLatitude: patch.location.coordinates[1],
            locationAddress: patch.location.address ?? null,
          }),
  });

  // The child table is written FIRST and unconditionally on presence, because
  // the scalar early-return below must not be able to skip it: a patch carrying
  // only `topicRefs` produces no column values at all.
  if (classification?.topicRefs !== undefined) {
    await replaceTopicRefs(postId, classification.topicRefs, db);
  }

  if (Object.keys(values).length > 0) {
    await db.update(posts).set(values).where(eq(posts.id, postId));
  }
  await invalidatePostDetailCache(postId);
}

/**
 * A native edit publishes scalar metadata and the content graph as one revision.
 * Match the shadow/translation lock order: content advisory lock, then post row.
 * The unpublished carve-out is checked under that same lock, not before waiting.
 */
export async function updatePostAndContent(
  postId: string,
  patch: PostRecordPatch,
  content: StoredPostContent,
  mentions: readonly string[],
  expectedUnpublishedStatus?: 'draft' | 'scheduled',
): Promise<boolean> {
  const written = await getDb().transaction(async (tx) => {
    await lockPostContent(tx, postId);
    const [current] = await tx
      .select({ status: posts.status })
      .from(posts)
      .where(eq(posts.id, postId))
      .for('update');
    if (
      !current ||
      (expectedUnpublishedStatus !== undefined && current.status !== expectedUnpublishedStatus)
    ) {
      return false;
    }
    await updatePostRecord(postId, patch, tx);
    await replacePostContent(postId, content, mentions, tx);
    return true;
  });
  // Nested writers invalidate too, but this eviction must happen after COMMIT.
  if (written) await invalidatePostDetailCache(postId);
  return written;
}

/**
 * Replace a post's classification topic refs wholesale.
 *
 * Delete-then-insert in ONE transaction, the same shape as
 * {@link replacePostAuthorship}, because an enrichment pass REPLACES the topic
 * set rather than adding to it: a topic the classifier dropped has to disappear,
 * and the `(post_id, name)` unique index would reject a plain re-insert anyway.
 *
 * This exists because `updatePostRecord` maps scalar COLUMNS, and `topicRefs` is
 * a child table. It type-checked as part of `PostRecordPatch.postClassification`
 * and was silently ignored — so Stage-B AI enrichment, the only producer of
 * registry-linked refs, wrote its topics to the scalar `classification_topics`
 * array and dropped every `topicId` linkage on the floor. Nothing errored;
 * trending, the topic pages and personalization just stopped seeing AI topics.
 */
export async function replaceTopicRefs(
  postId: string,
  topicRefs: readonly PostRecordTopicRef[],
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  const write = async (tx: DatabaseOrTransaction): Promise<void> => {
    await tx
      .delete(postClassificationTopicRefs)
      .where(eq(postClassificationTopicRefs.postId, postId));
    if (topicRefs.length > 0) {
      await tx.insert(postClassificationTopicRefs).values(
        topicRefs.map((ref) => ({
          postId,
          name: ref.name,
          topicId: ref.topicId ?? null,
          relevance: ref.relevance ?? null,
          type: ref.type ?? null,
        })),
      );
    }
  };

  if ('transaction' in db) {
    await db.transaction(write);
    return;
  }
  await write(db);
}

/** The counter projection {@link readPostCounters} answers with. */
const POST_COUNTER_COLUMNS = {
  oxyUserId: posts.oxyUserId,
  likesCount: posts.statsLikesCount,
  downvotesCount: posts.statsDownvotesCount,
  boostsCount: posts.statsRepostsCount,
  federatedBoostsCount: posts.statsFederatedRepostsCount,
  commentsCount: posts.statsCommentsCount,
  viewsCount: posts.statsViewsCount,
  sharesCount: posts.statsSharesCount,
  savesCount: posts.statsSavesCount,
  federationActivityId: posts.federationActivityId,
} as const;

/**
 * Read a post's counters, with its author on the same round trip: the realtime
 * broadcast needs whose privacy settings apply, what the numbers now are and
 * whether the post came from another network.
 *
 * Reading is all a caller does with the reply and repost counts. They are moved
 * by the write that creates or removes the row (`./postCounters`).
 */
export async function readPostCounters(
  postId: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<(PostStats & { oxyUserId: string | null; imported: boolean }) | null> {
  const [row] = await db
    .select(POST_COUNTER_COLUMNS)
    .from(posts)
    .where(eq(posts.id, postId))
    .limit(1);
  if (!row) return null;
  const { federationActivityId, ...counters } = row;
  return { ...counters, imported: Boolean(federationActivityId) };
}

/**
 * Replace a post's whole content graph — the edit path.
 *
 * Delete-then-insert rather than a per-row diff, because the child tables carry
 * a dense `position` with a `UNIQUE (post_id, position)` on it: any reordering
 * edit collides with itself mid-update unless the old rows are gone first. The
 * whole thing runs in one transaction, so a reader never observes a post with
 * half its renditions.
 *
 * It takes {@link lockPostContent} first, so it serializes with
 * {@link storeMachineVariant}: without it, a translation committing a variant
 * row between this delete and this insert would collide with the new rows'
 * `position`s, and a translation of the OLD body could land after the edit.
 */
export async function replacePostContent(
  postId: string,
  content: StoredPostContent,
  mentions: readonly string[],
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  const write = async (tx: DatabaseOrTransaction): Promise<void> => {
    await lockPostContent(tx, postId);
    const [eventOwner] = await tx.select().from(posts).where(eq(posts.id, postId)).for('update');
    const managedEvent =
      eventOwner?.status === 'published' &&
      eventOwner.contentEventName !== null &&
      eventOwner.contentEventDate !== null &&
      !eventOwner.federationActorUri;
    if (managedEvent && eventOwner) {
      content = {
        ...content,
        homiioCase: undefined,
        event: {
          name: eventOwner.contentEventName!,
          date: eventOwner.contentEventDate!.toISOString(),
          location: eventOwner.contentEventLocation ?? undefined,
          description: eventOwner.contentEventDescription ?? undefined,
          eventId: eventOwner.contentEventId ?? undefined,
        },
      };
    }
    // The re-hosted federated files the OLD content references: an edit that
    // drops one queues it for deletion (below), or the file leaks in Oxy.
    const before = await federatedMediaIdsOfPost(tx, postId);
    const variantIds = await tx
      .select({ id: postContentVariants.id })
      .from(postContentVariants)
      .where(eq(postContentVariants.postId, postId));

    if (variantIds.length > 0) {
      const ids = variantIds.map((row) => row.id);
      await tx.delete(postVariantMedia).where(inArray(postVariantMedia.variantId, ids));
      await tx.delete(postVariantAltTexts).where(inArray(postVariantAltTexts.variantId, ids));
    }
    await tx.delete(postContentVariants).where(eq(postContentVariants.postId, postId));
    await tx.delete(postMedia).where(eq(postMedia.postId, postId));
    await tx.delete(postAttachments).where(eq(postAttachments.postId, postId));
    await tx.delete(postSources).where(eq(postSources.postId, postId));
    await tx.delete(postMentions).where(eq(postMentions.postId, postId));

    await tx
      .update(posts)
      .set({
        // The edit half of the `has_links` derivation `toPostInsert` performs on
        // create. It belongs here rather than at a caller because this statement
        // is where the new body lands: an edit that adds or removes a URL is
        // exactly an edit that changes this column, and every content-changing
        // path in the tree goes through this one function. The eight callers that
        // pass their EXISTING variants through unchanged (the media backfill, the
        // metadata enrich job, the federated repair paths) recompute the same
        // value from the same text, so a derivation — unlike a body REWRITE, which
        // `stripHiddenHashtags` keeps out of here for that very reason — is
        // safe at this seam.
        //
        // Not covered, and deliberately: the two one-shot repair scripts that
        // `UPDATE post_content_variants` directly (`normalizeFederatedText`,
        // `repairFederatedMentions` — the latter can fold a profile URL into a
        // `[mention:<id>]` placeholder, removing a link). `backfillBodyFacets`
        // is the repair for any row they leave stale (their body rewrite also clears `body_facets`, migration 0195).
        hasLinks: postTextHasLink(content.variants),
        // Same seam, same reason: the renditions land here, so the languages
        // their machine translations cover follow them (an edit that drops the
        // translations clears it).
        translatedLanguages: translatedBaseLanguages(content.variants),
        contentPollId: content.pollId ?? null,
        contentTitle: content.title ?? null,
        contentLinkUrl: content.linkUrl ?? null,
        contentArticleId: content.article?.articleId ?? null,
        contentArticleTitle: content.article?.title ?? null,
        contentArticleExcerpt: content.article?.excerpt ?? null,
        contentEventId: content.event?.eventId ?? null,
        contentEventName: content.event?.name ?? null,
        contentEventDate: content.event?.date ? new Date(content.event.date) : null,
        contentEventLocation: content.event?.location ?? null,
        contentEventDescription: content.event?.description ?? null,
        ...(managedEvent ? {} : { contentEventCapacity: content.event?.capacity ?? null }),
        contentRoomId: content.room?.roomId ?? null,
        contentRoomTitle: content.room?.title ?? null,
        contentRoomStatus: content.room?.status ?? null,
        contentRoomTopic: content.room?.topic ?? null,
        contentRoomHost: content.room?.host ?? null,
        contentHomiioCaseId: managedEvent
          ? null
          : (sanitizeHomiioCase(content.homiioCase)?.caseId ??
            homiioCaseFromText(content.variants?.[0]?.text ?? '')?.caseId ??
            null),
        contentVibbrEventId: managedEvent
          ? null
          : (sanitizeVibbrEvent(content.vibbrEvent)?.eventId ??
            vibbrEventFromText(content.variants?.[0]?.text ?? '')?.eventId ??
            null),
        contentPodcastSyraId: content.podcast?.syraPodcastId ?? null,
        contentPodcastTitle: null,
        contentPodcastAuthor: null,
        contentPodcastArtworkUrl: null,
        contentPodcastShowUrl: null,
        contentLocationLongitude: content.location?.coordinates[0] ?? null,
        contentLocationLatitude: content.location?.coordinates[1] ?? null,
        contentLocationAddress: content.location?.address ?? null,
      })
      .where(eq(posts.id, postId));

    // Authorship and topic refs are NOT part of the content graph and are left
    // alone: an edit must never revoke a collaborator's entry.
    await insertChildRows(tx, postId, content, [], mentions, undefined);
    const after = await federatedMediaIdsOfPost(tx, postId);
    await enqueueFederatedMediaDeletions(
      [...before].filter((id) => !after.has(id)),
      tx,
    );
  };

  if ('transaction' in db) {
    await db.transaction(write);
  } else {
    await write(db);
  }
  await invalidatePostDetailCache(postId);
}

/**
 * Serialize every writer of one post's rendition list for the rest of the
 * transaction.
 *
 * A transaction-scoped advisory lock rather than `SELECT … FOR UPDATE` on the
 * `posts` row, because the row lock would also queue every engagement counter
 * bump on the post behind a translation write; this key only conflicts with the
 * two writers that rewrite `post_content_variants` — {@link replacePostContent}
 * and {@link storeMachineVariant}. Same idiom as `ActorIdentityProjectionService`.
 */
export async function lockPostContent(tx: DatabaseOrTransaction, postId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`post-content:${postId}`}))`);
}

/** What {@link storeMachineVariant} did — every case is an answer, none is a 500. */
export type MachineVariantWrite =
  /** The variant was written; this is what is now stored. */
  | { kind: 'stored'; variant: PostContentVariant }
  /**
   * A rendition for the tag was already stored (an author one, or a machine one
   * another request persisted first, when not forcing) — the caller serves it.
   */
  | { kind: 'existing'; variant: PostContentVariant }
  /** The post's source changed since the caller translated it; nothing was written. */
  | { kind: 'stale'; content: StoredPostContent }
  /** The post no longer exists. */
  | { kind: 'missing' };

/**
 * Persist a machine translation of a post, conflict-safely.
 *
 * Under {@link lockPostContent}, re-reads the post and:
 *  1. asks `sourceMatches` whether the CURRENT content is still the source the
 *     translation was made from — an author edit that landed while the model was
 *     working answers `stale`, so a translation of a body that no longer exists
 *     is never cached;
 *  2. yields to an AUTHOR rendition of the same tag (the author wrote it since);
 *  3. unless `force`, yields to a machine rendition another request stored while
 *     this one was translating — so concurrent requests converge on ONE row and
 *     one answer, instead of the second overwriting the first (or tripping
 *     `post_content_variants_post_id_tag_key` into a 500);
 *  4. otherwise replaces this tag's machine rendition — its row AND its
 *     `post_variant_alt_texts` rows — with the new one, in the same transaction.
 *
 * Localized alt text is only stored for media in the post's SHARED set: that is
 * the set a variant's `alt` map localizes (see `postVariants.ts`), and a key for
 * any other media id could never be read back.
 *
 * A machine variant is APPENDED after the author's own — `variants[0]` stays the
 * primary — and it never changes the body, hashtags or existing ranking evidence.
 * Its new material queues a fresh safety assessment; the prior digest no longer matches.
 */
export async function storeMachineVariant(
  postId: string,
  variant: PostContentVariant & { tag: string },
  options: { force: boolean; sourceMatches: (content: StoredPostContent) => boolean },
): Promise<MachineVariantWrite> {
  const outcome = await getDb().transaction(async (tx): Promise<MachineVariantWrite> => {
    await lockPostContent(tx, postId);

    const current = await loadPostRecord(postId, tx);
    if (!current) return { kind: 'missing' };
    if (!options.sourceMatches(current.content)) {
      return { kind: 'stale', content: current.content };
    }

    const renditions = current.content.variants ?? [];
    const authored = renditions.find(
      (entry) => entry.source === 'author' && entry.tag === variant.tag,
    );
    if (authored) return { kind: 'existing', variant: authored };
    const cached = renditions.find(
      (entry) => entry.source === 'machine' && entry.tag === variant.tag,
    );
    if (cached && !options.force) return { kind: 'existing', variant: cached };

    const existing = await tx
      .select({
        id: postContentVariants.id,
        position: postContentVariants.position,
        tag: postContentVariants.tag,
        source: postContentVariants.source,
      })
      .from(postContentVariants)
      .where(eq(postContentVariants.postId, postId))
      .orderBy(asc(postContentVariants.position));

    const isReplaced = (row: { tag: string | null; source: string }): boolean =>
      row.tag === variant.tag && row.source === 'machine';
    const replaced = existing.filter(isReplaced).map((row) => row.id);
    const survivors = existing.filter((row) => !isReplaced(row));
    if (replaced.length > 0) {
      await tx.delete(postVariantAltTexts).where(inArray(postVariantAltTexts.variantId, replaced));
      await tx.delete(postContentVariants).where(inArray(postContentVariants.id, replaced));
    }

    // Renumber whatever survived so `position` stays dense before the append —
    // otherwise removing a middle variant leaves a hole the new row cannot
    // occupy without colliding with the tail.
    for (const [index, row] of survivors.entries()) {
      if (row.position === index) continue;
      await tx
        .update(postContentVariants)
        .set({ position: index })
        .where(eq(postContentVariants.id, row.id));
    }

    const variantId = uuidv7();
    await tx.insert(postContentVariants).values({
      id: variantId,
      postId,
      position: survivors.length,
      tag: variant.tag,
      source: 'machine',
      body: variant.text,
      bodyFacets: toStoredFacets(variant.text),
      articleTitle: variant.article?.title ?? null,
      articleBody: variant.article?.body ?? null,
      articleExcerpt: variant.article?.excerpt ?? null,
      variantCreatedAt: variant.createdAt ? new Date(variant.createdAt) : null,
      postCreatedAt: postCreatedAtSql(postId),
    });

    const sharedMediaIds = new Set((current.content.media ?? []).map((item) => item.id));
    const altRows = Object.entries(variant.alt ?? {})
      .filter(([mediaId]) => sharedMediaIds.has(mediaId))
      .map(([mediaId, description]) => ({ variantId, mediaId, description }));
    if (altRows.length > 0) {
      await tx.insert(postVariantAltTexts).values(altRows);
    }

    const stored: PostContentVariant = compact({
      tag: variant.tag,
      source: 'machine' as const,
      text: variant.text,
      alt:
        altRows.length > 0
          ? Object.fromEntries(altRows.map((row) => [row.mediaId, row.description]))
          : undefined,
      article: variant.article,
      createdAt: variant.createdAt,
    });
    await tx
      .update(posts)
      .set({
        classificationStatus: 'pending',
        classificationAttempts: 0,
        // The post now reads in this language too: the feed's language gate
        // admits it for that reader (`viewerLanguageSql`).
        translatedLanguages: translatedBaseLanguages([
          ...survivors.flatMap((row) =>
            row.source === 'machine' && row.tag
              ? [{ source: 'machine' as const, tag: row.tag }]
              : [],
          ),
          { source: 'machine', tag: variant.tag },
        ]),
      })
      .where(eq(posts.id, postId));
    return { kind: 'stored', variant: stored };
  });

  if (outcome.kind === 'stored') {
    // The detail read caches the assembled record; without this the next
    // `GET /posts/:id` would keep serving the post without its new rendition
    // until the entry aged out.
    await invalidatePostDetailCache(postId);
  }
  return outcome;
}

/**
 * Replace a post's authorship list.
 *
 * The whole list, because the partial unique index allows exactly one `owner`
 * per post: adding a row while an old one still claims the role fails, so the
 * only safe shape is delete-then-insert inside one transaction.
 */
export async function replacePostAuthorship(
  postId: string,
  authorship: readonly PostAuthorshipEntry[],
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  const write = async (tx: DatabaseOrTransaction): Promise<void> => {
    await tx.delete(postAuthorships).where(eq(postAuthorships.postId, postId));
    if (authorship.length > 0) {
      await tx.insert(postAuthorships).values(
        authorship.map((entry) => ({
          postId,
          oxyUserId: entry.oxyUserId,
          role: entry.role,
          status: entry.status,
          invitedAt: entry.invitedAt ? new Date(entry.invitedAt) : null,
          respondedAt: entry.respondedAt ? new Date(entry.respondedAt) : null,
          postCreatedAt: postCreatedAtSql(postId),
        })),
      );
    }
    // Keep the denormalized projection in step with its authority, in the same
    // transaction as the rows it projects.
    const owner = authorship.find((entry) => entry.role === 'owner');
    await tx
      .update(posts)
      .set({ oxyUserId: owner?.oxyUserId ?? null })
      .where(eq(posts.id, postId));
  };

  if ('transaction' in db) {
    await db.transaction(write);
  } else {
    await write(db);
  }
  await invalidatePostDetailCache(postId);
}

/**
 * Attach a reply to its parent AFTER it was written, and count it there.
 *
 * The outbox backfill and the thread-link repair script insert a reply first and
 * link it once the parent is resolvable, so {@link writePostRecord} had no parent
 * to count it on. The count moves only when the parent actually changes, so a
 * re-link never counts twice. Returns whether a row matched.
 */
export async function linkReplyToParent(
  where: SQL,
  link: { parentPostId: string; threadId: string },
  db: DatabaseOrTransaction = getDb(),
): Promise<boolean> {
  const write = async (tx: DatabaseOrTransaction): Promise<boolean> => {
    const [current] = await tx
      .select({
        id: posts.id,
        oxyUserId: posts.oxyUserId,
        visibility: posts.visibility,
        parentPostId: posts.parentPostId,
        isReply: posts.isReply,
        type: posts.type,
      })
      .from(posts)
      .where(where)
      .for('update');
    if (!current) return false;
    // The same audience rule an insert applies: once the reply has a parent, it
    // can be no wider than that parent, and joins its private conversation.
    const audience = resolvePostAudience(
      {
        authorId: current.oxyUserId,
        visibility: current.visibility as PostVisibility,
        recipients: await loadPostRecipients(current.id, tx),
      },
      await loadParentAudience(link.parentPostId, tx),
    );
    await tx
      .update(posts)
      .set({
        parentPostId: link.parentPostId,
        threadId: link.threadId,
        visibility: audience.visibility,
      })
      .where(where);
    await insertPostRecipients(current.id, audience.recipients, tx);
    if (current.parentPostId !== link.parentPostId) {
      await countPostRows([current], -1, tx);
      await countPostRows([{ ...current, parentPostId: link.parentPostId }], 1, tx);
    }
    if (audience.visibility !== current.visibility) narrowedPostId = current.id;
    return true;
  };
  let narrowedPostId: string | null = null;
  const linked = await ('transaction' in db ? db.transaction(write) : write(db));
  if (narrowedPostId) await invalidatePostDetailCache(narrowedPostId);
  return linked;
}

/**
 * Delete a post and return the record it was, or `null` when nothing matched.
 *
 * The record is read BEFORE the delete because every caller needs it afterwards:
 * the outbound `Delete(Tombstone)` needs the author, id and visibility, and the cascade cleanup needs the poll and article ids.
 * Child rows go with it by `ON DELETE CASCADE`; `boostOf` cascades (a boost with
 * no original renders nothing), while `quoteOf`, `threadId` and `parentPostId`
 * are set null so posts with bodies of their own survive.
 *
 * A deleted reply stops counting on its parent, and a deleted repost on its
 * original, in the same transaction ({@link deletePostRows}). No caller adjusts a
 * counter around this.
 */
export async function deletePostRecord(
  postId: string,
  where: SQL | undefined,
  tx?: Transaction,
): Promise<PostRecord | null> {
  const record = await loadPostRecord(postId, tx ?? getDb());
  if (!record) return null;

  const claim = and(eq(posts.id, postId), where) ?? eq(posts.id, postId);
  const remove = async (transaction: Transaction): Promise<number> => {
    // Queue its re-hosted federated media BEFORE the rows go (the media rows are
    // what says which files they were). Always safe: the drain re-checks every
    // reference under a lock before deleting anything, so a delete that then
    // claims nothing, or a file another post shares, is simply kept.
    await enqueueFederatedMediaDeletionsForPosts([postId], transaction);
    return (await deletePostRows(transaction, claim)).length;
  };
  // A caller's transaction is retried by whoever opened it.
  const removed = tx ? await remove(tx) : await inPostRemovalTransaction(remove);

  if (removed === 0) return null;
  await invalidatePostDetailCache(postId);
  return record;
}

/**
 * Cancel part of a scheduled thread: delete the posts among `postIds` that are
 * still `ownerId`'s and still scheduled, except the direct replies to `rootId`,
 * which the root's own delete takes (with their references). Returns how many
 * went.
 *
 * ONE transaction and one statement. A thread is a chain, and deleting its posts
 * one by one in parallel deadlocks neighbours: each delete clears the next post's
 * parent link and then updates the previous post's counter. It throws, deleting
 * nothing, when it cannot finish; run it BEFORE the root's delete, so a failure
 * never leaves a continuation without a parent to publish on its own.
 */
export async function deleteScheduledContinuations(
  rootId: string,
  postIds: readonly string[],
  ownerId: string,
): Promise<number> {
  if (postIds.length === 0) return 0;
  const cancelled = and(
    inArray(posts.id, [...postIds]),
    eq(posts.oxyUserId, ownerId),
    eq(posts.status, 'scheduled'),
    or(isNull(posts.parentPostId), ne(posts.parentPostId, rootId)),
  ) as SQL;
  const removed = await inPostRemovalTransaction(async (tx) => {
    // Before the rows cascade away: afterwards nothing names the re-hosted files.
    await enqueueFederatedMediaDeletionsForPosts(postIds, tx);
    return deletePostRows(tx, cancelled);
  });
  await invalidatePostDetails(removed.map((row) => row.id));
  return removed.length;
}

/**
 * Posts-that-quote counts for a set of ids, in ONE grouped aggregate.
 *
 * `inArray`, never `= any(${ids})`: a raw JS array binds as a ROW constructor
 * and Postgres raises `op ANY/ALL (array) requires array on right side`.
 */
export async function countQuotesOf(
  postIds: readonly string[],
  db: DatabaseOrTransaction = getDb(),
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (postIds.length === 0) return counts;

  const rows = await db
    .select({ quoteOf: posts.quoteOf, count: sql<number>`count(*)::int` })
    .from(posts)
    .where(inArray(posts.quoteOf, [...postIds]))
    .groupBy(posts.quoteOf);

  for (const row of rows) {
    if (row.quoteOf) counts.set(row.quoteOf, row.count);
  }
  return counts;
}

type ViewerPostInteraction = 'liked' | 'downvoted' | 'saved' | 'reposted';

/** Read the page's viewer flags in one statement, keeping each relationship's indexed lookup. */
export async function loadViewerPostInteractions(
  viewerId: string,
  postIds: readonly string[],
  db: DatabaseOrTransaction = getDb(),
): Promise<Array<{ postId: string | null; kind: ViewerPostInteraction }>> {
  if (postIds.length === 0) return [];

  return unionAll(
    db
      .select({
        postId: sql<string | null>`${likes.postId}`,
        kind: sql<ViewerPostInteraction>`case ${likes.value} when 1 then 'liked' else 'downvoted' end`,
      })
      .from(likes)
      .where(and(eq(likes.userId, viewerId), inArray(likes.postId, postIds))),
    db
      .select({ postId: bookmarks.postId, kind: sql<ViewerPostInteraction>`'saved'` })
      .from(bookmarks)
      .where(and(eq(bookmarks.userId, viewerId), inArray(bookmarks.postId, postIds))),
    db
      .select({ postId: posts.repostOf, kind: sql<ViewerPostInteraction>`'reposted'` })
      .from(posts)
      .where(and(eq(posts.oxyUserId, viewerId), inArray(posts.repostOf, postIds))),
  );
}

/**
 * Posts authored by `oxyUserId` — a `post_authorships` join.
 *
 * A collaborator sees their accepted collaborations on their own profile, which
 * is why this is an authorship join and not `posts.oxy_user_id = $1`. Returns a
 * predicate rather than rows so a caller can compose it with its own cursor and
 * ordering.
 */
export function authoredBy(oxyUserId: string): SQL {
  // ONE implementation, in `utils/postAuthorship.ts`. This function and
  // `followedAuthorsSql` were written independently by two batches for the same
  // predicate — the feed needs the N-author form, the repository needed the
  // single-author form — and two spellings of an `$elemMatch` port is precisely
  // the shape that drifts: one of them gains the `status = 'accepted'` guard and
  // the other does not, and a PENDING collaborator invite leaks onto a profile.
  //
  // A note on the qualification argument the deleted body carried: it claimed
  // the bare-column trap "does NOT reproduce at drizzle-orm 0.45.2". That is
  // true for the three shapes it measured, but NOT for the shape the schema
  // conventions actually warn about — a raw `sql` template whose subquery names
  // its own `FROM`, where both identifiers render bare. `followedAuthorsSql`
  // sidesteps the question entirely by building the subquery through drizzle's
  // own `exists()`, which qualifies unconditionally; that is verified by
  // rendering, not assumed.
  return followedAuthorsSql([oxyUserId]);
}

/**
 * Descending chronological keyset — the sort every post list in this app uses.
 *
 * `nulls last` is spelled out for the reason {@link chronoOrderBy} documents at
 * length: both columns are NOT NULL so it changes no result, but drizzle emits
 * `.desc()` in index DDL as `DESC NULLS LAST` while a query's `desc()` means
 * `DESC NULLS FIRST`, and Postgres compares the NULLS placement when deciding
 * whether an index can satisfy an ORDER BY. Written the plain way, none of the
 * thirteen chronological indexes on `posts` is usable and the planner falls back
 * to scanning the match set and sorting it.
 */
export const CHRONO_DESC: SQL[] = [
  sql`${posts.createdAt} desc nulls last`,
  sql`${posts.id} desc nulls last`,
];

/**
 * No ordering, because the predicate can match at most one row.
 *
 * {@link findPostRecords} requires `orderBy` on purpose — an unordered paged
 * read is a bug that surfaces only as a duplicated or skipped row at a page
 * boundary — and that requirement should not be relaxed to accommodate the
 * handful of reads where it genuinely has nothing to decide. Those reads say so
 * HERE instead, by name.
 *
 * Only correct behind a filter the database guarantees is unique: today that is
 * `federation_activity_id`, which carries the partial unique index
 * `posts_federation_activity_id_key`. Reaching for this because a query "should"
 * only match one row reintroduces exactly the bug the required parameter exists
 * to prevent — if the uniqueness is not a constraint, order the read.
 */
export const UNIQUE_MATCH_NO_ORDER: SQL[] = [];

/**
 * Make `postId` a federated author's one pinned post, as its source network
 * says (null: the author pinned nothing). Only the author's own post can be
 * pinned; every other pin of theirs is cleared in the same transaction, so a
 * pin moved or removed at the source moves or disappears here too.
 */
export async function setFederatedAuthorPinnedPost(
  authorOxyUserId: string,
  postId: string | null,
): Promise<void> {
  const changed = await getDb().transaction(async (tx) => {
    const unpinned = await tx
      .update(posts)
      .set({ metadataIsPinned: false })
      .where(
        and(
          eq(posts.oxyUserId, authorOxyUserId),
          eq(posts.metadataIsPinned, true),
          postId ? sql`${posts.id} <> ${postId}` : undefined,
        ),
      )
      .returning({ id: posts.id });
    const pinned = postId
      ? await tx
          .update(posts)
          .set({ metadataIsPinned: true })
          .where(
            and(
              eq(posts.id, postId),
              eq(posts.oxyUserId, authorOxyUserId),
              eq(posts.metadataIsPinned, false),
            ),
          )
          .returning({ id: posts.id })
      : [];
    return [...unpinned, ...pinned].map((row) => row.id);
  });
  await Promise.all(changed.map((id) => invalidatePostDetailCache(id)));
}
