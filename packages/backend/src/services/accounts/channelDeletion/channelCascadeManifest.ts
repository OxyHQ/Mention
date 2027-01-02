/**
 * The complete, enumerated inventory of everything in Mention's own database
 * that points at a channel account or at a post a channel authored.
 *
 * WHY THIS IS A DATA STRUCTURE AND NOT A FUNCTION
 *
 * A hand-written cascade goes stale the day somebody adds a table, and it fails
 * SILENTLY: the new table keeps rows pointing at a channel that no longer
 * exists, nothing throws, and nobody finds out for months. So the cascade is
 * expressed as data that a test can compare against the real schema —
 * `src/__tests__/services/channelCascadeCoverage.test.ts` enumerates
 * `src/db/schema` with drizzle's OWN reflection (`is(v, PgTable)`,
 * `getTableName`, `getTableColumns`), extracts every id-shaped column, and fails
 * when one is not classified here. A new table with a `postId` breaks that test
 * on the commit that adds it, which is the only mechanism that keeps this
 * honest.
 *
 * WHY THE GATE READS THE SCHEMA OBJECT
 *
 * The drizzle table objects are the thing that generates BOTH the migrations and the
 * queries, so a manifest compared against them cannot desync from what the
 * database actually holds.
 *
 * Every id-shaped column in every table is in EXACTLY ONE of two places:
 *   - {@link CHANNEL_CASCADE} — it references a channel or a channel's post, and
 *     this is what happens to it.
 *   - {@link NOT_A_CHANNEL_REFERENCE} — the id names something that is neither an
 *     Oxy account nor a Mention post (a topic, a feed, a run, a file, a
 *     CrowdSource case), with the reason.
 *
 * Two further lists carry what a column-level enumeration structurally cannot:
 * {@link EMBEDDED_CHANNEL_REFERENCES} (references inside a string or a `jsonb`
 * blob, which no column name reaches) and {@link OWNED_BY_OXY} (real references
 * Mention cannot delete because the row lives on Oxy's side of the boundary).
 *
 * THE MANIFEST IS THE PROGRAM
 *
 * The cascade EXECUTES this list (see `ChannelDeletionService`), rather than
 * describing something implemented separately. That is deliberate — a manifest
 * that merely documents a hand-written cascade is a second thing to keep in
 * sync, and the two would drift in exactly the direction nobody notices.
 *
 * THE CASCADE IS SMALLER THAN THE MANIFEST, AND THAT IS THE POINT
 *
 * A large part of this inventory is now performed by POSTGRES: thirteen child
 * tables of `posts` are `ON DELETE CASCADE`, `posts.repost_of` is a SELF-cascade,
 * and `quote_of` / `parent_post_id` / `thread_id` / `lane_id` are
 * `ON DELETE SET NULL`. Those entries carry the {@link CascadeAction}
 * `'database'` and there is no leg for them, deliberately: a leg would
 * re-implement work the database has already done, and it would be
 * PERMANENTLY UNTESTABLE, because every residue check runs after the delete when
 * the rows are gone either way and cannot tell "my leg ran" from "the FK ran".
 * Do not "complete" the cascade by adding them back.
 *
 * What is left is exactly the shape a foreign key cannot express, and it is
 * where all the real work is: **everything keyed on an Oxy account id.** Oxy
 * owns identity, so every `oxy_user_id` / `user_id` / `actor_id` /
 * `owner_oxy_user_id` in this schema is a foreign service's primary key held in
 * a plain `text()` column with no constraint (`db/schema/deferredForeignKeys.ts`
 * classifies every one of them). Postgres cannot cascade any of it.
 */

/** What happens to a row that carries the reference. */
export type CascadeAction =
  /** The row exists only because of the channel or its post; it dies with it. */
  | 'delete-row'
  /**
   * The row is ONE ENTRY inside somebody else's structure — a junction or child
   * row whose parent belongs to a third party. The entry goes and the parent row
   * survives intact. This is what `$pull` from an array of ids meant before the
   * arrays were normalized into tables; the policy did not change, only the
   * storage.
   */
  | 'delete-entry'
  /**
   * One element of an ARRAY COLUMN on somebody else's row. Same policy as
   * `delete-entry`; the arrays that were NOT normalized keep the array
   * operation.
   */
  | 'pull-from-array'
  /** A pointer on somebody else's row, set to NULL. Their row keeps its content. */
  | 'unset-field'
  /**
   * PERFORMED BY POSTGRES — an `ON DELETE CASCADE` or `ON DELETE SET NULL`
   * constraint removes or clears this the moment its parent row goes.
   *
   * Enumerated rather than omitted, for the same reason `retain` is: a reference
   * nobody writes a leg for and a reference nobody thought about look identical
   * from the outside. An entry here says which constraint does it, so a reader
   * checking whether the cascade covers something finds an answer rather than a
   * silence. There is deliberately NO leg — see the module header.
   */
  | 'database'
  /**
   * The row is deliberately KEPT, pointing at content that no longer exists.
   *
   * Expressible as an action rather than left out of the manifest, because a
   * reference nobody removes and a reference nobody thought about look identical
   * from the outside — and the whole premise of this file is that they must not.
   * An entry here is a decision with a written reason and a name attached; an
   * absent entry is an oversight the coverage test will eventually find. Only the
   * first of those is safe to leave alone.
   */
  | 'retain';

/** Which set of ids the step's filter is built from. */
export type CascadeScope =
  /** The channel account's own `oxyUserId`. */
  | 'channel-account'
  /**
   * Every post being destroyed: the channel's own posts PLUS other people's
   * boosts of them, which are captured into the set BEFORE any row is deleted —
   * `posts.repost_of` is `ON DELETE CASCADE`, so the boosts and the only link
   * that could find them vanish inside the `DELETE` itself.
   */
  | 'channel-posts'
  /** The same posts, keyed by their ActivityPub ids/urls instead of `id`. */
  | 'channel-post-uris'
  /** The ids of the lanes the channel owns. */
  | 'channel-lanes';

export interface CascadeStep {
  /**
   * SQL table name, exactly as `getTableName(table)` answers — which is what the
   * coverage gate enumerates, so a typo here is a failing test rather than a
   * query nobody runs.
   */
  readonly table: string;
  /**
   * The drizzle column PROPERTY name (camelCase), exactly as
   * `Object.keys(getTableColumns(table))` answers.
   *
   * Deliberately the property name and not the SQL name: `column.name` on a
   * drizzle column IS the property name (casing is applied at runtime by
   * `drizzle()`, see `@oxy.so/db`), so this is the spelling both the gate and
   * the service's binding table can check against without a conversion step
   * either of them could get wrong.
   */
  readonly column: string;
  readonly scope: CascadeScope;
  readonly action: CascadeAction;
  /** Why this disposition and not the other one. Read by humans, not by code. */
  readonly why: string;
}

/**
 * BOOSTS AND QUOTES — the one genuinely contested pair, and the database now
 * settles it.
 *
 * The question is what happens to OTHER people's posts that point at a post
 * being destroyed. The repo answered it in prose that predates channels
 * (`scripts/lib/adminDeletionPreflight.ts`), the schema then encoded that answer
 * as two different `ON DELETE` actions, and this manifest records which
 * constraint does what:
 *
 *  - A BOOST is deleted — `posts.repost_of` is `ON DELETE CASCADE`. Its body is
 *    deliberately empty and it renders entirely from the original, so once that
 *    is gone it is not degraded content, it is a placeholder card with nothing
 *    behind it. Deleting it removes an amplification, never an authored thought.
 *  - A QUOTE is KEPT with its pointer cleared — `posts.quote_of` is
 *    `ON DELETE SET NULL`. The quoter wrote their own words and those words are
 *    not the channel's to destroy; NULL is exactly "the quoted post is gone",
 *    and `attachNestedContext` drops the card.
 *
 * Unsetting rather than leaving a dangling pointer is the schema's decision,
 * made once, for every caller: `SET NULL` is not a policy this file
 * chooses per deletion.
 *
 * `parent_post_id` and `thread_id` get the same `SET NULL`, with one caveat: a
 * channel post cannot be replied to (the reply gate refuses a `channel` author
 * at five sites), so cross-author rows in that shape should not exist at all.
 * The constraint covers them anyway, because "should not exist" is an
 * assumption.
 */
