/**
 * What each `src/scripts/` module's DRIVING SELECT is bounded by.
 *
 * ## Why this exists, and why it is a declaration rather than a scan
 *
 * `isolatedDatabaseFiles.ts` lists the test files that need a private Postgres
 * because they drive a whole-table reconciler. Its companion gate keeps that
 * list from drifting, and says so in its own docblock: it can only catch a new
 * CALLER of a job it already knows about. Finding a NEW job takes a fresh scan
 * of the write path.
 *
 * That scan has now been run twice, and got a different answer each time:
 *
 *  - the first pass looked at `src/services/`, where a global sweep is the
 *    exception, and found eleven;
 *  - the second was prompted by a CI failure, looked at
 *    `src/__tests__/scripts/`, and found **ten** more — an admin one-shot is a
 *    whole-table reconciler by definition, so the gap was a CATEGORY rather than
 *    a set of individual oversights;
 *  - the third re-ran it from IMPORTS instead of from a directory and found
 *    **two more still** — `backfillPostLanguages` and
 *    `backfillCustomFeedDefinitions`, whose suites sit at the top of
 *    `src/__tests__/` and which a directory rule reports as clean.
 *
 * **Three scans, three answers, each bounded by where somebody chose to look.**
 * A fourth scan would be a fourth guess. So membership stops being scanned for
 * and becomes DECLARED: every script a test imports is classified here, once,
 * by whoever gives it that test.
 *
 * ## The discriminator, because the obvious one does not work
 *
 * **Read the DRIVING SELECT, never the write's `where`.** Every one of the
 * twelve updates by primary key — `.where(eq(posts.id, row.id))` — so a grep for
 * unscoped `update`/`delete` finds nothing and reports a clean tree. What is
 * unscoped is the query that CHOSE that id.
 *
 * Two measured shapes make the point in opposite directions:
 *
 *  - `normalizeFederatedText` is the limit case: its filter is the literal
 *    `const POST_SCAN_FILTER = undefined`, so it scans the entire `posts` table.
 *  - `repairPostCounters` reads like a sibling of the twelve and is NOT one:
 *    its page select is narrowed by `inArray(posts.id, scope)`, and its suite
 *    always passes `{ postIds: [...] }`. Bounded BY THE CALLER, which is the
 *    whole distinction.
 *
 * A script that takes a scope but whose test does not pass one is `whole-table`.
 * The classification describes the CALL, not the capability.
 */

/** How a script's row set is bounded when a test drives it. */
export type ScriptScope =
  /**
   * Its driving select names no owner: it pages a whole table. A test that runs
   * it must appear in `ISOLATED_DATABASE_FILES`.
   */
  | 'whole-table'
  /**
   * Bounded by an argument the caller supplies, or it writes nothing at all.
   * Safe on the shared database.
   */
  | 'caller-scoped';

export interface ScriptScopeDeclaration {
  readonly scope: ScriptScope;
  /** Why — the predicate, or the argument that bounds it. */
  readonly reason: string;
}

/**
 * Keyed by the specifier a test imports, relative to `src/scripts/` and without
 * an extension — `backfillQuotedPosts`, `lib/adminScriptSafety`.
 *
 * A script with no test needs no entry: the gate is driven by imports, so an
 * untested script cannot corrupt anybody's rows. The moment it gains a test it
 * must be classified, which is the point at which somebody knows the answer.
 */
