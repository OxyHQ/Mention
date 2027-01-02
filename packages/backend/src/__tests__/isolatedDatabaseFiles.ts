/**
 * Test files that must run against their OWN throwaway Postgres database.
 *
 * The suite shares ONE database for the whole run: `vitest.globalSetup.ts`
 * creates it before any worker exists and every worker inherits the same
 * `DATABASE_URL`. That is fine for a file that only touches rows it inserted —
 * which is nearly all of them, because the fixtures scope their writes to ids
 * they generated.
 *
 * It is NOT fine for a file that invokes a BACKGROUND JOB. A job's whole purpose
 * is to page over a table and rewrite, delete or publish whatever it finds; it
 * has no owner scope, and correctly so — in production the table belongs to it.
 * Under one shared database that same sweep reaches rows another test file
 * seeded milliseconds earlier, in a different worker, with no relationship to
 * the job at all. The damage lands on the VICTIM: the offending file goes green
 * while some unrelated suite reports a `23505`, a row that vanished, or a
 * `status` that changed under it. One such collision survived a full session of
 * narrowing before the shared database was identified as the cause.
 *
 * The fix is to remove the concurrent writers, not the globalness: each file
 * below gets a private database in `src/__tests__/setup.ts`, so its job sweeps a
 * table nothing else can see. Adding a scope parameter to a production job so a
 * test can call it narrowly is explicitly NOT the fix — it changes shipped code
 * to serve the harness, and the parameter would be wrong (unset) in the one
 * place it matters.
 *
 * Cost: one `createTestDatabase()` per listed file, paid by twenty-one files out
 * of ~500.
 *
 * ## How this list was built, and what would keep it complete
 *
 * By scanning for UNSCOPED DRIZZLE WRITES — an `update`/`delete` whose `where`
 * names no owner, or a `select` whose predicate is a status alone — and NOT by
 * looking for job-sounding names. A `Reconcil|Dispatch|Sweep|Job|Scheduler`
 * sweep finds nine of the original eleven and provably misses
 * `PostClassificationService.processQueue`, which contains none of those
 * substrings and whose two writers are called `markEmptyPosts` and
 * `classifyBatch`.
 *
 * `src/__tests__/isolatedDatabaseCoverage.test.ts` is what keeps membership
 * ASSERTABLE rather than remembered: it scans every `*.test.ts` for calls to the
 * entry points named below and fails, naming the file, if a caller is missing
 * here. That gate cannot discover a job it has never been told about — only a
 * fresh scan of the write path can — but it does guarantee that no new CALLER of
 * a known one slips in unlisted.
 *
 * ## THE SECOND SCAN, and what it says about the first
 *
 * The gate's limitation is not hypothetical: a twelfth job
 * (`backfillFederatedThreadLinks`) surfaced as an intermittent CI failure —
 * `run incomplete: unresolved=1`, green on two neighbouring commits, so it read
 * as a flake — and the gate could not have found it, exactly as it said.
 *
 * The scan that followed found **ten**, not one. Every `*.test.ts` was checked
 * for a call into a module whose DRIVING SELECT names no owner, and the answer
 * clusters almost entirely in `src/__tests__/scripts/`: an admin one-shot is a
 * whole-table reconciler BY DEFINITION, so the ten are less a set of oversights
 * than one category the first pass did not look in. The first list was built
 * from `src/services/`, where a global sweep is the exception; `src/scripts/` is
 * where it is the rule.
 *
 * **The discriminator is the DRIVING SELECT, never the write's `where`.** Every
 * one of these ten updates by primary key — `.where(eq(posts.id, row.id))` reads
 * perfectly scoped in isolation. What is unscoped is the query that CHOSE that
 * id. `normalizeFederatedText` is the limit case and worth remembering as the
 * shape: its filter is the literal `const POST_SCAN_FILTER = undefined`, so it
 * scans the entire `posts` table, and its suite runs it in write mode.
 *
 * Two entries are also a correction to work that landed hours earlier:
 * `backfillFederatedHandleQualification` and `backfillQuotedPosts` were ported
 * to Postgres with new real-rows suites, and those suites call them with
 * `dryRun: false` against the shared database. Adding a global reconciler to
 * the suite is what creates one of these; it is not a pre-existing condition.
 */