export const CHANNEL_CASCADE: readonly CascadeStep[] = [
  {
    table: 'account_storefronts',
    column: 'oxyAccountId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'The channel owns its local storefront presentation link; removing it also cascades its anonymous store metrics.',
  },
  {
    table: 'commerce_store_daily_metrics',
    column: 'oxyAccountId',
    scope: 'channel-account',
    action: 'database',
    why: 'Anonymous store metrics: ON DELETE CASCADE from account_storefronts.oxy_account_id when the channel link is removed.',
  },
  {
    table: 'commerce_post_daily_metrics',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: 'Anonymous post metrics: ON DELETE CASCADE from posts.id when the channel post is destroyed.',
  },
  {
    table: 'post_daily_link_metrics',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: 'Anonymous link-click and profile-visit counts: ON DELETE CASCADE from posts.id when the channel post is destroyed.',
  },
  // ---------------------------------------------------------------------------
  // PERFORMED BY POSTGRES. Deleting the channel's posts removes or clears every
  // row below inside the same statement.
  //
  // None of these has a leg, and adding one would be worse than useless: it
  // would re-run work the database has already done, and no check could ever
  // prove it ran — the rows are gone either way by the time anything looks. They
  // are enumerated so that a reader asking "does the cascade cover this" gets an
  // answer with a mechanism attached instead of silence.
  // ---------------------------------------------------------------------------
  {
    table: 'likes',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: 'A like is an edge to a post; with the post gone it has no subject. `ON DELETE CASCADE` on `posts.id`.',
  },
  {
    table: 'post_quality',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: 'A verdict on a post that is gone judges nothing. `ON DELETE CASCADE` on `posts.id`.',
  },
  {
    table: 'quality_signals',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: 'A signal about a post that is gone goes with it. `ON DELETE CASCADE` on `posts.id`.',
  },
  {
    table: 'bookmarks',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why:
      'A bookmark points at a post; a saved-list entry for a destroyed post renders as a hole. ' +
      '`ON DELETE CASCADE` on `posts.id`.',
  },
  {
    table: 'post_films',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why:
      "A catalog film's block, which belongs to the official account's post, never a channel's; were one deleted, " +
      'nothing of the film is left. `ON DELETE CASCADE` on `posts.id`.',
  },
  {
    table: 'film_artwork_stats',
    column: 'filmPostId',
    scope: 'channel-posts',
    action: 'database',
    why:
      "A catalog film's artwork counts, which belong to the official account's film, never a channel's; they go " +
      'with its block. `ON DELETE CASCADE` on `post_films.post_id`.',
  },
  {
    table: 'watch_history',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: "Somebody's place in a channel video. Nothing is left to resume. `ON DELETE CASCADE` on `posts.id`.",
  },
  {
    table: 'playlist_items',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why:
      "A channel post in somebody's playlist. The entry goes, the playlist stays. `ON DELETE CASCADE` on " +
      '`posts.id`.',
  },
  {
    table: 'playlists',
    column: 'coverPostId',
    scope: 'channel-posts',
    action: 'database',
    why:
      "A channel post as the cover of somebody's playlist. The playlist falls back to its first item's " +
      'picture. `ON DELETE SET NULL` on `posts.id`.',
  },
  {
    table: 'post_reply_pins',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: 'The reply a channel post pinned. Nothing is left to pin it under. `ON DELETE CASCADE` on `posts.id`.',
  },
  {
    table: 'post_reply_pins',
    column: 'replyId',
    scope: 'channel-posts',
    action: 'database',
    why:
      "A channel's reply pinned under somebody's post. The pin goes, the post stays. `ON DELETE CASCADE` " +
      'on `posts.id`.',
  },
  {
    table: 'post_creator_hearts',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: "A channel post's hearts on its replies. `ON DELETE CASCADE` on `posts.id`.",
  },
  {
    table: 'post_creator_hearts',
    column: 'replyId',
    scope: 'channel-posts',
    action: 'database',
    why:
      "A heart on a channel's reply under somebody's post. It goes with the reply. `ON DELETE CASCADE` " +
      'on `posts.id`.',
  },
  {
    table: 'post_evaluations',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: 'Shadow claims and results belong to the post. `ON DELETE CASCADE` also removes their topic probabilities.',
  },
  {
    table: 'post_safety_assessments',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: 'A safety assessment is bound to the post material. `ON DELETE CASCADE` removes it with the post.',
  },
  {
    table: 'post_recent_repliers',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: 'A denormalized replier projection for a destroyed post. `ON DELETE CASCADE` on `posts.id`.',
  },
  {
    table: 'topic_affinity_posts',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: 'A trigger-maintained copy of a public post for topic affinity. `ON DELETE CASCADE` on `posts.id`.',
  },
  {
    table: 'topic_affinity_posts',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'database',
    why:
      "Always the author of the row's own post (the trigger copies `posts.oxy_user_id`), so the channel's " +
      'rows go with its posts: `ON DELETE CASCADE` on `topic_affinity_posts.post_id` → `posts.id`.',
  },
  {
    table: 'post_hashtags',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: 'A trigger-maintained hashtag index row for a destroyed post. `ON DELETE CASCADE` on `posts.id`.',
  },
  {
    table: 'post_engagement_ranks',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why:
      'The popular-order row of a destroyed post. No foreign key (`deferredForeignKeys.ts` says why): ' +
      'the AFTER DELETE trigger `posts_engagement_rank_delete` removes it in the deleting statement, ' +
      'the effect an ON DELETE CASCADE on `posts.id` would have.',
  },
  {
    table: 'post_corrections',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why:
      'The public correction trail of a channel post: the superseded bodies of a post that no longer ' +
      "exists. It is the channel's OWN writing, so destroying the channel destroys it — unlike an " +
      'evidence row about the channel, which outlives it. `ON DELETE CASCADE` on `posts.id`.',
  },
  {
    table: 'post_corrections',
    column: 'correctedByOxyUserId',
    scope: 'channel-posts',
    action: 'database',
    why:
      'The human who made a correction — the same promise as `posts.written_by_oxy_user_id` and broken ' +
      'the same way if it survives. It is never served (the trail carries no author, precisely so a ' +
      'channel that did not opt into naming its writers cannot be made to), and nothing may reattribute ' +
      'a correction to its writer on the way out. The column carries no constraint of its own — it is an ' +
      'Oxy account id — so what removes it is the row it sits on: `ON DELETE CASCADE` on ' +
      '`post_corrections.post_id`, hanging off `posts.id`.',
  },
  {
    table: 'polls',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why:
      'The poll the post owned, and with it every `poll_options` and `poll_votes` row, which cascade ' +
      'from `polls.id` in turn. `ON DELETE CASCADE` on `posts.id`.',
  },
  {
    table: 'articles',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: 'Long-form body owned by the post. `ON DELETE CASCADE` on `posts.id`.',
  },
  {
    table: 'post_imports',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why:
      'The import ledger row of a post brought from another platform: its dedupe key, undo scope and ' +
      'provenance. It describes the post and nothing else. `ON DELETE CASCADE` on `posts.id`.',
  },
  {
    table: 'post_imports',
    column: 'oxyUserId',
    scope: 'channel-posts',
    action: 'database',
    why:
      'The author the post was imported for, denormalized from `posts.oxy_user_id`. A ledger row ' +
      'exists only beside its post, so it goes with the post: `post_imports.post_id` is ' +
      '`ON DELETE CASCADE` on `posts.id`.',
  },
  {
    table: 'engagement_outbox',
    column: 'payloadPostId',
    scope: 'channel-posts',
    action: 'database',
    why:
      'A queued engagement projection for a post that will not exist when it drains. It is a real ' +
      'column with `ON DELETE CASCADE` on `posts.id`, so the whole row goes.',
  },
  {
    table: 'post_authorships',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why:
      'The owner (and any collaborator) entries of a destroyed post. `ON DELETE CASCADE` on `posts.id`. ' +
      "The channel as an authorship entry on somebody ELSE's surviving post is a different reference and " +
      'has its own step.',
  },
  {
    table: 'post_mentions',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: 'Who a destroyed post mentioned. `ON DELETE CASCADE` on `posts.id`.',
  },
  {
    table: 'post_recipients',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: 'Who a destroyed private mention was addressed to. `ON DELETE CASCADE` on `posts.id`.',
  },
  {
    table: 'post_media',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why:
      "Media attached to a destroyed post. `ON DELETE CASCADE` on `posts.id`. The BYTES are Oxy's and " +
      "are enumerated in OWNED_BY_OXY — this removes only Mention's reference to them.",
  },
  {
    table: 'post_attachments',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: 'Non-media attachments of a destroyed post. `ON DELETE CASCADE` on `posts.id`.',
  },
  {
    table: 'post_equivalence_members',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why:
      "A destroyed post's membership of a cross-post equivalence cluster. `ON DELETE CASCADE` on " +
      '`posts.id`. The cluster it leaves behind is repaired by `deletePostSubtree`, which reads the ' +
      "cluster ids before the delete for exactly this reason — a channel's post can be the " +
      'PREFERRED member, and losing it silently would leave a surviving variant collapsed forever.',
  },
  {
    table: 'post_source_keys',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: 'The upstream post key of a destroyed post (tweet id, Instagram shortcode, at-URI). `ON DELETE CASCADE` on `posts.id`.',
  },
  {
    table: 'post_transport_copies',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: 'What each transport copy of a destroyed post said. `ON DELETE CASCADE` on `posts.id`.',
  },
  {
    table: 'post_origin_engagement',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: "The origin network's engagement totals for a destroyed post. `ON DELETE CASCADE` on `posts.id`.",
  },
  {
    table: 'post_link_previews',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: 'FEP-8967 link cards a destroyed federated post arrived with. `ON DELETE CASCADE` on `posts.id`.',
  },
  {
    table: 'post_sources',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: 'Cited sources of a destroyed post. `ON DELETE CASCADE` on `posts.id`.',
  },
  {
    table: 'federation_post_imports',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: 'Private import origin of a destroyed post. `ON DELETE CASCADE` on `posts.id`.',
  },
  {
    table: 'federation_post_import_reasons',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: 'Additional import reasons use `ON DELETE CASCADE` on `federation_post_imports.post_id`, whose own FK cascades from `posts.id`.',
  },
  {
    table: 'post_content_variants',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why:
      "The post's own text, in every language rendition — and with it `post_variant_media` and " +
      '`post_variant_alt_texts`, which cascade from the variant. `ON DELETE CASCADE` on `posts.id`.',
  },
  {
    table: 'post_classification_topic_refs',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: 'Stage-B classification topics for a destroyed post. `ON DELETE CASCADE` on `posts.id`.',
  },
  {
    table: 'trend_story_posts',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: "A destroyed post's story memberships. `ON DELETE CASCADE` on `posts.id`.",
  },
  {
    table: 'posts',
    column: 'repostOf',
    scope: 'channel-posts',
    action: 'database',
    why:
      'A boost has an intentionally empty body and renders entirely from its original, so a surviving ' +
      'one is a permanent "unavailable" placeholder — see the header note. `posts.repost_of` is a SELF ' +
      '`ON DELETE CASCADE`, so a boost of a boost goes too, transitively, in one statement. THE CATCH: ' +
      'those rows and their links are gone before any later step could run, so the boosts are CAPTURED ' +
      'into `channel-posts` first, while the links are still live.',
  },
  {
    table: 'posts',
    column: 'quoteOf',
    scope: 'channel-posts',
    action: 'database',
    why:
      'The quoter wrote their own words and keeps them; only the pointer goes. `ON DELETE SET NULL` — ' +
      'the schema makes this decision once for every caller, so there is deliberately no leg here. ' +
      'Anyone looking for one is looking for a second implementation of a rule the database enforces.',
  },
  {
    table: 'posts',
    column: 'parentPostId',
    scope: 'channel-posts',
    action: 'database',
    why:
      'A channel post cannot be replied to, so this set should be EMPTY; `ON DELETE SET NULL` covers it ' +
      'anyway because a cascade is the wrong place to hold an assumption. A reply that survives keeps ' +
      'its text and loses its "replying to" line.',
  },
  {
    table: 'posts',
    column: 'threadId',
    scope: 'channel-posts',
    action: 'database',
    why: 'Same shape as parentPostId: `ON DELETE SET NULL`, the post keeps its own content.',
  },
  {
    table: 'posts',
    column: 'laneId',
    scope: 'channel-lanes',
    action: 'database',
    why:
      "A lane belongs to one publisher and only that publisher's posts carry its id, so these rows are " +
      'inside the deleted set already. `lanes` → `posts.lane_id` is `ON DELETE SET NULL`, so a ' +
      'mis-assigned row belonging to somebody else keeps its content and loses the lane.',
  },
  {
    table: 'lane_mutes',
    column: 'laneId',
    scope: 'channel-lanes',
    action: 'database',
    why:
      "A reader's mute of a lane that no longer exists. `lanes` → `lane_mutes.lane_id` is " +
      '`ON DELETE CASCADE` — note the pair is deliberately asymmetric: the same parent SET NULLs a post ' +
      'and CASCADEs a mute, because a post is content and a mute is a preference about content.',
  },

  // ---------------------------------------------------------------------------
  // Post references NO foreign key can express, DELEGATED to
  // `services/posts/PostDeletionCascade.ts`.
  //
  // That module already owns "what happens to a reference ON a post that is
  // gone" for the live delete route every user hits, and its
  // `POST_REFERENCE_DISPOSITION` is a `Record` over the preflight's probe list —
  // so a reference type added upstream breaks THAT file's build until somebody
  // decides what to do about it. A second implementation of the same decisions
  // destroys exactly that property, because one of the two will be the one
  // nobody remembers to update. `ChannelDeletionService` hands it the whole
  // doomed set and reports these under `delegated` rather than with a count of
  // its own. The manifest still names them, because the inventory has to stay
  // complete whoever performs the write.
  // ---------------------------------------------------------------------------
  {
    table: 'notifications',
    column: 'entityId',
    scope: 'channel-posts',
    action: 'delete-row',
    why:
      'A notification whose subject post is destroyed opens onto nothing when tapped. Polymorphic on ' +
      '`entity_type`, so no foreign key can carry it — DELEGATED, and the delegate matches both `post` ' +
      'and `reply`, which is the bug a `post`-only predicate hid.',
  },
  {
    table: 'content_labels',
    column: 'targetId',
    scope: 'channel-posts',
    action: 'delete-row',
    why:
      'A label on a destroyed post — rows filtered to `target_type = post`. DELEGATED, since a label on ' +
      'a post that is gone is the same reference whoever deleted the post; the channel-scoped rows in ' +
      'the SAME column are a different question and get their own step below.',
  },
  {
    table: 'postgates',
    column: 'postId',
    scope: 'channel-posts',
    action: 'delete-row',
    why:
      'A per-post quote/embed policy has no meaning once the post is gone. `post_id` is plain `text()` ' +
      'with no constraint — a gate is upserted on `post_uri` without proving the post exists — so this ' +
      'is a real leg rather than an FK. DELEGATED.',
  },
  {
    table: 'postgates',
    column: 'postUri',
    scope: 'channel-post-uris',
    action: 'delete-row',
    why: 'The same row reachable by AP uri as well as by id; both keys are swept so a uri-only row cannot survive. DELEGATED.',
  },
  {
    table: 'threadgates',
    column: 'postId',
    scope: 'channel-posts',
    action: 'delete-row',
    why: 'A per-thread reply policy owned by the root post; unconstrained for the same reason as postgates. DELEGATED.',
  },
  {
    table: 'threadgates',
    column: 'postUri',
    scope: 'channel-post-uris',
    action: 'delete-row',
    why: 'The same row reachable by AP uri instead of id; both keys are swept. DELEGATED.',
  },
  {
    table: 'feed_interactions',
    column: 'postUri',
    scope: 'channel-post-uris',
    action: 'delete-row',
    why:
      'Ranking telemetry keyed by post URI rather than by `posts.id`, so no foreign key reaches it. ' +
      'Left behind it would train affinity on removed content. DELEGATED.',
  },
  {
    table: 'reports',
    column: 'reportedId',
    scope: 'channel-posts',
    action: 'retain',
    why:
      'A report about a destroyed post is KEPT, and deleting it would break something rather than merely ' +
      'lose an audit trail. An inbound CrowdSource decision is matched to local rows by ' +
      '`reports.crowd_source_case_id`, and `ModerationDecisionWorker` throws a RETRYABLE ' +
      '`ModerationDecisionDeferredError` when a case resolves to no report — so a decision arriving after ' +
      'the reported post was destroyed would back off and retry until it expired. That reason does not ' +
      'depend on WHO deleted the post, so it cannot have two answers depending on the cause: this follows ' +
      'the live delete path (`POST_REFERENCE_DISPOSITION` in `PostDeletionCascade`), which retains it for ' +
      'exactly this reason. `purgeBlockedDomainContent` DOES delete these, deliberately and differently — ' +
      "it removes a blocked instance's content wholesale and its cascade owns that call; the divergence " +
      'is noted here so a reader does not take this for an oversight. The other side is already designed ' +
      'for a vanished subject: `ModerationDeliveryWorker` closes the report as undeliverable rather than ' +
      'retrying, so the row is stranded by being removed, never by being kept.',
  },
  {
    table: 'moderation_outbox',
    column: 'payloadReportId',
    scope: 'channel-posts',
    action: 'retain',
    why:
      'The delivery job for a report, kept because its report is now kept: with the report surviving there ' +
      'is nothing orphaned, and deleting the job would strand a report at `queued` that nothing will ever ' +
      'deliver. It could not be deleted independently in any case — `payload_report_id` is ' +
      "`ON DELETE CASCADE` on `reports.id`, so the job's lifetime is the report's by construction, which " +
      'is the schema stating this same decision. The one report this cascade still removes is one the ' +
      'channel FILED (`reports.reporter`, which cannot exist — a channel can never be acted as), and even ' +
      'that leaves no stuck job: the cascade takes the job with it, and `deliverReportOutboxEvent` ' +
      'completes an event whose report is gone instead of retrying it.',
  },

  // ---------------------------------------------------------------------------
  // Post references executed HERE, because the preflight has no probe for them
  // and therefore the delegate has no leg for them either.
  // ---------------------------------------------------------------------------
  {
    table: 'postgates',
    column: 'detachedQuoteUris',
    scope: 'channel-post-uris',
    action: 'pull-from-array',
    why:
      'A channel post that quoted somebody and was detached is listed by uri inside THEIR postgate. The ' +
      'row is theirs and stays; only the entry naming a destroyed post goes. NOT delegated — the delegate ' +
      'deletes the postgate rows that BELONG to a doomed post, which is a different question from an ' +
      "entry naming one inside a stranger's row.",
  },
  {
    table: 'applied_moderation_directives',
    column: 'entityId',
    scope: 'channel-posts',
    action: 'retain',
    why:
      'The record that an Oxy directive about a post was carried out here, kept after the post is destroyed: ' +
      'it is the audit of an order (and Oxy acknowledges and reverses it by directive id), not content. ' +
      'Named separately from the account-scoped step: one polymorphic column, two kinds of subject.',
  },
  {
    table: 'post_geo_restrictions',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: 'A territorial restriction is bound to its post. `ON DELETE CASCADE` removes it with the post.',
  },
  {
    table: 'moderation_enforcements',
    column: 'subjectId',
    scope: 'channel-posts',
    action: 'delete-row',
    why:
      'An enforcement record whose subject post is gone. Named `subject_id`, so a scanner keyed on ' +
      '"post_id" misses it — which is exactly why the coverage test keys on id SHAPE and not on a name ' +
      "list. Executed HERE: it is not one of the preflight's probes, so the delegate has no leg for it.",
  },
  {
    table: 'moderation_statements',
    column: 'subjectId',
    scope: 'channel-posts',
    action: 'delete-row',
    why:
      'The statement of reasons Mention owed the author of a post that is now gone, with its pending ' +
      'delivery to Oxy and the events behind it (`ON DELETE CASCADE` from `moderation_statements.id`). Named ' +
      '`subject_id` like the enforcement record it sits beside, and executed HERE for the same reason. ' +
      'Oxy keeps its own immutable copy of every statement it accepted (DSA art. 17 audit), so nothing ' +
      'the author is owed is lost; what goes is Mention’s working copy of a post excerpt.',
  },
  {
    table: 'moderation_statement_events',
    column: 'statementId',
    scope: 'channel-posts',
    action: 'database',
    why: 'ON DELETE CASCADE from `moderation_statements.id`: an event is owed to Oxy only while its statement is.',
  },
  {
    table: 'moderation_outbox',
    column: 'payloadStatementId',
    scope: 'channel-posts',
    action: 'database',
    why: 'ON DELETE CASCADE from `moderation_statements.id`: the delivery job goes with its statement.',
  },
  {
    table: 'repair_fetch_failures',
    column: 'postId',
    scope: 'channel-posts',
    action: 'delete-row',
    why:
      'An admin repair-log row naming a post that no longer exists. Absent from the preflight probes, and ' +
      'therefore from `PostDeletionCascade` too — so this one is executed HERE. It is also the one step ' +
      "that runs AGAINST the schema's own default: `deferredForeignKeys.ts` leaves this column " +
      'unconstrained precisely because an evidence row must outlive its subject, so a USER deleting one ' +
      'post never touches it. An operator destroying a channel wholesale is the other case — the same ' +
      'distinction `purgeBlockedDomainContent` makes — and the set should be empty regardless: the rows ' +
      '`reingestEmptyFederatedPosts` writes are about FEDERATED posts, and a channel is local.',
  },

  // ---------------------------------------------------------------------------
  // The channel's own posts. Deleted AFTER everything above, so that a crash
  // never destroys the ids the steps above are enumerated from.
  // ---------------------------------------------------------------------------
  {
    table: 'moderation_statements',
    column: 'subjectOxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why:
      "Statements of reasons about the channel's own content (a channel authors its posts, so it is the " +
      "statement's subject). Its pending deliveries and events cascade. Oxy keeps its immutable copy.",
  },
  {
    table: 'posts',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: "The channel's posts. The whole point: with the channel gone their only public author is gone.",
  },
  {
    table: 'posts',
    column: 'writtenByOxyUserId',
    scope: 'channel-posts',
    action: 'delete-row',
    why:
      'Carried by the same rows being deleted. It is NEVER used to reattribute a post to its writer: for ' +
      'a channel that did not opt into naming its writers, that would retroactively publish who wrote ' +
      'what — the one promise a channel makes, broken at the moment it is no longer there to answer for ' +
      'it. The column is a plain `text()` Oxy account id with no constraint, so nothing in the database ' +
      'would stop a reattributing UPDATE; this rule is held up by the cascade and by ' +
      '`channelCascadeCoverage.test.ts`, not by the schema.',
  },
  {
    table: 'post_authorships',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'delete-entry',
    why:
      "The channel named as an author on somebody ELSE's surviving post. Its own posts' authorship rows " +
      'cascade with the post (see the `post_authorships.post_id` step); this is the other direction, and ' +
      'the post belongs to a third party so only the entry goes. A channel is refused as a collaborator ' +
      'today, so this should be empty — swept so "should be" is enforced rather than assumed.',
  },
  {
    table: 'post_mentions',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'delete-entry',
    why:
      "Other people's posts that @-mention the channel. The mention is a junction-table row and only " +
      'that row goes — the post is theirs and stays, and the mention would otherwise render a link to an ' +
      'account that no longer resolves.',
  },
  {
    table: 'post_recipients',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'delete-entry',
    why:
      "Other people's private mentions addressed to the channel. Only the address goes — the post is " +
      'theirs and stays, readable by its author and remaining recipients.',
  },

  // ---------------------------------------------------------------------------
  // Lanes.
  // ---------------------------------------------------------------------------
  {
    table: 'lanes',
    column: 'ownerId',
    scope: 'channel-account',
    action: 'delete-row',
    why:
      'Lanes the channel owns. Absent from the preflight probes for posts entirely. Deleting these is ' +
      'what fires the two lane constraints above, so it runs after the mutes have been swept by account.',
  },
  {
    table: 'lane_mutes',
    column: 'laneOwnerOxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why:
      'The same mutes reachable by PUBLISHER rather than by lane. Swept so a mute cannot outlive its lane ' +
      'by either key — the denormalized owner column carries no constraint, so the FK on `lane_id` is not ' +
      'a substitute for it.',
  },
  {
    table: 'lane_mutes',
    column: 'viewerOxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'A channel can never be acted as, so it cannot be a viewer; swept defensively like the other actor-side rows.',
  },

  // ---------------------------------------------------------------------------
  // Federation. Drained FIRST, before anything is told the channel is gone.
  // ---------------------------------------------------------------------------
  {
    table: 'federation_delivery_queue',
    column: 'senderOxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why:
      'Undelivered outbound activities from the channel. They must go BEFORE the actor delete is ' +
      'broadcast, or a queued Create races the Delete and republishes a post on the receiving instance. ' +
      'Queued Deletes stay: a re-run must not cancel the ones an earlier attempt queued.',
  },
  {
    table: 'federated_follows',
    column: 'localUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'Remote accounts following the channel. Read BEFORE deletion to address the Delete(actor) broadcast.',
  },
  {
    table: 'atproto_accounts',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: "The channel's own Bluesky account (docs/bluesky-native.md). Its records cascade.",
  },
  {
    table: 'atproto_records',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'database',
    why: "Records written into the channel's Bluesky repository; `ON DELETE CASCADE` from `atproto_accounts`.",
  },
  {
    table: 'actor_key_pairs',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: "The channel's ActivityPub signing key. Deleted LAST among account rows: outbound deletes are signed with it.",
  },
  {
    table: 'federated_actors',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why:
      'A channel is a LOCAL account, so no anchor row should ever name it — these are written only for ' +
      'remote actors. Swept so that a mislabelled row cannot survive as the last thing pointing at the ' +
      'channel; `federated_actor_fields` cascades from the row.',
  },

  // ---------------------------------------------------------------------------
  // Rows keyed on the channel ACCOUNT. Every one of these is a plain `text()`
  // column holding a foreign service's primary key, so every one of them needs
  // an explicit leg — this block is where the cascade's real work is.
  // ---------------------------------------------------------------------------
  {
    table: 'notifications',
    column: 'entityId',
    scope: 'channel-account',
    action: 'delete-row',
    why:
      'The SAME column holds an oxyUserId when `entity_type` is "profile" (a follow or a poke). A sweep ' +
      'that only ever read it as a post id leaves those rows pointing at a deleted channel.',
  },
  {
    table: 'notifications',
    column: 'recipientId',
    scope: 'channel-account',
    action: 'delete-row',
    why:
      'Notifications addressed to the channel. It has no session to read them — `GET /notifications` ' +
      "expands a reader's operated-channel ids at request time — but the rows are real and must go.",
  },
  {
    table: 'notifications',
    column: 'actorId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'Notifications naming the channel as the actor; the "X posted" row would name an account that will not resolve.',
  },
  {
    table: 'content_labels',
    column: 'targetId',
    scope: 'channel-account',
    action: 'delete-row',
    why:
      'The same polymorphic column holds an oxyUserId when `target_type` is "user": a label applied TO the ' +
      'channel. Nothing else sweeps it — the post-scoped delegate reads the column only as a post id — so ' +
      'a label ON a deleted channel would survive as the last row pointing at it.',
  },
  {
    table: 'content_labels',
    column: 'createdBy',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'Labels the channel applied.',
  },
  {
    table: 'reports',
    column: 'reportedId',
    scope: 'channel-account',
    action: 'retain',
    why:
      'A report ABOUT the channel, kept for the identical reason a report about its post is: the column is ' +
      'polymorphic on `reported_type`, and an inbound CrowdSource decision that resolves to no local ' +
      'report leaves `ModerationDecisionWorker` retrying until it expires. A moderation record about an ' +
      'account is also the last thing an operator wants erased by the account being taken down — the ' +
      'record of why is the point. Named separately from the post-scoped step because the two are ' +
      'different references that happen to share a column, exactly like `notifications.entity_id`.',
  },
  {
    table: 'applied_moderation_directives',
    column: 'entityId',
    scope: 'channel-account',
    action: 'retain',
    why:
      'The record that an Oxy directive (a takedown, an authority order) about the channel was carried out here. ' +
      'Polymorphic on `entity_type` (`post` or `account`). Kept for the same reason as `reports.reportedId`: ' +
      'a moderation record about an account is the last thing the account being taken down should erase, and Oxy ' +
      'reads its acknowledgement (and a later `restore`) against this row.',
  },
  {
    table: 'applied_moderation_directives',
    column: 'authorOxyUserId',
    scope: 'channel-account',
    action: 'retain',
    why:
      'Who an Oxy order about a post was told to (the ack names the author). A channel is that author when its ' +
      'post was the subject; the row is the application-side record of the order, kept with its `entity_id`.',
  },
  {
    table: 'reports',
    column: 'reporter',
    scope: 'channel-account',
    action: 'delete-row',
    why:
      'Reports filed BY the channel; defensive, it cannot act. `moderation_outbox` rows for them cascade ' +
      'from `reports.id`, so the delivery job cannot be stranded.',
  },
  {
    table: 'profile_daily_metrics',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: "Anonymous daily visit counts for the channel's own profile, which is gone.",
  },
  {
    table: 'deck_workspaces',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why:
      "Private Deck state owned by the channel account. Other accounts' workspaces remain theirs, " +
      'including navigation references to a channel whose content has been deleted.',
  },
  {
    table: 'user_settings',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why:
      "The channel's settings row, which carries the writer-disclosure decision. Named in prose rather " +
      "than by its flag: `channelWriterDisclosure.ts` is that flag's one reader, and a gate enforces it. " +
      '`user_settings_label_actions` cascades from the row.',
  },
  {
    table: 'user_settings',
    column: 'privacyRestrictedUsers',
    scope: 'channel-account',
    action: 'pull-from-array',
    why:
      "Another person's privacy settings naming the channel as restricted. Their row is theirs and stays; " +
      'only the entry goes. It carries no id-shaped suffix, so the scanner cannot flag it — the manifest ' +
      'names it anyway, which is what keeps a column no gate can find from being the one nobody swept.',
  },
  {
    table: 'account_follower_daily',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: "The channel's own daily follower-count history (insights).",
  },
  {
    table: 'account_activity_daily',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: "The channel's own daily activity summaries (insights).",
  },
  {
    table: 'account_activity_rollup_accounts',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'Marks the channel for the daily activity rollup; with the channel gone it rolls nothing.',
  },
  {
    table: 'author_follower_snapshots',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'Denormalized follower counts used by feed ranking.',
  },
  {
    table: 'account_quality',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: "The quality judge's note on the channel's own posts.",
  },
  {
    table: 'quality_signals',
    column: 'subjectOxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'Judgements about the channel; signals on its posts also cascade with the posts.',
  },
  {
    table: 'quality_signals',
    column: 'actorOxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'Signals given as the channel; defensive.',
  },
  {
    table: 'author_post_counts',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why:
      "The channel's own post counts, kept by triggers on `posts`. Deleting its posts brings them to zero; " +
      'the row still names the channel, so it goes too.',
  },
  {
    table: 'engagement_outbox',
    column: 'payloadActorOxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'Queued projections whose actor is the channel.',
  },
  {
    table: 'engagement_outbox',
    column: 'payloadPostOwnerOxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'Queued projections whose post owner is the channel.',
  },
  {
    table: 'user_behaviors',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why:
      'A viewer-behaviour row for the channel. It cannot be acted as, so this should be empty; swept ' +
      'defensively. Its `user_behavior_authors`, `user_behavior_topics` and `user_behavior_regions` ' +
      'children cascade from the row.',
  },
  {
    table: 'user_behavior_authors',
    column: 'authorId',
    scope: 'channel-account',
    action: 'delete-entry',
    why:
      "The channel inside ANOTHER viewer's affinity entries (`preferredAuthors`), a child table keyed on " +
      "`authorId`, so the entry is a row. The viewer's own behaviour row is theirs and stays.",
  },
  {
    table: 'user_behaviors',
    column: 'hiddenAuthors',
    scope: 'channel-account',
    action: 'pull-from-array',
    why: "Another viewer's hidden-author list; scrubbed, never deleted. Still a `text[]` column, not a child table.",
  },
  {
    table: 'user_behaviors',
    column: 'mutedAuthors',
    scope: 'channel-account',
    action: 'pull-from-array',
    why: "Another viewer's muted-author list.",
  },
  {
    table: 'user_behaviors',
    column: 'blockedAuthors',
    scope: 'channel-account',
    action: 'pull-from-array',
    why: "Another viewer's blocked-author list.",
  },
  {
    table: 'user_feed_preferences',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why:
      'Feed preferences for the channel; defensive, same reason as user_behaviors. `user_saved_feeds` ' +
      'cascades from the row, which is what reaches the saved descriptors listed in ' +
      'EMBEDDED_CHANNEL_REFERENCES.',
  },
  {
    table: 'mutes',
    column: 'mutedId',
    scope: 'channel-account',
    action: 'delete-row',
    why: "Somebody's mute OF the channel. The row exists only to name that pair, so it dies with the channel.",
  },
  {
    table: 'mutes',
    column: 'userId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'Mutes BY the channel; defensive, it cannot act.',
  },
  {
    table: 'mute_words',
    column: 'userId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'Muted words owned by the channel; defensive.',
  },
  {
    table: 'likes',
    column: 'userId',
    scope: 'channel-account',
    action: 'delete-row',
    why:
      "Likes BY the channel on other people's posts. Their counter moves in the same statement as the " +
      'delete — a surviving post must not keep a count that includes a deleted record.',
  },
  {
    table: 'bookmarks',
    column: 'userId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'Bookmarks owned by the channel.',
  },
  {
    table: 'watch_history',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'What the channel watched while somebody acted as it. It exists only for the channel.',
  },
  {
    table: 'watch_history_settings',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: "Whether the channel's watch history was paused.",
  },
  {
    table: 'playlists',
    column: 'ownerOxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: "The channel's playlists. Their items cascade from the playlist.",
  },
  {
    table: 'bookmark_folders',
    column: 'userId',
    scope: 'channel-account',
    action: 'delete-row',
    why:
      'Bookmark folders owned by the channel. After its bookmarks: the bookmark foreign key does not let ' +
      'a folder go while a bookmark still names it.',
  },
  {
    table: 'event_attendance',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'delete-entry',
    why: 'Remove attendance owned by the deleted account.',
  },
  {
    table: 'event_attendance',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: 'ON DELETE CASCADE on posts.id removes attendance with its event post.',
  },
  {
    table: 'post_subscriptions',
    column: 'subscriberId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'Subscriptions the channel holds.',
  },
  {
    table: 'post_subscriptions',
    column: 'authorId',
    scope: 'channel-account',
    action: 'delete-row',
    why: "Other people's subscriptions to the channel's output; the author they name is gone.",
  },
  {
    table: 'post_recent_repliers',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'delete-entry',
    why:
      "The channel inside another post's replier projection; that post belongs to someone else. The " +
      'projection is a child table, so the entry is a row.',
  },
  {
    table: 'entity_follows',
    column: 'userId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'Hashtag/list follows owned by the channel; defensive.',
  },
  {
    table: 'feed_interactions',
    column: 'userId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'Ranking telemetry attributed to the channel as a viewer; defensive.',
  },
  {
    table: 'feed_likes',
    column: 'userId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'Custom-feed subscriptions held by the channel; defensive.',
  },
  {
    table: 'feed_reviews',
    column: 'reviewerId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'Feed reviews written by the channel; defensive.',
  },
  {
    table: 'feed_generators',
    column: 'createdBy',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'Feed generators the channel registered.',
  },
  {
    table: 'labelers',
    column: 'creatorId',
    scope: 'channel-account',
    action: 'delete-row',
    why:
      'Labeler services the channel created. Their `content_labels` and `labeler_label_definitions` ' +
      'cascade from `labelers.id`, so the labels a deleted service emitted go with it.',
  },
  {
    table: 'pokes',
    column: 'pokerId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'Pokes sent by the channel; defensive.',
  },
  {
    table: 'pokes',
    column: 'pokedId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'Pokes aimed at the channel.',
  },
  // Stories are made and read as oneself, never as a channel, so these are the only places a
  // channel can be named: someone's story mute of it, their close friends, a mention on a story.
  {
    table: 'story_mutes',
    column: 'mutedId',
    scope: 'channel-account',
    action: 'delete-row',
    why: "Somebody's story mute OF the channel. The row exists only to name that pair.",
  },
  {
    table: 'story_close_friends',
    column: 'memberOxyUserId',
    scope: 'channel-account',
    action: 'delete-entry',
    why: "The channel on somebody's close friends list. Only the entry goes; the list is theirs.",
  },
  {
    table: 'story_overlays',
    column: 'mentionedOxyUserId',
    scope: 'channel-account',
    action: 'delete-entry',
    why: "A mention of the channel on somebody's story. The layer goes; the story is theirs and stays.",
  },
  {
    table: 'push_tokens',
    column: 'userId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'A channel has no device and no session, so this must be empty; swept so "must be" is enforced, not assumed.',
  },
  {
    table: 'polls',
    column: 'createdBy',
    scope: 'channel-account',
    action: 'delete-row',
    why:
      'Polls authored by the channel outside its own posts — `polls.post_id` is NULLABLE because the ' +
      'composer creates a poll before its post exists, so an abandoned draft poll has no post to cascade ' +
      'from and is reachable only by its author.',
  },
  {
    table: 'poll_votes',
    column: 'userId',
    scope: 'channel-account',
    action: 'delete-entry',
    why:
      "The channel's vote inside somebody else's poll. Votes are rows, so the entry is a row and the " +
      'poll survives one fewer vote. No counter to repair — the tally is a `GROUP BY`, never a denormalized column.',
  },
  {
    table: 'articles',
    column: 'createdBy',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'Articles authored by the channel.',
  },
  {
    table: 'postgates',
    column: 'createdBy',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'Quote policies the channel set.',
  },
  {
    table: 'threadgates',
    column: 'createdBy',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'Reply policies the channel set; `threadgate_allow_rules` cascades from the row.',
  },
  // Protected communities and their account-owned records. Child rows cascade through FKs.
  {
    table: 'membership_review_audits',
    column: 'operatorOxyUserId',
    scope: 'channel-account',
    action: 'unset-field',
    why: 'The audit records the human operator rather than a channel; scrub any matching deleted identity defensively.',
  },
  {
    table: 'creator_tip_accounts',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: "A channel's tip opt-in exists because of the account; Peable keeps the connected account.",
  },
  {
    table: 'tips',
    column: 'tipperOxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'A tip names the person who paid; Peable retains the payment record.',
  },
  {
    table: 'tips',
    column: 'creatorOxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'A tip names the account that received it; Peable retains the payment record.',
  },
  {
    table: 'tips',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: 'The tip outlives its post: the money moved. `ON DELETE SET NULL` on `posts.id` clears the pointer.',
  },
  {
    table: 'post_promotions',
    column: 'authorOxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'A promotion is a purchase attached to its buyer; Peable retains the fiscal record.',
  },
  {
    table: 'post_promotions',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: 'The promotion of a destroyed post ends with it. `ON DELETE CASCADE` on `posts.id`.',
  },
  {
    table: 'post_promotion_impressions',
    column: 'viewerOxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: "A viewer's row in the impression ledger is about that person.",
  },
  {
    table: 'post_promotion_impressions',
    column: 'promotionId',
    scope: 'channel-posts',
    action: 'database',
    why: 'The ledger of a destroyed promotion. `ON DELETE CASCADE` on `post_promotions.id`.',
  },
  {
    table: 'post_boost_contributions',
    column: 'contributorOxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'A contribution names the person who paid; Peable retains the fiscal record.',
  },
  {
    table: 'post_boost_contributions',
    column: 'postId',
    scope: 'channel-posts',
    action: 'retain',
    why: 'The payer can still withdraw after the post is deleted.',
  },
  {
    table: 'post_boost_pots',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: 'The pot of a destroyed post ends with it, unrefunded. `ON DELETE CASCADE` on `posts.id`.',
  },
  {
    table: 'post_boost_ads',
    column: 'authorOxyUserId',
    scope: 'channel-account',
    action: 'unset-field',
    why: 'Retain the public delivery totals and erase the author identity.',
  },
  {
    table: 'post_boost_ads',
    column: 'payerOxyUserId',
    scope: 'channel-account',
    action: 'unset-field',
    why: 'Retain the public delivery totals and erase the payer identity.',
  },
  {
    table: 'post_boost_contributions',
    column: 'authorOxyUserId',
    scope: 'channel-account',
    action: 'unset-field',
    why: 'Preserve the payer’s withdrawal record without the erased author identity.',
  },
  {
    table: 'post_boost_decisions',
    column: 'requesterOxyUserId',
    scope: 'channel-account',
    action: 'unset-field',
    why: 'Retain the reason codes without the erased requester identity.',
  },
  {
    table: 'post_boost_ads',
    column: 'postId',
    scope: 'channel-posts',
    action: 'retain',
    why: 'Paid delivery evidence survives deletion of the post.',
  },
  {
    table: 'channel_moves',
    column: 'mentionPostId',
    scope: 'channel-posts',
    action: 'retain',
    why: 'The record of a post moved to Allo, kept for the move’s rollback (Allo ADR 0004 §8).',
  },
  {
    table: 'post_boost_decisions',
    column: 'postId',
    scope: 'channel-posts',
    action: 'retain',
    why: 'Statements of reasons survive deletion of the post.',
  },
  {
    table: 'post_boost_impressions',
    column: 'viewerOxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: "A viewer's row in the delivery ledger is about that person.",
  },
  {
    table: 'post_boost_impressions',
    column: 'postId',
    scope: 'channel-posts',
    action: 'database',
    why: 'The ledger of a destroyed post. `ON DELETE CASCADE` on `posts.id`.',
  },
  {
    table: 'membership_billing_receipts',
    column: 'payerOxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'Erase private entitlement evidence when the payer account is deleted; Peable retains fiscal records.',
  },
  {
    table: 'membership_communities',
    column: 'ownerOxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'Remove this account-owned membership record; its dependent rows cascade in PostgreSQL.',
  },
  {
    table: 'community_memberships',
    column: 'memberOxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'Remove this account-owned membership record; its dependent rows cascade in PostgreSQL.',
  },
  {
    table: 'membership_contents',
    column: 'authorOxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'Remove this account-owned membership record; its dependent rows cascade in PostgreSQL.',
  },
  {
    table: 'membership_media',
    column: 'ownerOxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'Remove this account-owned membership record; its dependent rows cascade in PostgreSQL.',
  },
  {
    table: 'membership_poll_votes',
    column: 'voterOxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'Remove this account-owned membership record; its dependent rows cascade in PostgreSQL.',
  },
  {
    table: 'membership_reports',
    column: 'reporterOxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'Remove this account-owned membership record; its dependent rows cascade in PostgreSQL.',
  },
  {
    table: 'account_lists',
    column: 'ownerOxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why:
      'Lists the channel owns; an ownerless list is unreachable and unmanageable. Its members and any ' +
      '`custom_feed_source_lists` rows drawing on it cascade from `account_lists.id`.',
  },
  {
    table: 'account_list_members',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'delete-entry',
    why: "The channel as a MEMBER of somebody else's list; the list is theirs and survives one fewer member.",
  },
  {
    table: 'custom_feeds',
    column: 'ownerOxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why:
      'Custom feeds the channel owns. Their modules, members, source lists, topics, likes and reviews all ' +
      'cascade from `custom_feeds.id`.',
  },
  {
    table: 'custom_feed_members',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'delete-entry',
    why: "The channel as a member of somebody else's feed definition.",
  },
  {
    table: 'starter_packs',
    column: 'ownerOxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'Starter packs the channel owns; members and use records cascade from `starter_packs.id`.',
  },
  {
    table: 'starter_pack_members',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'delete-entry',
    why: "The channel as a member of somebody else's pack.",
  },
  {
    table: 'starter_pack_uses',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'delete-entry',
    why:
      "The channel recorded as having used a pack. The pack's `use_count` is its own column and is " +
      'repaired nowhere — deliberately, since it is a lifetime tally rather than a live membership.',
  },
  {
    table: 'endorsement_outbox',
    column: 'pendingRemoveOwnerId',
    scope: 'channel-account',
    action: 'delete-row',
    why: 'A queued endorsement retraction naming the channel as owner.',
  },
  {
    table: 'endorsement_outbox',
    column: 'pendingRemoveMemberIds',
    scope: 'channel-account',
    action: 'pull-from-array',
    why: "The channel inside another scope's pending-removal list; the row belongs to that scope.",
  },
  {
    table: 'trending',
    column: 'actorIds',
    scope: 'channel-account',
    action: 'pull-from-array',
    why:
      'A trend row naming the channel among its actors. The trend belongs to the term, not the account, so ' +
      'the row survives with one fewer actor. Still a `text[]` column rather than a child table.',
  },
  {
    table: 'account_erasures',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'retain',
    why:
      'The account-erasure ledger (`services/accountErasure`). If Oxy reports a channel account deleted, ' +
      'the row is the record that Mention erased it and the dedupe key for the event. It holds ids and ' +
      "counts, never content, so deleting a channel's content leaves it where it is.",
  },
  {
    table: 'mcp_connections',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why:
      'A Claude connector bound to the channel. `isDelegatedActAsEligibleKind` refuses a channel as a session ' +
      'subject and the OAuth consent screen is authorized against a person, so this must be empty — swept ' +
      'because a row here would be a live credential naming a deleted account.',
  },
  {
    table: 'mcp_connections',
    column: 'activeOxyUserId',
    scope: 'channel-account',
    action: 'unset-field',
    why:
      "A BUNDLE's active account, stored on somebody else's primary connection row. Deleting their " +
      "connection because its active pointer names the channel would revoke a person's connector over an " +
      'account they merely switched to, so the pointer is cleared instead (a retired legacy row, kept ' +
      'until the table is dropped). The one place this cascade NULLs a ' +
      'column itself rather than letting a constraint do it, because there is no constraint: an Oxy ' +
      'account id cannot carry one.',
  },
  {
    table: 'mcp_auth_codes',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why:
      'A short-lived OAuth code minted for the channel; same structural impossibility as the connection ' +
      'above, swept for the same reason. A code outliving its account is a credential nobody can revoke.',
  },
  {
    table: 'mcp_effect_receipts',
    column: 'oxyUserId',
    scope: 'channel-account',
    action: 'delete-row',
    why:
      'A hash-only MCP deduplication receipt bound to the deleted account. It is ' +
      'operational state rather than audit history and cannot protect any future ' +
      'effect once the account itself no longer exists.',
  },
  {
    table: 'stories',
    column: 'sharedPostId',
    scope: 'channel-posts',
    action: 'retain',
    why:
      "Someone else's story that shared a channel's post is the sharer's, not the channel's to destroy, " +
      'and it needs nothing from the post once it is gone: every read resolves the post through its ' +
      'own read gate and draws a missing one as "This clip isn\'t available" until the story comes ' +
      'down. The column carries no foreign key on purpose (`ID_COLUMNS_WITHOUT_FOREIGN_KEY`).',
  },
];

