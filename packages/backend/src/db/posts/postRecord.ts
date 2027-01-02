/**
 * `PostRecord` — the ONE shape a post has once it leaves the database.
 *
 * ## Why this type exists at all
 *
 * Postgres stores a post NORMALIZED: nine tables, one row of scalars plus eight
 * child tables for the array-valued parts. Nothing downstream wants that
 * shape — hydration, federation, the MTN chain and the feed engine all speak in
 * whole posts. So the storage layer assembles rows into this record and every
 * consumer reads the record; the join shape stops at `postRepository.ts` and no
 * second module ever has to know that `content.variants` is a table.
 *
 * ## Why it looks like a nested document and not like the tables
 *
 * Deliberately. `StoredPostContent`,
 * `PostAuthorshipEntry`, `PostMetadata` and `MediaItem` live in
 * `@mention/shared-types` — they are the CONTRACT the wire format is built from.
 * Reshaping them here would change what `PostHydrationService` emits, and the
 * wire format does not change: Mention's frontend and the fediverse both
 * consume it.
 *
 * What it does NOT carry is document-store baggage: there is no `_id` (the id is
 * `id`), no `__v`, no `toObject()`/`markModified`, and `postClassification`
 * cannot be partially present. Every field below is either always there or
 * explicitly optional, so a reader never has to ask whether a projection
 * happened to include it.
 *
 * ## The four fields that are load-bearing and easy to get wrong
 *
 * - **`isReply`** is STORED, never inferred from `parentPostId`. See
 *   `schema/posts.ts` — `ON DELETE SET NULL` clears the parent link, so a null
 *   parent stopped being evidence of a root the moment the schema landed.
 * - **`authorship`** is REQUIRED on every post and is the authority;
 *   `oxyUserId` is its denormalized projection. There is no read-time fallback
 *   from one to the other (see `AGENTS.md` § Collaborative Posts).
 * - **`content.variants[0]` is the primary rendition** and the only home of the
 *   body. `position` in the table IS that order.
 * - **`metadata.federationDelivered` / `metadata.collabFederationDeferred`**
 *   decide whether a post fans out to the fediverse. They are real columns, not
 *   loose keys on a `Mixed` bag.
 */

import type {
  GeoJSONPoint,
  PostAuthorshipEntry,
  PostClassificationScores,
  PostMetadata,
  PostPublicationStatus,
  PostStats,
  PostType,
  PostVisibility,
  ReplyPermission,
  StoredPostContent,
} from '@mention/shared-types';

/**
 * ActivityPub provenance, present only on federated posts.
 *
 * This exact shape on purpose: the
 * federation connectors read exactly these fields, and `federation == null` is
 * the predicate every "is this ours?" gate in the codebase already uses.
 */
export interface PostRecordFederation {
  /** WRITE-SIDE ONLY: actual trigger, recorded privately in the insert transaction. */
  importReason?: import('../schema/federationImports').FederationImportReason;
  /** The inbound AP activity URI. Globally unique where present. */
  activityId?: string;
  /** The verified AP actor/signing URI that authored the activity. */
  actorUri?: string;
  /** The AP URI of the parent, for a reply whose parent Mention never imported. */
  inReplyTo?: string;
  /** The canonical web URL on the remote instance. */
  url?: string;
  /** The remote instance's own sensitivity flag. */
  sensitive?: boolean;
  /** The remote content warning. Mention's own CW gate reads this. */
  spoilerText?: string;
  /**
   * WRITE-SIDE ONLY: the upstream post key (`x:<tweet id>`,
   * `instagram:<shortcode>`, `bluesky:<at-uri>`; `connectors/shared/upstreamPostKey.ts`)
   * that makes one post reached by two transports collide on
   * `post_source_keys_source_key_key` instead of duplicating. Never read back into the
   * record — nothing downstream decides anything on it; readers that need it
   * query the column.
   */
  sourcePostKey?: string;
  /**
   * WRITE-SIDE ONLY: the token of a claim on `sourcePostKey` this writer took
   * before re-hosting the media (`claimSourceKey`), so the insert fills its own
   * claim instead of colliding with it.
   */
  sourceKeyClaimToken?: string;
  /**
   * WRITE-SIDE ONLY: what to do if a re-hosted media id turns out to be mid-
   * deletion in Oxy (see `GoneMediaPolicy` in `postRepository.ts`). Default
   * `remote-url` (stable source URLs); the Instagram Graph import says `refuse`.
   */
  goneMediaPolicy?: 'remote-url' | 'refuse';
}