/** One test file that cannot share the run's database. */
export interface IsolatedDatabaseFile {
  /**
   * Path relative to `packages/backend/`, matched as a suffix of the absolute
   * `testPath` vitest reports.
   */
  readonly path: string;
  /**
   * The job entry point this file calls. `isolatedDatabaseCoverage.test.ts`
   * scans for exactly these, so the string is load-bearing, not documentation.
   */
  readonly jobEntryPoint: string;
  /** What that entry point rewrites, and therefore what it can reach. */
  readonly reason: string;
}

export const ISOLATED_DATABASE_FILES: readonly IsolatedDatabaseFile[] = [
  {
    path: 'src/__tests__/routes/paidBoost.test.ts',
    jobEntryPoint: 'retryBoostWithdrawalRequests',
    reason: 'Dispatches every requested Boost withdrawal in the test database.',
  },
  {
    path: 'src/__tests__/services/topicObservationReporter.test.ts',
    jobEntryPoint: 'TopicObservationReporter',
    reason:
      'Reads the LATEST trend batch of the whole table, and replaces the table to seed it, so ' +
      'a shared database would exchange batches between this file and the trending suites.',
  },
  {
    path: 'src/__tests__/scripts/reportFollowDivergence.test.ts',
    jobEntryPoint: 'reportFollowDivergence',
    reason:
      'Counts every outbound follow row in the database against Oxy, so another ' +
      "file's follows would be part of the counts this file asserts.",
  },
  {
    path: 'src/__tests__/scripts/pruneFederatedRetention.test.ts',
    jobEntryPoint: 'pruneFederatedRetention',
    reason:
      'Walks every old public post and deletes the federated ones nothing references, and ' +
      'drains the table-wide follow-edge expiry; it truncates its tables between tests.',
  },
  {
    path: 'src/__tests__/services/membershipMediaDrafts.test.ts',
    jobEntryPoint: 'expireMembershipMediaDrafts',
    reason:
      'Expires unattached upload drafts globally; concurrent unrelated fixture uploads must not enter its deletion candidates.',
  },
  {
    path: 'src/__tests__/scripts/backfillPostEngagementRanks.test.ts',
    jobEntryPoint: 'backfillPostEngagementRanks',
    reason:
      'Walks every post by id and copies or repairs post_engagement_ranks for every listed one, so ' +
      "another file's posts are in its ranges, and its repair would remove the stale side rows " +
      '`popularEngagementBands.test.ts` writes on purpose.',
  },
  {
    path: 'src/__tests__/scripts/backfillPostHashtags.test.ts',
    jobEntryPoint: 'backfillPostHashtags',
    reason:
      'Walks every post by id and copies the hashtags of every listed one, locking each ' +
      "range FOR SHARE while it does, so another file's posts are in its ranges and its locks.",
  },
  {
    path: 'src/__tests__/socialFeedEvidence.db.test.ts',
    jobEntryPoint: 'networkEngagementExistsSql',
    reason:
      'Seeds 10000 unrelated posts and ANALYZEs the posts table to verify an activity-driven plan. The fixture must not enter concurrent global feed candidate pools or change their planner statistics.',
  },
  ...[
    'src/__tests__/exploreNegativeIntent.db.test.ts',
    'src/__tests__/exploreFeed.test.ts',
    'src/__tests__/mtn/exploreCandidateGatheringStatementBudget.test.ts',
  ].map((path) => ({
    path,
    jobEntryPoint: 'exploreSource.gather',
    reason:
      'Explore reads all eligible posts in its time window. Concurrent fixture inserts ' +
      'change the ranked cohort between direct SQL and engine calls, invalidating exact ' +
      'score-order and lossless-pagination assertions; each file must own its candidate pool.',
  })),
  {
    path: 'src/__tests__/services/trendTopic.db.test.ts',
    jobEntryPoint: 'getTrendTopic',
    reason:
      'Reads the LATEST trend batch of the whole table and seeds its own batch to be it. ' +
      'Under a shared database a parallel suite batch would be the topic answer, and its own ' +
      'trending assertions would read this file’s fixture batch.',
  },
  {
    path: 'src/__tests__/services/trendingBatchWrite.test.ts',
    jobEntryPoint: 'calculateTrending',
    reason:
      'Calculates trends from every eligible post and invokes cleanupOldTrends across the ' +
      'whole table. Its batch-timestamp teardown can also match a parallel suite row created ' +
      'in the same millisecond; the entire writer suite needs its own database.',
  },
  ...[
    'src/__tests__/mtn/forYouCandidateGatheringStatementBudget.test.ts',
    'src/__tests__/mtn/forYouLanguageEndToEnd.test.ts',
    'src/__tests__/forYouCandidateSources.test.ts',
  ].map((path) => ({
    path,
    jobEntryPoint: 'gatherGlobalLane',
    reason:
      'Global candidate discovery reads every eligible post. Concurrent suites can add ' +
      'reply candidates whose parent hydration changes the measured final-page assembly cost; ' +
      'the fixture must own its entire candidate pool without changing production query scope.',
  })),
  {
    path: 'src/__tests__/services/engagementProjections.test.ts',
    jobEntryPoint: 'reconcileEngagementProjections',
    reason:
      'Repairs `post_recent_repliers` for every post whose projection disagrees with ' +
      'its reply rows — so a post another file just replied to is a candidate, and the ' +
      'repair inserts the replier row that file was about to insert (`23505`).',
  },
  {
    path: 'src/__tests__/services/engagementWritePath.test.ts',
    jobEntryPoint: 'dispatchEngagementOutbox',
    reason:
      'Claims and completes due `engagement_outbox` rows regardless of which post they ' +
      'belong to, so it consumes events another file enqueued and expects to still be pending.',
  },
  {
    path: 'src/__tests__/services/moderation/moderationOutboxRetry.test.ts',
    jobEntryPoint: 'dispatchModerationOutbox',
    reason:
      'Same shape on `moderation_outbox`: it leases whatever is due across the whole ' +
      'table and drives it to delivered or dead-lettered.',
  },
  {
    path: 'src/__tests__/services/moderation/moderationReconciliation.test.ts',
    jobEntryPoint: 'reconcileModerationReports',
    reason:
      'Sweeps every `queued`/`delivery_failed` report in the database and re-derives its ' +
      'missing outbox event, so it materialises rows for reports it did not create.',
  },
  {
    path: 'src/__tests__/services/scheduledPostPublisher.test.ts',
    jobEntryPoint: 'publishDuePosts',
    reason:
      'Flips EVERY `status:scheduled` post whose time has come to `published`, running the ' +
      'full publish pipeline on it. A scheduled post another file seeded is published out ' +
      'from under it.',
  },
  {
    path: 'src/__tests__/services/scheduledThreadPublication.test.ts',
    jobEntryPoint: 'publishDuePosts',
    reason:
      'The second caller of the same due-post sweep — the thread half of it. Two files, one ' +
      'entry point, and both need their own database for the same reason.',
  },
  {
    path: 'src/__tests__/followerSnapshotJob.test.ts',
    jobEntryPoint: 'runSnapshotSweep',
    reason:
      'Takes no arguments: it samples recently-active local authors database-wide, least ' +
      'recently snapshotted first, and writes an `author_follower_snapshots` row per author — ' +
      'so any author another file just posted as becomes a sample.',
  },
  {
    path: 'src/__tests__/services/federation/blocklistProposals.test.ts',
    jobEntryPoint: 'runBlocklistProposalSweep',
    reason:
      'Rewrites the whole open-proposal ledger: opens, reopens and closes `blocklist_proposals` ' +
      'rows for every domain in the report. The injectable poll bounds which domains are ' +
      'CONSIDERED, never which stored rows are rewritten.',
  },
  {
    path: 'src/__tests__/db/expiry.test.ts',
    jobEntryPoint: 'sweepExpiredRows',
    reason:
      'Deletes expired rows from a whole table in batches. Its targets include `notifications`, ' +
      '`trending` and `engagement_outbox` — tables several other files seed.',
  },
  {
    path: 'src/__tests__/services/federation/blockedDomainPurgeReconciler.test.ts',
    jobEntryPoint: 'reconcileBlockedDomainPurges',
    reason:
      'Drives every `blocked_domain_purges` row toward `purged` and appends run rows, so it ' +
      'advances purge state another file staged and left pending.',
  },
  {
    /**
     * The entry the original list predates, and the one that argues for scanning
     * writes rather than names.
     *
     * `processQueue` runs TWO unscoped writers over `posts` — the most-shared
     * table in the suite:
     *
     *   - `markEmptyPosts` (`PostClassificationService.ts:194`) updates
     *     `classificationStatus='classified'` on EVERY pending row with no
     *     content variant, with no owner term in the `where` at all.
     *   - `classifyBatch` (`:213`) selects on the same unscoped `UNCLASSIFIED`
     *     predicate plus `hasVariantSql()` / `status='published'` /
     *     `repost_of is null`, takes the `BATCH_SIZE` OLDEST rows across the whole
     *     database, and writes classification results onto whatever it picked up.
     *
     * `markEmptyPosts` is `private`, so a gate keyed on ITS name would find zero
     * callers, pass forever and protect nothing. The public cycle is the entry
     * point, and the blast radius is `processQueue` entire.
     *
     * Its docstring says "Bounded to the pending set." That is TRUE, and it is
     * not a caller bound — the pending set is every pending post in the
     * database, not the calling file's. An audit asking "does it bound its
     * work?" gets a yes and moves on. Same shape as
     * `runBlocklistProposalSweep` accepting an injectable poll and so reading as
     * scoped: a bound that is real, but is not the caller's.
     */
    path: 'src/__tests__/services/postClassification.test.ts',
    jobEntryPoint: 'processQueue',
    reason:
      'Runs the classification cycle: `markEmptyPosts` marks every pending text-less post in ' +
      'the database classified, and `classifyBatch` claims the oldest unclassified published ' +
      'posts database-wide and writes results onto them.',
  },

  /*
   * ── THE ADMIN ONE-SHOTS ─────────────────────────────────────────────────────
   *
   * Everything below reconciles a WHOLE TABLE, because that is what an admin
   * one-shot is for. Each updates by primary key, so the write reads scoped; the
   * SELECT that chose the key does not.
   */
  {
    path: 'src/__tests__/services/federationThreadLinking.test.ts',
    jobEntryPoint: 'backfillFederatedThreadLinks',
    reason:
      'Scans `and(isNotNull(federation_in_reply_to), isNull(parent_post_id))` — every federated ' +
      'orphan in the table — and UPDATEs `parent_post_id`/`thread_id` on what it can resolve. ' +
      'The one that surfaced this class: a foreign orphan it cannot resolve makes the run ' +
      'report `unresolved=1` and throw, which reads as a flake in THIS file.',
  },
  {
    path: 'src/__tests__/scripts/normalizeFederatedText.test.ts',
    jobEntryPoint: 'normalizeStoredText',
    reason:
      'The limit case: its filter is the literal `const POST_SCAN_FILTER = undefined`, so it ' +
      'scans the ENTIRE `posts` table and rewrites variant bodies, media alt text and spoiler ' +
      'text. The suite calls it with `dryRun: false`.',
  },
  {
    path: 'src/__tests__/scripts/reconcileBlockedDomains.test.ts',
    jobEntryPoint: 'reconcileBlockedDomains',
    reason:
      'Its candidate set is every domain in the COMMITTED blocklist policy, and for each it ' +
      "deletes that domain's posts and actor rows. Another file's federated post from a " +
      'blocked domain is a candidate, and the run also writes the shared purge ledger.',
  },
  {
    path: 'src/__tests__/scripts/recoverFederatedDirectMessages.test.ts',
    jobEntryPoint: 'recoverFederatedDirectMessages',
    reason:
      'Scans every private and followers-only ActivityPub post in the table and rewrites the ' +
      'visibility (and recipients) of whatever its re-fetched note says is a direct message.',
  },
  {
    path: 'src/__tests__/scripts/repairFederatedMentions.test.ts',
    jobEntryPoint: 'repairFederatedMentions',
    reason:
      'Its candidate filter is bounded by `options.actorUri` — which the suite does not pass, so ' +
      'the scan is every federated post there is, and it rewrites `post_content_variants.body` ' +
      'on whatever it decides is malformed.',
  },
  {
    path: 'src/__tests__/scripts/backfillThreadRootThreadId.test.ts',
    jobEntryPoint: 'backfillThreadRootThreadId',
    reason:
      'Groups every native post by `thread_id` across the table and stamps `thread_id` onto the ' +
      'roots it finds — so a thread another file is mid-way through seeding is a group.',
  },
  {
    path: 'src/__tests__/scripts/migrateThreadFanToChain.test.ts',
    jobEntryPoint: 'migrateThreadFanToChain',
    reason:
      'The same table-wide `thread_id` grouping, and it REPARENTS what it matches: it writes ' +
      '`parent_post_id` on continuations to convert a fan into a chain.',
  },
  {
    path: 'src/__tests__/connectors/atproto/accountSync.test.ts',
    jobEntryPoint: 'syncFollowedAtprotoAccounts',
    reason:
      'Selects every followed atproto actor that is due (and every unfinished history ' +
      'backfill) across `federated_actors` and stamps `last_outbox_sync_at` / the ' +
      "`outbox_backfill_*` columns of whatever it selected, another file's actors included.",
  },
  {
    path: 'src/__tests__/services/federation/followReopensBackfill.db.test.ts',
    jobEntryPoint: 'syncRecentOutboxBackfills',
    reason:
      'Walks the next due actors of `federated_actors`, followed or not, and writes the ' +
      "`outbox_backfill_*` columns of whatever it selected, another file's actors included.",
  },
  {
    path: 'src/__tests__/connectors/remoteGraphMirror.test.ts',
    jobEntryPoint: 'syncRemoteGraphMirror',
    reason:
      'Crawls every followed actor that is due and expires every remote follow edge with ' +
      "an unknown end across `remote_follow_edges`, another file's actors and edges included.",
  },
  {
    path: 'src/__tests__/scripts/backfillFederatedHandleQualificationRows.test.ts',
    jobEntryPoint: 'backfillFederatedHandleQualification',
    reason:
      'Reads every `federated_actors` row, then every `post_content_variants` body whose post is ' +
      'authored by one of them, and rewrites the bodies it can qualify. The suite runs it with ' +
      '`dryRun: false`.',
  },
  {
    path: 'src/__tests__/scripts/purgeFlattenedRetweetsRows.test.ts',
    jobEntryPoint: 'purgeFlattenedRetweets',
    reason:
      'Selects every federated post on a reviewed bridge whose body is a flattened retweet and ' +
      'DELETES it. A foreign row from a bridge host entering the scan would be destroyed outright, ' +
      "and the counters this file asserts would describe another suite' posts.",
  },
  {
    path: 'src/__tests__/scripts/backfillQuotedPostsRows.test.ts',
    jobEntryPoint: 'backfillQuotedPosts',
    reason:
      'Selects every federated post with a null `quote_of` whose body renders as `RE: <url>` and ' +
      'UPDATEs `quote_of` on it. Its suite mocks `signedFetch` to answer with a quote for ANY ' +
      "candidate, so a foreign row entering the scan is linked to this file's fixture.",
  },
  {
    path: 'src/__tests__/scripts/backfillLinkedPostQuotes.test.ts',
    jobEntryPoint: 'backfillLinkedPostQuotes',
    reason:
      'Selects every post without a quote whose body or link card names one of our hosts and UPDATEs ' +
      "`quote_of` on it, so a shared database would rewrite other suites' posts mid-assertion and " +
      'count them here.',
  },
  {
    path: 'src/__tests__/scripts/stripRenderedQuoteMarkersRows.test.ts',
    jobEntryPoint: 'stripRenderedQuoteMarkers',
    reason:
      'Selects every variant of every federated post with a LINKED quote whose body still renders ' +
      '`RE: <url>`, and REWRITES that body. A foreign row entering the scan would have its text ' +
      'edited mid-assertion, and the marker is removed only when it names the quoted post — so a ' +
      "shared database would also make the counters this file asserts describe other suites' rows.",
  },
  {
    path: 'src/__tests__/scripts/stripTrailingHashtagLinesRows.test.ts',
    jobEntryPoint: 'stripTrailingHashtagLines',
    reason:
      'Selects every author rendition whose body contains a `#` and REWRITES the ones ending in ' +
      'hashtag lines. A foreign row entering the scan would have its text edited mid-assertion, ' +
      "and the counters this file asserts would describe other suites' rows.",
  },
  {
    path: 'src/__tests__/scripts/backfillMediaMetadataRows.test.ts',
    jobEntryPoint: 'backfillMediaMetadata',
    reason:
      'Pages over every post carrying media that still lacks intrinsic metadata and REWRITES its ' +
      'whole content graph (a transactional delete-then-insert of `post_media`). It takes no ' +
      "scope, because a repair that only fixed the caller's rows would repair nothing in " +
      'production, and its suite runs it with `dryRun: false`. Sharing a database it would eat ' +
      "the deliberately dimensionless fixtures `videosFeed.test.ts` seeds to prove the lane's " +
      '`width > 0 AND height > 0` filter — replacing their media rows mid-assertion, and making ' +
      "this file's own `scanned`/`updated` counts describe other suites' posts.",
  },
  {
    path: 'src/__tests__/scripts/reconcileMetaIdentityAndCrossposts.test.ts',
    jobEntryPoint: 'reconcileMetaIdentityAndCrossposts',
    reason:
      'Pages every federated actor and every unclustered federated post in the table — it takes no ' +
      "scope, because a reconciliation that only fixed the caller's rows would reconcile nothing " +
      'in production. Its suite runs it with `dryRun: false`, so on a shared database the live ' +
      "pass would record identity claims against other suites' actors and cluster their posts " +
      'mid-assertion.',
  },
  {
    path: 'src/__tests__/services/oxyFiles/fileReferenceSync.test.ts',
    jobEntryPoint: 'drainFileReferenceSync',
    reason:
      "Drains the WHOLE `oxy_file_reference_sync` outbox — every pair any suite's post, " +
      'GIF or banner write marked — deciding and settling rows, so on a shared database it ' +
      "would settle other suites' marks and count their calls as its own.",
  },
  {
    path: 'src/__tests__/services/oxyFiles/fileReferenceReconciliation.test.ts',
    jobEntryPoint: 'runFileReferenceReconciliation',
    reason:
      'Sends every entity type’s WHOLE inventory (every post’s media in a shard, every GIF, ' +
      'every banner) and replays every removal answered since it began, so its counts are ' +
      "other suites' rows and its replay re-marks their pairs.",
  },
  {
    path: 'src/__tests__/scripts/migrateGifLibraryToApplicationFiles.test.ts',
    jobEntryPoint: 'migrateGifLibraryToApplicationFiles',
    reason:
      'Moves every GIF still stored in the federation cache and rewrites every post naming ' +
      "its old files, so a GIF another suite inserted would be moved under that suite's feet.",
  },
  {
    path: 'src/__tests__/services/federatedMediaDeletion.test.ts',
    jobEntryPoint: 'drainFederatedMediaDeletions',
    reason:
      "Drains the WHOLE `federated_media_deletions` outbox — every file any suite's post " +
      'deletion queued — re-checking references and settling rows, so on a shared database ' +
      "it would decide other suites' files.",
  },
  {
    path: 'src/__tests__/connectors/instagram/instagramDedupe.test.ts',
    jobEntryPoint: 'repairInstagramReelPosters',
    reason:
      'Runs `repairInstagramReelPosters`, which walks EVERY federated actor the Graph sync has ' +
      'synced and asks the (mocked) Graph API for each one, in actor-id order — so on a shared ' +
      "database another suite's synced actor would consume this file's mocked listing and its " +
      'posts could be rewritten mid-assertion.',
  },
  {
    path: 'src/__tests__/services/federatedBannerMirror.test.ts',
    jobEntryPoint: 'runFederatedBannerMirrors',
    reason:
      'Claims due rows from the WHOLE `federated_banner_mirrors` table, and runs ' +
      '`queueFederatedBannerMirrors`, which pages EVERY federated actor advertising a banner — ' +
      "so on a shared database it would mirror other suites' rows and queue their actors.",
  },
  {
    path: 'src/__tests__/scripts/backfillUpstreamPostKeys.test.ts',
    jobEntryPoint: 'backfillUpstreamPostKeys',
    reason:
      'Walks EVERY keyed transport actor (bird.makeup, kilogram.makeup, Bridgy Fed, ' +
      'atproto) and keys all of its posts — so on a shared database it would key other ' +
      "suites' posts.",
  },
  {
    path: 'src/__tests__/scripts/backfillVariantPostCreatedAtRows.test.ts',
    jobEntryPoint: 'backfillVariantPostCreatedAt',
    reason:
      'Walks EVERY rendition in `post_content_variants` and rewrites `post_created_at` ' +
      'wherever it disagrees with the post, then builds an index CONCURRENTLY — which waits ' +
      'for every transaction older than itself, so on a shared database it would stall on ' +
      "other suites' open transactions as well as rewrite their rows.",
  },
  {
    path: 'src/__tests__/scripts/backfillBodyFacetsRows.test.ts',
    jobEntryPoint: 'backfillBodyFacets',
    reason:
      'Pages every rendition in `post_content_variants` whose `body_facets` is NULL, stores them, ' +
      'and rewrites `has_links` on every post whose column disagrees with its renditions — in ' +
      'production it takes no scope, so its suite runs it with `dryRun: false` over the whole ' +
      'table, where it would eat the deliberately-disagreeing rows ' +
      '`routes/searchPosts.test.ts` seeds to prove `has:links` reads the column, not the body.',
  },

  /*
   * ── THE TWO THE SECOND SCAN ALSO MISSED ─────────────────────────────────────
   *
   * Found only when the scan was re-run from IMPORTS rather than from a
   * directory. Both drive an admin one-shot and neither lives under
   * `src/__tests__/scripts/`, so a rule keyed on that directory would have
   * reported clean — the same search-space error the second scan had just
   * diagnosed, repeated one level up. `scriptScope.ts` exists so a third one
   * cannot arrive this way.
   */
  {
    path: 'src/__tests__/backfillPostLanguages.test.ts',
    jobEntryPoint: 'backfillPostLanguages',
    reason:
      'Pages every post whose classification is missing or below ' +
      '`BASELINE_CLASSIFIER_VERSION` and writes languages onto each. Its own docblock says it ' +
      '"takes no scope — by design", and the suite calls it with `batchSize` only.',
  },
  {
    path: 'src/__tests__/backfillCustomFeedDefinitions.test.ts',
    jobEntryPoint: 'backfillCustomFeedDefinitions',
    reason:
      'Its filter is `isNull(custom_feeds.definition_mode)` — every unmigrated feed in the ' +
      'table — and it stamps a definition onto each. The suite calls it with no arguments.',
  },
  {
    path: 'src/__tests__/nodeinfoPostCountBudget.test.ts',
    jobEntryPoint: 'measureNodeinfoStatistics',
    reason:
      'Counts every public published post and every federated row in `posts`; a post another ' +
      'file inserts between its before and after measurements moves the exact deltas it asserts.',
  },
  {
    path: 'src/__tests__/db/reportNodeinfoAuthors.test.ts',
    jobEntryPoint: 'reportNodeinfoAuthors',
    reason:
      'Counts distinct authors and posts across the whole `posts` table; its exact author and ' +
      "post counts include any row another file's fixture inserted.",
  },
  {
    path: 'src/__tests__/qualityStore.db.test.ts',
    jobEntryPoint: 'AccountQualityReviewJob',
    reason:
      'Reads again, rewrites and removes whichever account notes are oldest and due in the ' +
      "whole table, and counts the rows left, so another file's notes would move both.",
  },
];

/**
 * Whether `testPath` names a file that must get its own database.
 *
 * Matched as a path SUFFIX so it holds for any checkout, worktree or CI
 * workspace root. The stored paths carry their full `src/__tests__/…` prefix, so
 * a suffix match cannot be satisfied by a same-named file elsewhere in the tree.
 *
 * @param testPath Absolute path of the test file, as `expect.getState()` reports it.
 */
export function needsIsolatedDatabase(testPath: string): boolean {
  const normalized = testPath.replace(/\\/g, '/');
  return ISOLATED_DATABASE_FILES.some((entry) => normalized.endsWith(`/${entry.path}`));
}