/**
 * Id-shaped columns that do NOT reference an Oxy account or a Mention post, with
 * what each one actually names.
 *
 * This list exists so the coverage test can be exhaustive without being useless:
 * the scanner flags every column whose PROPERTY NAME looks like an id, which is
 * the only way a NEW reference cannot slip past it, and that necessarily catches
 * topic ids, file ids and run ids too. Each is dismissed once, here, in writing.
 */
export const NOT_A_CHANNEL_REFERENCE: ReadonlyMap<string, string> = new Map([
  ['channel_moves.alloPostId', 'An Allo channel message id, in another service.'],
  ['post_boost_ads.withdrawalId', 'Idempotency key for an Oxy billing request.'],
  [
    'post_boost_impressions.adId',
    'Identifies the retained Boost record, not a channel account or post.',
  ],
  [
    'post_evaluation_topics.evaluationId',
    'the shadow evaluation owning this probability; cascades through the evaluation when its post is deleted',
  ],
  ['account_erasures.eventId', 'an Oxy account-event id, not an account or a post'],
  [
    'account_list_members.listId',
    'the AccountList the membership row belongs to; it cascades from the list',
  ],
  ['actor_key_pairs.keyId', "the key pair's own AP key identifier, not an account"],
  ['blocked_domain_purge_runs.runId', 'an admin purge run, not an account'],
  ['blocked_domain_purges.runId', 'an admin purge run'],
  ['blocklist_proposal_observations.proposalId', 'the proposal an observation belongs to'],
  ['blocklist_proposal_run_sources.runRowId', 'the blocklist proposal run row a source belongs to'],
  ['blocklist_proposal_runs.runId', 'a blocklist proposal run'],
  ['content_labels.labelerId', 'the Labeler service that emitted the label'],
  [
    'custom_feed_definition_modules.feedId',
    'the CustomFeed the module belongs to; it cascades from the feed',
  ],
  ['custom_feed_members.feedId', 'the CustomFeed the membership row belongs to'],
  ['custom_feed_source_lists.feedId', 'the CustomFeed drawing on a list'],
  ['custom_feed_source_lists.listId', 'the AccountList a feed draws from'],
  ['custom_feed_topics.feedId', 'the CustomFeed a topic belongs to'],
  ['custom_feed_topics.topicId', 'a topic id'],
  ['endorsement_outbox.sourceId', 'the starter-pack or list id the scope belongs to'],
  ['engagement_outbox.payloadFederationActivityId', 'an ActivityPub activity id'],
  ['engagement_outbox.payloadRelationshipId', 'an Oxy relationship edge id, owned by Oxy'],
  ['entity_follows.entityId', 'a hashtag or list id; entityType is never "user"'],
  [
    'federated_actor_fields.actorId',
    'the FederatedActor row a profile field belongs to; it cascades from the actor',
  ],
  ['federated_actors.publicKeyId', "a remote actor's AP key id"],
  [
    'federated_media_deletions.oxyFileId',
    'an Oxy file id of re-hosted federated media owed a deletion; a channel posts local media',
  ],
  ['federated_media_posters.videoFileId', 'an Oxy file id of a re-hosted federated video'],
  ['federated_media_posters.posterFileId', "an Oxy file id of that video's poster frame"],
  [
    'federated_banner_mirrors.oxyUserId',
    'the Oxy user of a REMOTE account whose banner is mirrored; a channel is a local account and advertises no remote banner',
  ],
  ['federated_banner_mirrors.actorUri', "a remote actor's URI (the banner's provenance)"],
  [
    'federated_actors.instagramGraphUserId',
    "Meta's Instagram user id of a remote account; a channel is a local account",
  ],
  ['federated_follows.activityId', 'the AP activity that created the follow'],
  [
    'post_transport_copies.objectUri',
    "a remote transport's object id for a federated post; a channel's posts are local",
  ],
  [
    'post_transport_copies.actorUri',
    'the remote transport actor that delivered a copy; a channel is a local account',
  ],
  [
    'federated_follows.remoteActorUri',
    "the REMOTE side of a follow edge. A channel is a local account and can never appear here; the channel's " +
      'own rows are deleted by `local_user_id`',
  ],
  [
    'remote_follow_edges.sourceId',
    'a `remote_actor_refs` node of the mirrored REMOTE follow graph (a foreign key); a channel is a local account and is never crawled',
  ],
  [
    'remote_follow_edges.targetId',
    'a `remote_actor_refs` node of the mirrored REMOTE follow graph (a foreign key); our own domains are dropped at ingest',
  ],
  ['remote_graph_crawls.actorUri', 'the REMOTE actor whose follow graph was crawled'],
  [
    'federated_media_cache.oxyFileId',
    'an Oxy S3 file id; the cache is keyed on a remote URL, never on an account',
  ],
  ['federated_media_cache.posterFileId', 'an Oxy S3 file id for an extracted video poster'],
  ['feed_likes.feedId', 'the CustomFeed being subscribed to'],
  ['feed_reviews.feedId', 'the CustomFeed being reviewed'],
  ['gifs.klipyId', 'an upstream GIF provider id'],
  ['gifs.mp4FileId', 'an Oxy file id'],
  ['post_films.licenseId', "a catalog film's license id (CC-BY-4.0), not a row"],
  ['post_films.videoFileId', "an Oxy file id of a catalog film's feature"],
  ['post_films.posterFileId', "an Oxy file id of a catalog film's poster"],
  ['post_films.backdropFileId', "an Oxy file id of a catalog film's backdrop"],
  ['post_films.trailerFileId', "an Oxy file id of a catalog film's preview"],
  ['post_films.titleLogoFileId', "an Oxy file id of a catalog film's title logo"],
  ['post_films.cardLandscapeFileId', "an Oxy file id of a catalog film's landscape card cover"],
  ['post_films.cardPortraitFileId', "an Oxy file id of a catalog film's portrait card cover"],
  [
    'post_films.seriesId',
    "an episode's catalog series (`film_series`, `ON DELETE RESTRICT`), never an account",
  ],
  ['gifs.previewFileId', 'an Oxy file id'],
  [
    'labeler_label_definitions.labelerId',
    'the Labeler service a definition belongs to; it cascades from the labeler',
  ],
  [
    'mcp_auth_codes.clientId',
    'an OAuth client id, which may name a statically configured client with no row',
  ],
  [
    'mcp_auth_codes.redirectUri',
    'the OAuth redirect the code was issued for — a client URL, never a post',
  ],
  [
    'mcp_connections.bundleId',
    'a grouping token; the bundle IS the set of rows sharing it, so there is no parent row',
  ],
  ['mcp_connections.clientId', 'an OAuth client id'],
  ['mcp_effect_receipts.clientId', 'the OAuth client that invoked the external MCP effect'],
  ['mcp_registered_clients.clientId', "the dynamically registered client's own id"],
  [
    'mcp_registered_clients.redirectUris',
    'the OAuth redirects a client registered — client URLs, never posts',
  ],
  [
    'mention_job_application_answers.applicationId',
    'the MentionJobApplication row an answer belongs to; it cascades from the application',
  ],
  [
    'mention_job_application_notes.applicationId',
    'the MentionJobApplication row a note belongs to; it cascades from the application',
  ],
  [
    'mention_job_application_notes.authorOxyUserId',
    'the operator who wrote an internal note on a job application; an organization/project operator, never a channel',
  ],
  [
    'mention_job_applications.applicantOxyUserId',
    "the applicant's Oxy account id; always a `personal` account, never a channel",
  ],
  [
    'mention_job_applications.assignedToOxyUserId',
    'an employer-account operator assigned to review an application; an organization/project operator, never a channel',
  ],
  [
    'mention_job_applications.jobId',
    'the MentionJob row an application belongs to; it cascades from the job',
  ],
  [
    'mention_job_applications.resumeFileId',
    'an Oxy S3 file id for the uploaded resume, not an account',
  ],
  ['gif_cache_file_retirements.oldFileId', 'an Oxy file id the GIF library retired'],
  ['gif_cache_file_retirements.newFileId', 'an Oxy file id the GIF library moved to'],
  [
    'gif_cache_file_retirements.gifId',
    'the GIF library row; SET NULL when it goes, never an account or a post',
  ],
  [
    'moderation_report_evidence_files.reportId',
    'the report the evidence belongs to; it cascades from the report',
  ],
  ['moderation_report_evidence_files.sourceFileId', 'an Oxy file id (or a remote URL)'],
  ['moderation_report_evidence_files.evidenceFileId', "an Oxy file id Mention's application owns"],
  [
    'membership_billing_receipts.communityId',
    'Private membership or Peable evidence identity, never a public post or account; community/tier foreign keys cascade.',
  ],
  [
    'membership_billing_receipts.tierId',
    'Private membership or Peable evidence identity, never a public post or account; community/tier foreign keys cascade.',
  ],
  [
    'membership_billing_receipts.invoiceId',
    'Private membership or Peable evidence identity, never a public post or account; community/tier foreign keys cascade.',
  ],
  [
    'membership_billing_receipts.subscriptionId',
    'Private membership or Peable evidence identity, never a public post or account; community/tier foreign keys cascade.',
  ],
  [
    'membership_billing_receipts.merchantId',
    'Private membership or Peable evidence identity, never a public post or account; community/tier foreign keys cascade.',
  ],
  [
    'membership_billing_receipts.appId',
    'Private membership or Peable evidence identity, never a public post or account; community/tier foreign keys cascade.',
  ],
  [
    'membership_billing_receipts.offerId',
    'Private membership or Peable evidence identity, never a public post or account; community/tier foreign keys cascade.',
  ],
  [
    'membership_billing_receipts.providerPriceId',
    'Private membership or Peable evidence identity, never a public post or account; community/tier foreign keys cascade.',
  ],
  [
    'membership_billing_receipts.paymentIntentId',
    'Private membership or Peable evidence identity, never a public post or account; community/tier foreign keys cascade.',
  ],
  [
    'membership_billing_receipts.providerCustomerId',
    'Private membership or Peable evidence identity, never a public post or account; community/tier foreign keys cascade.',
  ],
  ['creator_tip_accounts.peableAccountId', "Peable's connected account for the creator"],
  ['tips.peableAccountId', "Peable's connected account the tip's session names"],
  ['tips.peableSessionId', "Peable's Checkout Session for the tip"],
  ['tips.peablePaymentIntentId', "Peable's payment for the tip"],
  ['oxy_file_events.eventId', 'an Oxy file-event id'],
  ['oxy_file_events.fileId', 'an Oxy file id'],
  ['oxy_file_captions.fileId', 'an Oxy file id'],
  ['oxy_file_states.fileId', 'an Oxy file id'],
  ['oxy_file_states.lastEventId', 'an Oxy file-event id'],
  ['oxy_file_reference_reconciliations.runId', 'a reconciliation run, not an account'],
  ['oxy_file_reference_sync.fileId', 'an Oxy file id'],
  [
    'oxy_file_reference_sync.entityId',
    'the entity a file reference is owed for — a channel post among them, but the row is the ' +
      'removal its deletion owes Oxy (written by the media triggers on that deletion), so it ' +
      'must outlive the post, never cascade with it',
  ],
  [
    'mention_job_daily_metrics.jobId',
    'the MentionJob row a metrics day belongs to; it cascades from the job',
  ],
  [
    'mention_jobs.authorOxyUserId',
    'who created a job row, for audit only; an organization/project operator, never a channel',
  ],
  [
    'clarity_observation_deletions.observationId',
    "Clarity's own id for a card already gone from Mention, queued for deletion there; not an account or a post",
  ],
  [
    'post_link_previews.clarityObservationId',
    "Clarity's own id for a federated link card stored there, not an Oxy account or a Mention post",
  ],
  [
    'mention_jobs.clarityDocumentId',
    "Clarity's own foreign document id, not an Oxy account at all",
  ],
  [
    'mention_jobs.locationPlaceId',
    "a GeoNames place id from Clarity's gazetteer — a location, not an account or a post",
  ],
  [
    'mention_jobs.employerOxyUserId',
    'the organization/project account a job is published under — jobs are restricted to those two kinds, never a channel',
  ],
  [
    'applied_moderation_directives.statementId',
    "Oxy's id of the statement of reasons the author is told with (a third party's key)",
  ],
  [
    'applied_moderation_directives.supersedesId',
    "the Oxy directive id a `restore` reverses (a third party's key)",
  ],
  [
    'post_geo_restrictions.directiveId',
    "the Oxy directive that made the restriction (Oxy's directive id, the key of `applied_moderation_directives`)",
  ],
  ['moderation_enforcements.caseId', 'a CrowdSource case id; CrowdSource owns cases'],
  ['moderation_enforcements.decisionId', 'a CrowdSource decision id'],
  ['moderation_statements.appealId', 'a CrowdSource appeal id; CrowdSource owns appeals'],
  ['moderation_statements.caseId', 'a CrowdSource case id; CrowdSource owns cases'],
  ['moderation_statements.decisionId', 'a CrowdSource decision id'],
  [
    'moderation_statements.enforcementId',
    'the `moderation_enforcements` row it explains: a real foreign key, SET NULL, never an account or a post',
  ],
  ['moderation_statements.oxyStatementId', "Oxy's id for the statement it accepted"],
  ['moderation_events.caseId', 'a CrowdSource case id'],
  ['moderation_outbox.payloadCaseId', 'a CrowdSource case id'],
  ['moderation_outbox.payloadEventId', 'a CrowdSource event id'],
  ['poll_options.pollId', 'the Poll an option belongs to; it cascades from the poll'],
  ['poll_votes.optionId', 'the option a vote was cast for'],
  [
    'poll_votes.pollId',
    'denormalized from the option so one-vote-per-poll can be a UNIQUE constraint',
  ],
  [
    'post_attachments.attachmentId',
    'an Oxy file id or an external attachment id, never an account',
  ],
  ['post_classification_topic_refs.topicId', 'a topic id'],
  [
    'post_equivalence_members.clusterId',
    'the cross-post equivalence cluster a member belongs to; it cascades from the cluster',
  ],
  [
    'membership_tiers.communityId',
    'A protected membership domain entity, never a public post/account; ON DELETE CASCADE follows its owning community, content or tier.',
  ],
  [
    'membership_tier_benefits.tierId',
    'A protected membership domain entity, never a public post/account; ON DELETE CASCADE follows its owning community, content or tier.',
  ],
  [
    'community_memberships.communityId',
    'A protected membership domain entity, never a public post/account; ON DELETE CASCADE follows its owning community, content or tier.',
  ],
  [
    'community_memberships.tierId',
    'A protected membership domain entity, never a public post/account; ON DELETE CASCADE follows its owning community, content or tier.',
  ],
  [
    'membership_contents.communityId',
    'A protected membership domain entity, never a public post/account; ON DELETE CASCADE follows its owning community, content or tier.',
  ],
  [
    'membership_contents.parentContentId',
    'A protected membership domain entity, never a public post/account; ON DELETE CASCADE follows its owning community, content or tier.',
  ],
  [
    'membership_content_tiers.communityId',
    'A protected membership domain entity, never a public post/account; ON DELETE CASCADE follows its owning community, content or tier.',
  ],
  [
    'membership_content_tiers.contentId',
    'A protected membership domain entity, never a public post/account; ON DELETE CASCADE follows its owning community, content or tier.',
  ],
  [
    'membership_content_tiers.tierId',
    'A protected membership domain entity, never a public post/account; ON DELETE CASCADE follows its owning community, content or tier.',
  ],
  [
    'membership_media.communityId',
    'A protected membership domain entity, never a public post/account; ON DELETE CASCADE follows its owning community, content or tier.',
  ],
  [
    'membership_media.contentId',
    'A protected membership domain entity, never a public post/account; ON DELETE CASCADE follows its owning community, content or tier.',
  ],
  [
    'membership_poll_options.contentId',
    'A protected membership domain entity, never a public post/account; ON DELETE CASCADE follows its owning community, content or tier.',
  ],
  [
    'membership_poll_votes.contentId',
    'A protected membership domain entity, never a public post/account; ON DELETE CASCADE follows its owning community, content or tier.',
  ],
  [
    'membership_poll_votes.optionId',
    'A protected membership domain entity, never a public post/account; ON DELETE CASCADE follows its owning community, content or tier.',
  ],
  [
    'membership_review_audits.reportId',
    'The audit is bound to the protected report and cascades on erasure; it never preserves a separate private evidence copy.',
  ],
  [
    'membership_reports.contentId',
    'A protected membership domain entity, never a public post/account; ON DELETE CASCADE follows its owning community, content or tier.',
  ],
  [
    'membership_media.fileId',
    'An Oxy Files identity, not an account; durable file reference cleanup follows deletion of the media record.',
  ],
  ['post_imports.importBatchId', 'an Oxy Move job id, a grouping token'],
  ['post_imports.sourceId', "the imported item's id on another platform"],
  [
    'post_imports.sourceAccountId',
    'the account the imported item belonged to on another platform (a Telegram channel id, not ours)',
  ],
  ['post_imports.sourceItemId', "the imported item's own id within that foreign account"],
  [
    'post_media.mediaId',
    'an Oxy file id, or a remote URL for federated media the cache never rewrote',
  ],
  ['community_bans.communityOxyUserId', 'an Oxy `community` account; a channel is never one'],
  [
    'community_bans.bannedOxyUserId',
    'the person a community banned from posting in it; a channel never posts in a community ' +
      '(a community post is written as oneself)',
  ],
  ['community_bans.bannedByOxyUserId', "the community's moderator, a person"],
  ['post_variant_alt_texts.mediaId', 'an Oxy file id the localized alt text describes'],
  ['post_variant_alt_texts.variantId', 'the language rendition the alt text belongs to'],
  ['post_variant_media.mediaId', 'an Oxy file id'],
  ['post_variant_media.variantId', 'the language rendition the media belongs to'],
  [
    'posts.communityOxyUserId',
    'the Oxy `community` account (federated or hosted here) a post was written in; a channel is ' +
      'never a community',
  ],
  ['posts.contentArticleId', 'the Article row the post owns, removed by `articles.post_id`'],
  ['posts.contentEventId', 'an event attachment id'],
  ['posts.contentHomiioCaseId', 'a Homiio case id, owned by Homiio'],
  ['posts.contentVibbrEventId', 'a Vibbr event id, owned by Vibbr'],
  ['posts.contentPodcastSyraId', 'a Syra podcast id, owned by Syra'],
  ['posts.contentPollId', 'the Poll row the post owns, removed by `polls.post_id`'],
  ['posts.contentRoomId', 'a Syra live-room id, owned by Syra'],
  ['posts.federationActivityId', 'the AP activity id of a federated post; a channel post is local'],
  [
    'posts.federationActorUri',
    'the remote actor uri of a federated post; never set for a local channel',
  ],
  ['push_tokens.deviceId', 'a device identifier'],
  ['syra_room_licenses.roomId', 'a Syra live-room id, owned by Syra'],
  ['reports.crowdSourceCaseId', 'a CrowdSource case id'],
  ['reports.crowdSourceReportId', 'a CrowdSource report id'],
  ['reports.decisionId', 'a CrowdSource decision id'],
  ['starter_pack_members.packId', 'the StarterPack the membership row belongs to'],
  ['starter_pack_uses.packId', 'the StarterPack that was used'],
  [
    'starter_packs.sourceUri',
    'the remote pack URL an imported pack was mirrored from, not a post uri',
  ],
  ['threadgate_allow_rules.listId', 'the AccountList a `listOnly` rule admits'],
  [
    'threadgate_allow_rules.threadgateId',
    'the Threadgate a rule belongs to; it cascades from the gate',
  ],
  ['topic_stats.topicId', 'a topic id'],
  ['trend_graphs.edges', 'term-to-term co-occurrence edges, not accounts'],
  ['trending.topicId', 'a topic id'],
  ['trending.conceptId', 'a language-independent Oxy concept id'],
  ['trend_story_posts.trendId', 'the retained trend row this membership belongs to'],
  [
    'user_behavior_authors.behaviorId',
    'the UserBehavior row an affinity entry belongs to; it cascades from the row',
  ],
  ['user_behavior_regions.behaviorId', 'the UserBehavior row a region entry belongs to'],
  ['user_behavior_topics.behaviorId', 'the UserBehavior row a topic entry belongs to'],
  ['user_behavior_topics.topicId', 'a topic id'],
  [
    'user_saved_feeds.preferenceId',
    'the UserFeedPreference row a saved feed belongs to; it cascades from the row',
  ],
  ['user_settings.profileMediaSyraPodcastId', 'a Syra podcast id'],
  ['user_settings.profileMediaSyraTrackId', 'a Syra track id'],
  ['user_settings_label_actions.labelerId', 'a subscribed Labeler service'],
  ['playlist_items.playlistId', 'a playlist; it cascades from the playlist'],
  [
    'user_settings_label_actions.settingsId',
    'the UserSettings row a label action belongs to; it cascades from the row',
  ],
  [
    'stories.oxyUserId',
    "a story's author, a person: a story is made as oneself, never as a channel",
  ],
  ['stories.mediaId', 'an Oxy file id'],
  ['story_overlays.storyId', 'a story, which a channel never makes; it cascades from the story'],
  ['story_views.storyId', 'a story, which a channel never makes; it cascades from the story'],
  ['story_likes.storyId', 'a story, which a channel never makes; it cascades from the story'],
  ['story_reactions.storyId', 'a story, which a channel never makes; it cascades from the story'],
  ['story_views.viewerOxyUserId', 'a person who saw a story; a story is read as oneself'],
  ['story_likes.oxyUserId', 'a person who liked a story; a story is read as oneself'],
  ['story_reactions.oxyUserId', 'a person who reacted to a story; a story is read as oneself'],
  ['story_close_friends.ownerOxyUserId', 'the author whose close friends list it is, a person'],
  ['story_mutes.userId', 'the reader who muted the stories, a person'],
  [
    'story_highlights.oxyUserId',
    "a highlight's author, a person: a highlight gathers its author's stories, never a channel's",
  ],
  ['story_highlights.coverStoryId', 'a story, which a channel never makes'],
  ['story_highlights.coverMediaId', 'an Oxy file id'],
  [
    'story_highlight_items.highlightId',
    'a highlight, which a channel never makes; it cascades from the highlight',
  ],
  [
    'story_highlight_items.storyId',
    'a story, which a channel never makes; it cascades from the story',
  ],
  ['story_overlays.mediaId', 'an Oxy file id'],
  [
    'story_poll_votes.overlayId',
    "a story's sticker, which a channel never makes; it cascades from the story",
  ],
  ['story_poll_votes.oxyUserId', 'a person who voted on a story poll; a story is read as oneself'],
  [
    'story_slider_values.overlayId',
    "a story's sticker, which a channel never makes; it cascades from the story",
  ],
  [
    'story_slider_values.oxyUserId',
    'a person who answered a story slider; a story is read as oneself',
  ],
  [
    'story_question_answers.overlayId',
    "a story's sticker, which a channel never makes; it cascades from the story",
  ],
  [
    'story_question_answers.oxyUserId',
    'a person who answered a story question; a story is read as oneself',
  ],
  [
    'story_countdown_reminders.overlayId',
    "a story's sticker, which a channel never makes; it cascades from the story",
  ],
  [
    'story_countdown_reminders.oxyUserId',
    'a person who asked to hear of a countdown; a story is read as oneself',
  ],
  [
    'story_add_yours.responseStoryId',
    'a story, which a channel never makes; it cascades from the story',
  ],
  [
    'story_add_yours.overlayId',
    "a story's sticker, which a channel never makes; it cascades from the story",
  ],
  [
    'story_reveal_unlocks.storyId',
    'a story, which a channel never makes; it cascades from the story',
  ],
  [
    'story_reveal_unlocks.oxyUserId',
    'a person who unlocked a story by replying; a story is read as oneself',
  ],
]);