export const SCRIPT_SCOPE: Readonly<Record<string, ScriptScopeDeclaration>> = {
  // ── Whole-table. Every one of these has a file in ISOLATED_DATABASE_FILES. ──
  recomputeFederatedEngagement: {
    scope: 'whole-table',
    reason:
      'Pages every federated post by primary key (`federation_activity_id is not null`) and rewrites its like counter from the `likes` rows.',
  },
  migrateGifLibraryToApplicationFiles: {
    scope: 'whole-table',
    reason: "Every gifs row with storage = 'federation_cache', and every post naming its files.",
  },
  backfillFederatedThreadLinks: {
    scope: 'whole-table',
    reason: 'and(isNotNull(federation_in_reply_to), isNull(parent_post_id)) over all posts.',
  },
  normalizeFederatedText: {
    scope: 'whole-table',
    reason: 'POST_SCAN_FILTER is the literal `undefined` — the entire posts table.',
  },
  recoverFederatedDirectMessages: {
    scope: 'whole-table',
    reason: 'Every private or followers-only post with an ActivityPub activity id.',
  },
  repairFederatedMentions: {
    scope: 'whole-table',
    reason: 'Bounded by options.actorUri, which the suite does not pass.',
  },
  backfillThreadRootThreadId: {
    scope: 'whole-table',
    reason: 'Groups every native post by thread_id across the table.',
  },
  migrateThreadFanToChain: {
    scope: 'whole-table',
    reason: 'The same table-wide thread_id grouping, and it reparents what it matches.',
  },
  backfillFederatedHandleQualification: {
    scope: 'whole-table',
    reason: 'Every federated actor, then every variant body authored by one of them.',
  },
  purgeFlattenedRetweets: {
    scope: 'whole-table',
    reason:
      'Every federated post on a REVIEWED BRIDGE whose body is a flattened retweet, and it DELETES them.',
  },
  backfillQuotedPosts: {
    scope: 'whole-table',
    reason: 'Every federated post with a null quote_of whose body renders as `RE: <url>`.',
  },
  backfillLinkedPostQuotes: {
    scope: 'whole-table',
    reason: 'Every post without a quote whose body or link card names one of our hosts.',
  },
  stripRenderedQuoteMarkers: {
    scope: 'whole-table',
    reason:
      'Every variant of every federated post with a LINKED quote whose body still renders `RE: <url>`.',
  },
  stripTrailingHashtagLines: {
    scope: 'whole-table',
    reason: 'Every author rendition, native or federated, whose body contains a `#`.',
  },
  'lib/reconcileVideoMetadata': {
    scope: 'whole-table',
    reason:
      'Scans deduplicated video files across shared and language-variant media, including complete rows, and refreshes every changed reference.',
  },
  backfillMediaByteSize: {
    scope: 'whole-table',
    reason: 'Every media row, in primary-key pages, whose size is still only in the 32-bit column.',
  },
  backfillMediaMetadata: {
    scope: 'whole-table',
    reason:
      'Every post carrying a media row that still lacks intrinsic metadata — dimensions for an ' +
      'Oxy-backed item, orientation/duration for a remote-URL video.',
  },
  reconcileMetaIdentityAndCrossposts: {
    scope: 'whole-table',
    reason:
      'Pages every federated actor against Oxy authority and every ' +
      'federated post, including previously collapsed rows. It takes no scope, because a reconciliation that only fixed the ' +
      "caller's rows would reconcile nothing in production.",
  },
  backfillPostEngagementRanks: {
    scope: 'whole-table',
    reason:
      'Pages every post by primary key, copies each listed one into post_engagement_ranks, and in ' +
      'verify mode repairs every row of that table that disagrees with its post.',
  },
  backfillPostHashtags: {
    scope: 'whole-table',
    reason:
      'Pages every post by primary key and copies the hashtags of each listed one into post_hashtags.',
  },
  backfillBaselineStatus: {
    scope: 'caller-scoped',
    reason:
      'The select that picks the mislabelled posts is bounded by `inArray(posts.id, postIds)`, ' +
      'and its suite always passes the ids it seeded.',
  },
  backfillBodyFacets: {
    scope: 'whole-table',
    reason:
      'Pages every rendition with NULL body_facets by id, stores its facets, and rewrites ' +
      'has_links on every post whose column disagrees with its own renditions, in both directions.',
  },
  repairInstagramReelPosters: {
    scope: 'whole-table',
    reason:
      'Pages every federated actor with instagram_graph_synced_at set, by primary key, and ' +
      'rewrites the media of its Graph-imported posts whose video slot holds the poster.',
  },
  queueFederatedBannerMirrors: {
    scope: 'whole-table',
    reason:
      'Pages every federated actor with a header_url and an oxy_user_id, by primary key, ' +
      'and records a banner mirror for each (and, with retryFailed, re-arms every failed row).',
  },
  backfillUpstreamPostKeys: {
    scope: 'whole-table',
    reason:
      "Walks every keyed transport actor by primary key and keys each one's posts with " +
      'their upstream post key.',
  },
  backfillVariantPostCreatedAt: {
    scope: 'whole-table',
    reason:
      'Walks every rendition by primary key and rewrites post_created_at wherever it disagrees ' +
      'with the post, then builds an index concurrently.',
  },
  pruneFederatedRetention: {
    scope: 'whole-table',
    reason:
      'Walks every public post older than its cutoff by (created_at, id) and deletes the ' +
      'federated ones nothing here depends on; drains the table-wide follow-edge expiry.',
  },
  backfillPostLanguages: {
    scope: 'whole-table',
    reason: 'Its own docblock: "takes no scope — by design, it is a one-shot over" the table.',
  },
  backfillCustomFeedDefinitions: {
    scope: 'whole-table',
    reason: 'isNull(custom_feeds.definition_mode) — every unmigrated feed.',
  },

  // ── Caller-scoped, or read-only. Safe to share the run's database. ──────────
  provisionTipsPeable: {
    scope: 'caller-scoped',
    reason:
      'Touches no Mention table: it talks to Peable through a client the suite supplies (a fake), so it reads and writes no rows here.',
  },
  importOxyCareersJobs: {
    scope: 'caller-scoped',
    reason:
      'listJobsByEmployer(employerOxyUserId) IS the driving select — an import that looked at ' +
      'any other employer could not answer "have I already published this listing". The suite ' +
      'passes a fresh employerOxyUserId per test, so its creates and its skips both stay inside ' +
      'an account no other file has heard of.',
  },
  importBridgedXHistory: {
    scope: 'caller-scoped',
    reason:
      'The driving select is `inArray(federation_activity_id, <the fixture keys>)` — the import ' +
      'only ever asks whether the items it was handed are already held. The suite mints a fresh ' +
      'handle per test, so every key it looks up names statuses no other file has seeded.',
  },
  seedCatalogFilms: {
    scope: 'caller-scoped',
    reason:
      'The suite imports only the pure mediaToSize decision helper and never reaches the database; ' +
      'the script itself reads the catalog films its definitions name (a handful of post_films rows).',
  },
  pruneCatalogAccountFiles: {
    scope: 'caller-scoped',
    reason:
      'The suite imports only the pure unusedFiles decision helper and never reaches the ' +
      'database; the script itself reads every post_films row (a handful) and the post_media ' +
      'rows of the file ids Oxy listed for @mention.',
  },
  importTelegramChannelExport: {
    scope: 'caller-scoped',
    reason:
      'The driving select is findImportsBySourceIds(targetOxyUserId, telegram, <manifest ids>) — ' +
      'the import only asks which of the items it was handed the target already holds. The ' +
      'suite mints a fresh target account per test, so no other file can see its ledger rows.',
  },
  moveChannelToAllo: {
    scope: 'caller-scoped',
    reason:
      'The driving select is the channel account’s own posts (`posts.oxy_user_id = ' +
      '<channel>`), and `findChannelMoves` reads only the ids it was handed. The suite ' +
      'seeds a scoped channel account and a test-only Allo handle, so no other file ' +
      'sees its rows.',
  },
  assertPostgresPopulated: {
    scope: 'caller-scoped',
    reason:
      'Read-only: its whole database surface is a `count(*)` per table, bounded at that ' +
      "table's floor, and it holds no insert, update or delete. Unscoped by table, but " +
      'the rule this list enforces is about rows a test can CORRUPT, and a count writes ' +
      'nothing. Its suite additionally never reaches the counting: it imports the pure ' +
      'evaluatePopulation and passes readings in, so no test drives a query at all.',
  },
  eraseOxyAccount: {
    scope: 'caller-scoped',
    reason:
      'Every select and write is keyed on the one account id the caller passes (ERASE_OXY_USER_ID); ' +
      'the rows it updates on other accounts are the ones whose arrays or pointers name that id.',
  },
  expandFederatedTcoLinks: {
    scope: 'caller-scoped',
    reason: 'and(..., inArray(posts.id, postIds)) when given, and the suite always passes postIds.',
  },
  foldTypedHandleMentions: {
    scope: 'caller-scoped',
    reason: 'and(..., inArray(posts.id, postIds)) when given, and the suite always passes postIds.',
  },
  backfillClarityObservations: {
    scope: 'caller-scoped',
    reason:
      'Its page select is narrowed by `inArray(post_link_previews.post_id, postIds)`, and its suite always passes `{ postIds }`.',
  },
  repairPostCounters: {
    scope: 'caller-scoped',
    reason:
      'The page select is narrowed by inArray(posts.id, postIds) and every write names ids ' +
      'from that page; the suite always passes { postIds: [...] }. The counter-example that ' +
      'shows the class is not "corpus repairs".',
  },
  backfillRepostValues: {
    scope: 'caller-scoped',
    reason:
      'Every select and write is narrowed by `and id in (ids)` when the caller passes `ids`, and the suite always ' +
      "passes its fixtures; it only rewrites a row's own old value into the new one.",
  },
  purgeBlockedDomainContent: {
    scope: 'caller-scoped',
    reason:
      'Takes the domain set as its first argument and the suites pass a fixture-scoped ' +
      'new Set([BLOCKED]), so its writes reach no row another file owns. Its known ' +
      'intermittent failure has a DIFFERENT offender: an unscoped write that is not a job.',
  },
  purgeBlockedDomainPlatformData: {
    scope: 'caller-scoped',
    reason: 'The platform half of the same domain-argument purge, driven the same way.',
  },
  backfillFederatedPostAuthors: {
    scope: 'caller-scoped',
    reason:
      'Its runner IS table-wide, but the suite imports only `resolveAuthorOxyUserId` — a ' +
      'resolver with no database write. The classification describes the call, not the module.',
  },
  reportFederationBlocklistCandidates: {
    scope: 'caller-scoped',
    reason: 'Reads database-wide and writes nothing: it renders a report.',
  },
  reportFederationImportReview: {
    scope: 'caller-scoped',
    reason: 'SELECT-only in a READ ONLY transaction; tests additionally pass their own postIds.',
  },
  reportNodeinfoAuthors: {
    scope: 'caller-scoped',
    reason: 'SELECT-only aggregate counts in a READ ONLY transaction; the suite asserts deltas.',
  },
  reportFollowDivergence: {
    scope: 'caller-scoped',
    reason:
      'Reads every outbound follow row and writes nothing; its suite asserts whole-table ' +
      'counts, so it is also listed in ISOLATED_DATABASE_FILES.',
  },
  evalFeedQuality: {
    scope: 'caller-scoped',
    reason: 'Reads feed_interactions since a cutoff and scores them; no writes.',
  },
  purgeGoneActorContent: {
    scope: 'caller-scoped',
    reason:
      'The suite imports only `purgeOptionsFromEnv`, which reads env. The service it drives is ' +
      'narrowed by inArray(federated_actors.uri, actorUris), and the suite always passes its own.',
  },
  cleanFederatedCustomEmoji: {
    scope: 'caller-scoped',
    reason:
      'The suite imports only the pure planHistoricalEmojiCleanup decision helper and never ' +
      "calls the module's table-wide run entry point.",
  },
  inspectFederatedIdentityCache: {
    scope: 'caller-scoped',
    reason:
      'Read-only counts restricted to the exact actor URI and accounts supplied by the caller.',
  },
  'fixtures/feedQualityLabels': {
    scope: 'caller-scoped',
    reason: 'A fixture module of static labels; it touches no database at all.',
  },

  // ── The `lib/` helpers: primitives, not sweeps. ─────────────────────────────
  'lib/adminScriptLifecycle': {
    scope: 'caller-scoped',
    reason: 'Run-completeness assertions and resource teardown; issues no query of its own.',
  },
  'lib/catalogFilmChanges': {
    scope: 'caller-scoped',
    reason:
      "Compares a catalog film's definition with a row the caller read and formats the changes; issues no query.",
  },
  'lib/filmFileCountries': {
    scope: 'caller-scoped',
    reason:
      "Limits a catalog film's files to its countries through Oxy, one file at a time, over the ids the caller hands it; issues no query.",
  },
  'lib/filmCountryCheck': {
    scope: 'caller-scoped',
    reason:
      "Follows a catalog film's public addresses over HTTP from the machine it runs on and judges the answers; touches no database.",
  },
  'lib/featureSwap': {
    scope: 'caller-scoped',
    reason:
      'Names a rebuilt feature, picks it from a library the caller listed and decides when its ladder is whole; issues no query.',
  },
  'lib/filmEncoding': {
    scope: 'caller-scoped',
    reason:
      "Builds a catalog film's ffmpeg arguments and checks the audio streams of the file it wrote; issues no query.",
  },
  'lib/adminScriptCursor': {
    scope: 'caller-scoped',
    reason: 'Keyset cursor arithmetic over values the caller hands it; issues no query.',
  },
  'lib/adminScriptSafety': {
    scope: 'caller-scoped',
    reason: 'The confirmation guard; reads the command line, writes nothing.',
  },
  'lib/scriptArgs': {
    scope: 'caller-scoped',
    reason: 'Parses a command line and refuses retired variable names; issues no query.',
  },
  'lib/backfillThrottle': {
    scope: 'caller-scoped',
    reason:
      'Window and backpressure pacing on an injected clock; its one write, the stop cursor, is injected in the suite.',
  },
  'lib/adminDeletionPreflight': {
    scope: 'caller-scoped',
    reason: 'Probes references for ONE named id supplied by the caller.',
  },
  'lib/repairFetchFailureLog': {
    scope: 'caller-scoped',
    reason: "Appends to the caller's own failure log rows, keyed by the ids it was given.",
  },
  announceFederationHandles: {
    scope: 'caller-scoped',
    reason:
      'Its suite injects every dependency (in-memory store, fake account pages and senders) and ' +
      'touches no database. In production the driving select pages the local accounts with ' +
      'accepted inbound ActivityPub follows (federated_follows) only for ' +
      'FEDERATION_HANDLE_DOMAIN_ACCOUNTS=all, and it writes no row: the record is a Redis hash.',
  },
  moveFederationAccounts: {
    scope: 'caller-scoped',
    reason:
      'Its suite injects every dependency (in-memory store, fake account pages, sender and ' +
      'target check) and touches no database. In production the driving select pages the local ' +
      'accounts with accepted inbound ActivityPub follows (federated_follows) only for ' +
      'MOVE_ACCOUNTS=all, and it writes no row: the record is a Redis hash.',
  },
  // The repo-ROOT scripts/lib, not src/scripts: the import regex matches any
  // `../`-depth, so the root helper lands here under the same key shape.
  'lib/jevOwnedPg.mjs': {
    scope: 'caller-scoped',
    reason:
      'The owned-cluster guards behind scripts/test-jev-owned-pg.sh: identity, url and path ' +
      "validation, injected filesystem/process probes, and a check of postgres-js's lazy " +
      'options before any query. No driving select over user data and no write; its only ' +
      'server contact is the SHOW data_directory/listen_addresses identity proof its caller runs.',
  },
};