/** The Stage-A → Stage-B lifecycle of `postClassification`. */
export type PostClassificationStatus = 'pending' | 'baseline' | 'classified' | 'failed';

/**
 * The statuses of a post Stage B has not enriched: `pending` (no Stage-A signals
 * either: the classifier threw at ingest, or the writer never runs it) and
 * `baseline` (Stage A ran, which is what every ingest chokepoint stamps through
 * `baselineClassificationRecord`).
 *
 * Named rather than inlined because the AI batch's queue SELECTS on it — a writer
 * and a reader spelling the literals independently is how a post silently stops
 * being picked up for enrichment.
 */
export const AWAITING_ENRICHMENT_STATUSES = [
  'pending',
  'baseline',
] as const satisfies readonly PostClassificationStatus[];

/** One resolved entry of `postClassification.topicRefs`. */
export interface PostRecordTopicRef {
  name: string;
  topicId?: string;
  relevance?: number;
  type?: 'topic' | 'entity';
}

/**
 * The Stage-A/Stage-B classification subdocument.
 *
 * `status` and `attempts` are always present (the columns are `NOT NULL`), so no
 * reader needs an "is the subdoc there at all?" branch.
 */
export interface PostRecordClassification {
  status: PostClassificationStatus;
  attempts: number;
  /** Slug-only topic list (Stage A + B). */
  topics?: string[];
  /** The resolved form, when Stage B ran. */
  topicRefs?: PostRecordTopicRef[];
  /** EVERY detected/declared ISO 639-1 code, primary first. */
  languages?: string[];
  region?: string;
  hashtagsNorm?: string[];
  /** The term space trend detection measures over. Stage A only. */
  trendTerms?: string[];
  sensitive?: boolean;
  version?: number;
  sentiment: 'positive' | 'neutral' | 'negative' | 'mixed';
  intent:
    | 'question'
    | 'announcement'
    | 'feedback'
    | 'opinion'
    | 'complaint'
    | 'joke'
    | 'news'
    | 'personal_update'
    | 'other';
  scores: PostClassificationScores;
  confidence: number;
  classifiedAt?: Date;
}

/**
 * A post, assembled.
 *
 * Every consumer of a post row in this codebase takes one of these. It is the
 * batch-1 contract the feed, federation, MTN and engagement batches build on.
 */
export interface PostRecord {
  id: string;
  /** The denormalized owner — the `owner` entry of {@link authorship}. */
  oxyUserId: string | null;
  authorship: PostAuthorshipEntry[];

  type: PostType;
  visibility: PostVisibility;
  status: PostPublicationStatus;

  /**
   * Written as a reply. STORED, never derived — see the module docblock.
   *
   * True for a native reply AND for a federated reply whose parent Mention never
   * imported, which is the disjunction `utils/postReply.ts` had to spell out.
   */
  isReply: boolean;

  hasLinks: boolean;
  isEdited: boolean;
  /** The PRIMARY language (ISO 639-1) — the AP protocol field. */
  language?: string;
  /**
   * The base languages the post has a machine translation in
   * (`posts.translated_languages`), sorted; empty when it has none. Never part
   * of what the author declared — see `translatedBaseLanguages`.
   */
  translatedLanguages: string[];
  /**
   * The languages the author targeted the post at (`posts.audience_languages`):
   * base subtags plus `zxx`/`und`. `null` — almost every post — is untargeted.
   * The feed and search predicates are `mtn/feed/feedLanguage.ts`.
   */
  audienceLanguages: string[] | null;
  curated?: boolean;
  hashtags: string[];
  editHistory: string[];
  replyPermission: ReplyPermission[];
  reviewReplies: boolean;
  quotesDisabled: boolean;
  /**
   * How many times this post's body has been corrected — the denormalized public
   * counter behind `post_corrections`. Zero on every post that never was, which
   * includes every personal post: only a channel post records corrections.
   */
  correctionCount: number;
  /** When the most recent correction was made; absent when never corrected. */
  lastCorrectedAt: Date | null;

  boostOf: string | null;
  quoteOf: string | null;
  parentPostId: string | null;
  threadId: string | null;
  scheduledFor: Date | null;

  /**
   * The author's own lane for this post — a LENS. Purely local curation: it
   * never changes distribution, visibility, replies or federation.
   */
  /**
   * The person who wrote a CHANNEL post. Never a `post_authorships` entry — see
   * the column's own note in `db/schema/posts.ts` for what that would break.
   */
  writtenByOxyUserId: string | null;

  laneId: string | null;