/**
 * References that live INSIDE a string or a `jsonb` blob, where no column names
 * them.
 *
 * This list exists because the coverage test is structurally blind to them: it
 * enumerates declared COLUMNS, and `author|<oxyUserId>` inside a feed descriptor,
 * or an actor uri inside an ActivityStreams document, is not a column. Saying so
 * out loud is the point — a gate whose blind spot is undocumented gets mistaken
 * for a complete one, and the next person to add an embedded reference has no way
 * to know this file wanted to hear about it.
 *
 * The `engagement_outbox` and `moderation_outbox` payloads are first-class
 * columns (`payload_post_id`, `payload_actor_oxy_user_id`, `payload_report_id`,
 * …), so the gate sees them and they are ordinary cascade steps. The narrowly
 * scoped JSON exceptions are documented in CONVENTIONS.md. Their embedded
 * references, including private Deck navigation, are classified below.
 *
 * Each entry names how the cascade reaches it, or states that it deliberately
 * does not and why that is harmless.
 */
export const EMBEDDED_CHANNEL_REFERENCES: ReadonlyMap<string, string> = new Map([
  [
    'deck_workspaces.state.panels.navigation',
    "Routes and parameters may reference the channel or its posts. REACHED for the channel's own " +
      'workspace through oxyUserId. NOT REACHED for other accounts: navigation history contains no ' +
      'fetched content and resolving a deleted target uses the ordinary unavailable-screen behavior. ' +
      "Rewriting it would change another account's private navigation state.",
  ],
  [
    'federation_delivery_queue.activity_json.actor / .object',
    'The sender actor uri and the post uri inside a queued ActivityStreams document — one of the four ' +
      'genuinely shape-less `jsonb` columns. REACHED twice, from both ends: every row the CHANNEL queued is ' +
      'deleted by `sender_oxy_user_id` before the actor Delete is broadcast, and a row anybody else queued ' +
      'that NAMES a doomed post is cancelled by the delegate (`PostDeletionCascade`), which owns that ' +
      'disposition — pending rows only, since a delivered row is a log entry.',
  ],
  [
    'custom_feed_definition_modules.params.authorIds',
    'A legacy account-source feed can pin the channel by id inside the module `params` blob, which is ' +
      'deliberately shape-less because the MODULE defines it, not the engine. NOT REACHED — projecting it ' +
      'would mean the engine asserting a shape it does not own. Harmless: the source resolves the id ' +
      'through the ordinary author path, which returns nothing once the account is archived, so the feed ' +
      'loses a contributor rather than breaking.',
  ],
  [
    'likes.source / feed_interactions.feed_descriptor / user_saved_feeds.descriptor',
    'Ranking telemetry and saved feeds embed `author|<oxyUserId>` or `lane|<laneId>` inside an opaque ' +
      'descriptor string. NOT REACHED for third-party rows: these are provenance labels, not pointers — ' +
      'nothing dereferences them to render, and a descriptor naming a gone author simply ranks nothing. ' +
      "The channel's OWN rows are deleted outright, `user_saved_feeds` by cascade from the preference row.",
  ],
  [
    'moderation_events.payload / moderation_outbox.payload_decision',
    'A CrowdSource decision names its subject inside a payload §10.11 keeps deliberately LOOSE — ' +
      'projecting it would silently drop whatever a newer CrowdSource added. NOT REACHED, and that agrees ' +
      'with the decision one level up: the `reports` rows these resolve against are RETAINED, so a payload ' +
      'naming a destroyed post is pointing at a report that is still there.',
  ],
  [
    'user_settings.privacy_restricted_users',
    "Another person's settings naming the channel as restricted. SCRUBBED by an explicit " +
      '`pull-from-array` step, because their settings row is theirs and only the entry goes. It is a ' +
      'first-class `text[]` column the manifest names directly, so it is not invisible — only ' +
      'un-flaggable, since `privacyRestrictedUsers` carries no id-shaped suffix.',
  ],
]);