  /**
   * The community the post was published in: the Oxy account of a federated
   * ActivityPub `Group`. The post stays authored by its writer.
   */
  communityOxyUserId: string | null;

  /** The stored renditions plus the shared media/article/poll/location. */
  content: StoredPostContent;
  /** The resolved @mention allowlist (Oxy user ids). */
  mentions: string[];
  /**
   * Who a `direct` post is addressed to (Oxy user ids, author excluded) — with
   * the author, the only readers it has. Empty for every other visibility.
   */
  recipients: string[];

  stats: PostStats;
  metadata: PostMetadata;
  /** Absent on native posts. `federation == null` is the "is this ours?" test. */
  federation?: PostRecordFederation;
  postClassification: PostRecordClassification;

  /** Capture-time location metadata (distinct from `content.location`). */
  location?: GeoJSONPoint;

  createdAt: Date;
  updatedAt: Date;
}

/**
 * What a WRITER supplies. Everything the database defaults is optional here, so
 * a caller states only the facts it actually knows.
 *
 * `isReply` is deliberately NOT part of it: it is derived once, in
 * `postRepository.insertPost`, from the parent links the caller passed. Letting a
 * writer set it independently would reintroduce exactly the disagreement the
 * CHECK constraints exist to make unrepresentable.
 *
 * ## A COLUMN MISSING FROM THIS TYPE IS SILENTLY NEVER WRITTEN
 *
 * The typed literal catches a STRAY key — an unknown one is a `tsc` error rather
 * than a column that never gets written. It does not catch the opposite, and the
 * opposite is what actually happened: `lane_id` and `channel_id` were added to
 * the table by a merge, `PostCreationService` passed them, and neither existed
 * here — so `toPostInsert` never mapped them, every write stored NULL, and
 * nothing anywhere raised. There is no error and no partial symptom, because
 * "the writer set nothing" and "the writer set it and we dropped it" are the same
 * stored value. It would have surfaced weeks later as "lanes don't work".
 *
 * So adding a column is THREE edits, not one: the table, this type (plus
 * {@link PostRecord} for the read side), and `toPostInsert`. The round-trip cases
 * in `__tests__/laneHydration.test.ts` and `__tests__/channelHydration.test.ts`
 * are the gate — they assert a written value comes back, which is the only
 * assertion shape that can tell the two states apart.
 */
export interface PostRecordInput {
  /** Supply to preserve a pre-cutover id; otherwise a uuid v7 is generated. */
  id?: string;
  oxyUserId: string | null;
  authorship: PostAuthorshipEntry[];
  type: PostType;
  visibility: PostVisibility;
  status: PostPublicationStatus;
  language?: string;
  /** Already normalized (`normalizeAudienceLanguages`); absent or `null` is untargeted. */
  audienceLanguages?: string[] | null;
  hashtags?: string[];
  replyPermission?: ReplyPermission[];
  reviewReplies?: boolean;
  quotesDisabled?: boolean;
  boostOf?: string | null;
  quoteOf?: string | null;
  parentPostId?: string | null;
  threadId?: string | null;
  scheduledFor?: Date | null;
  writtenByOxyUserId?: string | null;
  laneId?: string | null;
  communityOxyUserId?: string | null;
  content: StoredPostContent;
  mentions?: string[];
  /**
   * A `direct` post's addressees, when the writer knows them (a federated
   * note's `to`/`cc`). Absent, a direct post is addressed to its mentions. The
   * stored set is decided by `resolvePostAudience`, which also narrows
   * `visibility` to the parent's for a reply.
   */
  recipients?: string[];
  metadata?: PostMetadata;
  federation?: PostRecordFederation;
  postClassification?: Partial<PostRecordClassification>;
  location?: GeoJSONPoint;
  createdAt?: Date;
  updatedAt?: Date;
}

/**
 * Whether the post was written as a reply — in any encoding.
 *
 * The single place the reply intent is derived, so the writer and the CHECK
 * constraints cannot disagree about what "has a parent" means. Consumers read
 * the stored {@link PostRecord.isReply} instead of calling this.
 *
 * Two inputs, one answer: a stored parent link, or a federated `inReplyTo` whose
 * parent was never imported. Both are the same fact; the column is still the
 * only discriminator anything READS.
 */
export function derivesReplyIntent(input: {
  parentPostId?: string | null;
  federation?: { inReplyTo?: string };
}): boolean {
  if (input.parentPostId != null && input.parentPostId !== '') return true;
  const inReplyTo = input.federation?.inReplyTo;
  return typeof inReplyTo === 'string' && inReplyTo.length > 0;
}