/**
 * Real references to a deleted channel that Mention CANNOT remove, because the
 * row lives on the other side of the Oxy boundary.
 *
 * Enumerated rather than silently omitted. An orphan in Oxy is still an orphan,
 * and the operator closing one needs to know it exists — the blocked-domain
 * purge is the precedent: Mention purges its own half and calls oxy-api's
 * `POST /federation/domain-purge` for Oxy's, because neither side can do the
 * other's work.
 */
export const OWNED_BY_OXY: ReadonlyMap<string, string> = new Map([
  [
    'Account graph membership (`account_members`)',
    'The rows naming who may publish as the channel. Only Oxy can remove them, and only Oxy can enforce ' +
      'the "a channel cannot have zero members" invariant — Mention never sees a member join or leave.',
  ],
  [
    'The channel account itself (`users`, kind: channel)',
    "Deleted via the SDK's `archiveAccount` (a soft archive, not a row removal). Mention has no way to hard-delete it.",
  ],
  [
    'Follow edges to the channel (the Oxy graph)',
    'Following a channel is an ordinary Oxy follow. Mention reads them and never owns them; archiving the ' +
      'account is what stops them resolving.',
  ],
  [
    'Media uploaded by the channel (Oxy S3 assets)',
    "Post media are bare Oxy file ids. Mention deletes the posts that referenced them; the bytes are Oxy's " +
      'to collect and there is no Mention-side call that removes them.',
  ],
  [
    'Blocks involving the channel',
    'Oxy owns block rows and deletes them with the identity — the actor purge makes the same exemption for ' +
      'the same reason, and duplicating it here would be a second authority for one fact.',
  ],
]);
