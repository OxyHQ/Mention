/**
 * The federation layer: `actor_key_pairs`, `federated_actors` (+ its profile
 * fields), `federated_follows`, the remote follow-graph mirror
 * (`remote_actor_refs`, `remote_follow_edges`, `remote_graph_crawls`), `federated_media_cache`,
 * `federation_delivery_queue`.
 *
 * ## `actor_key_pairs` holds no private key
 *
 * The table used to carry `private_key_pem`, the secret half of the key that
 * signed a user's outbound ActivityPub requests, as plaintext. Signing moved to
 * oxy-api (`connectors/activitypub/crypto.ts` calls `signViaOxy`) and nothing
 * read the column afterwards, so migration 0061 dropped it: a key Mention does
 * not use is only something a database dump or backup could leak.
 *
 * ## The schema does not normalize text, and that is deliberate
 *
 * A `trim` on these fields would be worse than nothing —
 * it strips the ends of a string and does nothing to the newline inside a display
 * name, which is the actual bug. Normalization belongs to the three ingest paths
 * that must strip HTML and decode entities BEFORE normalizing. Nothing is added
 * back here; a CHECK would reject production rows during the backfill and turn a
 * silent normalization into a 500.
 */

import { sql, type SQL } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { createdAt, generatedId, inList, timestamptz, updatedAt } from '@oxy.so/db';

/**
 * The external networks an actor can belong to.
 *
 * `instagram-graph` is an Instagram account Oxy resolved through Meta's Graph API
 * (Business Discovery) because no ActivityPub bridge could answer for it. Its
 * `uri` is `instagram-graph:<ig-user-id>`; it has no inbox, no outbox and is read
 * only by the pull-based Instagram connector (`connectors/instagram/`).
 */
export const FEDERATION_PROTOCOLS = ['activitypub', 'atproto', 'instagram-graph'] as const;

/** The outcome of the last Instagram Graph post sync of an actor. */
export const INSTAGRAM_GRAPH_SYNC_RESULTS = [
  'ok',
  'not_business',
  'identity_mismatch',
  'error',
  'deadline',
] as const;

/** ActivityPub actor types Mention accepts. */
export const FEDERATED_ACTOR_TYPES = [
  'Person',
  'Service',
  'Application',
  'Group',
  'Organization',
] as const;

/** `FederatedOutboxBackfillState.status`. */
export const OUTBOX_BACKFILL_STATUSES = ['pending', 'complete', 'unavailable', 'failed'] as const;

/** `FederatedFollow.direction`. */
export const FOLLOW_DIRECTIONS = ['outbound', 'inbound'] as const;

/** `FederatedFollow.status`. */
export const FOLLOW_STATUSES = ['pending', 'accepted', 'rejected'] as const;

/** `FEDERATED_MEDIA_CACHE_STATES`. */
export const FEDERATED_MEDIA_CACHE_STATES = ['pending', 'cached', 'evicted', 'failed'] as const;

/** `DeliveryStatus`. */
export const DELIVERY_STATUSES = ['pending', 'delivered', 'failed'] as const;

/**
 * `actor_key_pairs` — the PUBLIC half of the RSA key a local user's outbound
 * ActivityPub requests are signed with. One per user. The private half lives in
 * oxy-api, which does the signing; a row here also marks the account as a local
 * federated actor (`hasActorKeyPair`).
 */
export const actorKeyPairs = pgTable('actor_key_pairs', {
  id: generatedId(),
  /** An Oxy account id — no foreign key. One keypair per user. */
  oxyUserId: text().notNull().unique('actor_key_pairs_oxy_user_id_key'),
  publicKeyPem: text().notNull(),
  /** The advertised `keyId` URI (`https://<domain>/ap/users/<name>#main-key`). */
  keyId: text().notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * The Bridgy Fed host a Bluesky account bridged into ActivityPub lives under
 * (`connectors/shared/bridgyActor.ts` re-exports it). It is part of
 * `federated_actors_known_bluesky_idx`'s predicate, so it is a constant here.
 */
export const BRIDGY_FED_BSKY_DOMAIN = 'bsky.brid.gy';

/** The largest post history the atproto backfill reads for an account nobody here follows. */
export const ATPROTO_CHEAP_HISTORY_POSTS = 200;

type FederatedActorPredicateColumns = {
  protocol: AnyPgColumn;
  domain: AnyPgColumn;
  oxyUserId: AnyPgColumn;
  suspended: AnyPgColumn;
  lastOutboxSyncAt: AnyPgColumn;
  postsCount: AnyPgColumn;
  outboxBackfillStatus: AnyPgColumn;
};

/**
 * A Bluesky account known here — native (`protocol = 'atproto'`) or bridged
 * (`domain = 'bsky.brid.gy'`), linked to an Oxy user, not suspended: the
 * predicate of `federated_actors_known_bluesky_idx`, and of the query it serves.
 *
 * Rendered as LITERALS, never bind parameters: a partial index is usable only
 * when the planner can prove the query's predicate implies the index's, and
 * postgres.js prepares statements, so after five executions Postgres may plan
 * a generic plan in which a parameter proves nothing.
 */
export function knownBlueskyActorSql(t: FederatedActorPredicateColumns): SQL {
  return sql`(${t.protocol} = 'atproto' or ${t.domain} = ${sql.raw(`'${BRIDGY_FED_BSKY_DOMAIN}'`)}) and ${t.oxyUserId} is not null and ${t.suspended} = false`;
}

/**
 * An atproto account whose post history is unfinished and small enough to read
 * on discovery: linked, not suspended, synced once, at most
 * {@link ATPROTO_CHEAP_HISTORY_POSTS} posts — the predicate of
 * `federated_actors_atproto_cheap_history_idx`. Literals, for the reason
 * {@link knownBlueskyActorSql} gives.
 */
export function atprotoCheapHistorySql(t: FederatedActorPredicateColumns): SQL {
  return sql`${atprotoHistoryDueSql(t)} and ${t.lastOutboxSyncAt} is not null and ${t.postsCount} > 0 and ${t.postsCount} <= ${sql.raw(String(ATPROTO_CHEAP_HISTORY_POSTS))}`;
}

/**
 * An atproto account whose post history is unfinished: linked, not suspended,
 * never backfilled or left `pending`/`failed`. Literals, for the reason
 * {@link knownBlueskyActorSql} gives.
 */
export function atprotoHistoryDueSql(t: FederatedActorPredicateColumns): SQL {
  return sql`${t.protocol} = 'atproto' and ${t.oxyUserId} is not null and ${t.suspended} = false and (${t.outboxBackfillStatus} is null or ${t.outboxBackfillStatus} in ('pending', 'failed'))`;
}

/**
 * `federated_actors` — a remote account Mention knows about.
 *
 * `uri` is the actor's stable protocol id: the AP actor URI, or the DID for an
 * atproto actor. Both connectors key their upserts on it.
 */
export const federatedActors = pgTable(
  'federated_actors',
  {
    id: generatedId(),
    protocol: text({ enum: FEDERATION_PROTOCOLS }).notNull().default('activitypub'),
    uri: text().notNull().unique('federated_actors_uri_key'),
    username: text().notNull(),
    domain: text().notNull(),
    /** `<username>@<domain>`. Unique — the webfinger handle. */
    acct: text().notNull().unique('federated_actors_acct_key'),
    /**
     * A CACHE of Oxy's `canonicalAcct` for this source (`wired@x.com` for a
     * `mastox.eu` bridge actor), written only from `/federation/identities/resolve`.
     * Mention never derives it and never decides identity or equivalence from
     * it; Oxy is the authority (OxyHQ/oxy#1253). Readers use its domain for
     * transport routing (Instagram Graph), post-body handle qualification and
     * cross-post network provenance.
     *
     * Deliberately separate from `domain`, which stays the host that delivered
     * the activity: the domain policy, the blocklist intelligence and the purge
     * scripts all key off that, and moving it onto `x.com` would make a real
     * moderation decision about the bridge invisible to them.
     *
     * NOT unique: two transports of one upstream account share a value.
     */
    networkAcct: text(),
    /**
     * The account's HTML profile page on its origin: the ActivityPub actor's
     * `url` (`https://mastodon.social/@x`), where `uri` is the actor document
     * that only redirects a browser there. Written on every ActivityPub upsert,
     * and only when it is an https page on the actor's own host
     * (`actorProfilePageUrl`); NULL otherwise, for every other protocol, and for
     * rows not refreshed since the column existed. The web shell names it as a
     * federated profile's `rel=canonical`; a NULL keeps the canonical on Mention.
     */
    url: text(),
    summary: text(),
    avatarUrl: text(),
    headerUrl: text(),
    /**
     * AP inbox. Required in practice for AP actors, optional on the schema
     * because atproto actors have none — they are read through the AppView and
     * never delivered to over ActivityPub.
     */
    inboxUrl: text(),
    outboxUrl: text(),
    sharedInboxUrl: text(),
    followersUrl: text(),
    followingUrl: text(),
    publicKeyPem: text(),
    publicKeyId: text(),
    type: text({ enum: FEDERATED_ACTOR_TYPES }).notNull().default('Person'),
    manuallyApprovesFollowers: boolean().notNull().default(false),
    discoverable: boolean().notNull().default(true),
    /**
     * The ActivityPub actor's `indexable`, as the origin stated it: Mastodon's
     * opt-IN to search. NULL is "no statement" — a server or a release that never
     * sends it, an actor not yet refreshed since the column existed, and every
     * protocol that has no such flag (atproto, Instagram).
     *
     * Stored as said, never as decided: `federatedSearchOptOutSql` in
     * `actorRepository.ts` is where it is read, and where an ActivityPub actor's
     * NULL counts as "not indexable" (Mastodon's own rule for a remote account).
     */
    indexable: boolean(),
    /**
     * The account hides itself from signed-out readers — Bluesky's
     * `!no-unauthenticated` self-label. Logged-out viewers get neither the
     * profile nor its posts, and search engines are one of them.
     */
    requiresSignIn: boolean().notNull().default(false),
    memorial: boolean().notNull().default(false),
    suspended: boolean().notNull().default(false),
    featuredUrl: text(),
    featuredTagsUrl: text(),
    /** `alsoKnownAs` — a scalar list of URIs, never joined. */
    alsoKnownAs: text().array(),
    /**
     * The actor URI this account MOVED to, only once the target lists this actor
     * in its `alsoKnownAs` (`recordRemoteMove`): from a verified inbound `Move`,
     * or from the actor's own `movedTo` on a refresh. A refresh that no longer
     * announces one clears it (the move was cancelled). NULL for an account that
     * never moved.
     */
    movedTo: text(),
    remoteCreatedAt: timestamptz(),
    /**
     * Remote aggregate counts, stored as the remote reports them. UNVERIFIABLE
     * by construction — they are the remote instance's numbers about its own
     * account, not a count of anything in this database, which is exactly why
     * they are NOT copied onto `posts.stats_*`.
     *
     * NULL is UNKNOWN, and is not 0: the remote hid the collection, advertised
     * none, or has never been read successfully. A real zero is stored as 0.
     */
    followersCount: integer(),
    followingCount: integer(),
    postsCount: integer(),
    /** The Oxy account minted for this actor (Oxy type `'federated'`). */
    oxyUserId: text(),
    lastFetchedAt: timestamptz(),
    /**
     * The cooldown stamp behind the "silent sticky outage" in `AGENTS.md`: once
     * written, an empty first sync becomes permanent until it is cleared.
     */
    lastOutboxSyncAt: timestamptz(),

    // ── `outboxBackfill` subdocument ──
    // The post-history backfill of BOTH pull protocols. An ActivityPub actor
    // walks its outbox (`outbox_url` set, cursor = the next page URL); an
    // atproto actor walks `app.bsky.feed.getAuthorFeed` (`outbox_url` and
    // `outbox_backfill_outbox_url` NULL, cursor = the AppView's opaque cursor).
    // Each protocol's candidate query selects only its own actors.
    outboxBackfillStatus: text({ enum: OUTBOX_BACKFILL_STATUSES }),
    outboxBackfillOutboxUrl: text(),
    outboxBackfillCursorUrl: text(),
    outboxBackfillCursorItemOffset: integer().notNull().default(0),
    outboxBackfillProcessedCount: integer().notNull().default(0),
    outboxBackfillImportedCount: integer().notNull().default(0),
    outboxBackfillExistingCount: integer().notNull().default(0),
    outboxBackfillPageCount: integer().notNull().default(0),
    outboxBackfillLockedUntil: timestamptz(),
    outboxBackfillLastRunAt: timestamptz(),
    outboxBackfillCompletedAt: timestamptz(),
    outboxBackfillLastError: text(),

    // ── atproto profile-graph sync ──
    //
    // Two stamps, not one, because they answer different questions and a single
    // column cannot do both: `lastAtprotoGraphSyncAt` is the COOLDOWN (when the
    // work last completed) and `atprotoGraphSyncStartedAt` is the LEASE (a run is
    // in flight, and since when). Collapsing them loses the ability to tell a
    // finished sync from a crashed one, which is what makes the lease reclaimable
    // after `ATPROTO_GRAPH_SYNC_LOCK_TTL_MS` instead of wedging the actor forever.
    //
    // Viewing any atproto profile can trigger this, and several public
    // profile-feed requests across several tasks arrive at once — so the claim is
    // a conditional UPDATE on these columns and the row count IS the answer. It
    // is deliberately NOT the `outbox_backfill_locked_until` lease beside it:
    // that one governs post import, this one governs starter-pack and custom-feed
    // resolution, and sharing a column would make either job silently starve the
    // other.
    lastAtprotoGraphSyncAt: timestamptz(),
    atprotoGraphSyncStartedAt: timestamptz(),

    // ── Instagram Graph post sync ──
    //
    // The same cooldown + lease pair as the atproto graph sync above, for the
    // pull-only Instagram connector: an Instagram identity (a kilogram bridge
    // actor whose `network_acct` is on instagram.com, or an `instagram-graph`
    // actor) has its posts read from Meta's Graph API, and several profile views
    // plus the periodic job can reach one actor at once. Deliberately NOT
    // `last_outbox_sync_at`: the ActivityPub outbox sync of a kilogram actor stamps
    // that one, and sharing it would let either sync starve the other.
    // `instagram_graph_last_result` keeps a "not a business account" answer, which
    // is stable for weeks, from being re-asked on every cooldown.
    instagramGraphSyncedAt: timestamptz(),
    instagramGraphSyncStartedAt: timestamptz(),
    instagramGraphLastResult: text({ enum: INSTAGRAM_GRAPH_SYNC_RESULTS }),
    /**
     * The Instagram user id (Business Discovery `id`) this actor's username
     * answered with on its first successful Graph sync. A username can be
     * released and re-registered by someone else; from then on a sync whose
     * answer carries a different id is refused (`identity_mismatch`) instead of
     * importing a stranger's posts under this actor's identity. For an
     * `instagram-graph` actor it equals the id in its URI.
     */
    instagramGraphUserId: text(),
    /**
     * How many media items of this account's history a sync has walked (newest
     * first) without stopping at known posts; NULL before any. A follow backfill
     * walks until this reaches `INSTAGRAM_GRAPH_FOLLOW_BACKFILL_LIMIT` (or the
     * listing ended: stored as that limit), then only looks for what is new.
     */
    instagramGraphHistoryDepth: integer(),

    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'federated_actors_protocol_check',
      sql`${t.protocol} in (${sql.raw(inList(FEDERATION_PROTOCOLS))})`,
    ),
    check(
      'federated_actors_type_check',
      sql`${t.type} in (${sql.raw(inList(FEDERATED_ACTOR_TYPES))})`,
    ),
    check(
      'federated_actors_instagram_graph_last_result_check',
      sql`${t.instagramGraphLastResult} is null or ${t.instagramGraphLastResult} in (${sql.raw(inList(INSTAGRAM_GRAPH_SYNC_RESULTS))})`,
    ),
    check(
      'federated_actors_outbox_backfill_status_check',
      sql`${t.outboxBackfillStatus} is null or ${t.outboxBackfillStatus} in (${sql.raw(inList(OUTBOX_BACKFILL_STATUSES))})`,
    ),
    unique('federated_actors_domain_username_key').on(t.domain, t.username),
    index('federated_actors_protocol_idx').on(t.protocol),
    index('federated_actors_domain_idx').on(t.domain),
    // HTTP-signature verification resolves an actor by the key id in the header.
    index('federated_actors_public_key_id_idx')
      .on(t.publicKeyId)
      .where(sql`${t.publicKeyId} is not null`),
    // `refreshStaleActors()` scans oldest-fetched first.
    index('federated_actors_last_fetched_at_idx').on(t.lastFetchedAt),
    // The backfill worker's claim query.
    index('federated_actors_backfill_claim_idx').on(
      t.outboxBackfillStatus,
      t.outboxBackfillLockedUntil,
    ),
    // Resolving an actor from the Oxy account it is linked to.
    index('federated_actors_oxy_user_id_idx')
      .on(t.oxyUserId)
      .where(sql`${t.oxyUserId} is not null`),
    // Exact-acct cache inspection (`scripts/inspectFederatedIdentityCache.ts`).
    index('federated_actors_network_acct_idx')
      .on(t.networkAcct)
      .where(sql`${t.networkAcct} is not null`),
    // The Jetstream handlers' in-memory set of Bluesky accounts known here,
    // re-read every five minutes (`findKnownBlueskyAccounts`). Keyed by every
    // column that read returns, so it is an index-only scan of ~485k entries
    // instead of a bitmap heap scan of the whole ~1 GB table (117k blocks per
    // read on production, 2026-11-28).
    index('federated_actors_known_bluesky_idx')
      .on(t.uri, t.oxyUserId)
      .where(knownBlueskyActorSql(t)),
    // The cheap half of the atproto history backfill's candidates
    // (`findAtprotoHistoryBackfillCandidates`), in the order it takes them: a
    // few thousand rows walked in order instead of every atproto row sorted.
    index('federated_actors_atproto_cheap_history_idx')
      .on(sql`${t.outboxBackfillLastRunAt} asc nulls first`, t.id)
      .where(atprotoCheapHistorySql(t)),
  ],
);

/**
 * `federated_actor_fields` — the remote profile's `<name, value>` metadata rows
 * (Mastodon's verified links table).
 */
export const federatedActorFields = pgTable(
  'federated_actor_fields',
  {
    id: generatedId(),
    actorId: text()
      .notNull()
      .references(() => federatedActors.id, { onDelete: 'cascade' }),
    /** Preserves the order the remote profile lists them in. */
    position: integer().notNull(),
    name: text().notNull(),
    value: text().notNull(),
    /** Set when the remote instance verified the link (`rel=me`). */
    verifiedAt: timestamptz(),
  },
  (t) => [
    check('federated_actor_fields_position_check', sql`${t.position} >= 0`),
    unique('federated_actor_fields_actor_id_position_key').on(t.actorId, t.position),
  ],
);

/** `federated_media_deletions.state`. */
export const FEDERATED_MEDIA_DELETION_STATES = [
  'pending',
  'deleting',
  'deleted',
  'not_found',
  'forbidden',
  'in_use',
] as const;

/**
 * `federated_media_deletions` — the durable outbox (and tombstone list) for
 * Oxy files Mention re-hosted from a federated source and no longer references.
 *
 * A row is written IN THE SAME TRANSACTION that deletes the posts using the
 * file, so a deletion can never be lost between "the post is gone" and "delete
 * its media". The drain (`services/media/mediaCache/federatedMediaDeletion.ts`) then,
 * per file and under an advisory lock the post insert also takes:
 *
 *  - `pending`  → re-checks every reference (a file id can be SHARED: Oxy stores
 *    one file per content hash, so another post, variant or banner may use it).
 *    Still referenced → `in_use` (final until the next deletion re-arms it);
 *    unreferenced → `deleting`.
 *  - `deleting` → a TOMBSTONE: no post may start referencing this id again (the
 *    insert refuses), and the Oxy delete is attempted with backoff until Oxy
 *    answers for it: `deleted` / `not_found` (done; the tombstone stays until an
 *    upload that started AFTER `settled_at` returns the id again — Oxy's dedupe
 *    reactivates a trashed file under its old id — which re-opens it as
 *    `in_use`) or `forbidden` (not this app's file: left alone and not a
 *    tombstone).
 */
export const federatedMediaDeletions = pgTable(
  'federated_media_deletions',
  {
    id: generatedId(),
    /** The Oxy file id. One row per file, whatever deleted it. */
    oxyFileId: text().notNull().unique('federated_media_deletions_oxy_file_id_key'),
    state: text({ enum: FEDERATED_MEDIA_DELETION_STATES }).notNull().default('pending'),
    attempts: integer().notNull().default(0),
    nextAttemptAt: timestamptz().notNull().defaultNow(),
    /** Short, non-sensitive reason of the last failed attempt. */
    lastError: text(),
    /**
     * When Oxy CONFIRMED the delete (`deleted` / `not_found`). Oxy's upload
     * dedupe reactivates a trashed file under the SAME id when identical bytes
     * are uploaded again, so a tombstone is lifted — and only lifted — by an
     * upload that STARTED after this instant (see `reviveFederatedFiles`).
     */
    settledAt: timestamptz(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'federated_media_deletions_state_check',
      sql`${t.state} in (${sql.raw(inList(FEDERATED_MEDIA_DELETION_STATES))})`,
    ),
    // The drain's claim: due rows of the two live states only.
    index('federated_media_deletions_due_idx')
      .on(t.nextAttemptAt)
      .where(sql`${t.state} in ('pending', 'deleting')`),
  ],
);

/**
 * `federated_media_posters` — the poster frame Oxy-hosted for a re-hosted
 * federated VIDEO. The durable upload extracts and uploads one, and nothing
 * else records it; without this row it could never be deleted with its video.
 * Both ids can be shared (content-hash dedupe), so it is a pair table, unique
 * per pair.
 */
export const federatedMediaPosters = pgTable(
  'federated_media_posters',
  {
    id: generatedId(),
    videoFileId: text().notNull(),
    posterFileId: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('federated_media_posters_video_poster_key').on(t.videoFileId, t.posterFileId),
    index('federated_media_posters_poster_file_id_idx').on(t.posterFileId),
  ],
);

/**
 * The states of a federated banner mirror. `failed` is NOT terminal: every row
 * that is not `mirrored` is retried on a backoff (see
 * `services/federation/federatedBannerMirror.ts`), so a banner is never lost to one bad
 * answer.
 */
export const FEDERATED_BANNER_MIRROR_STATES = ['pending', 'mirrored', 'failed'] as const;

/**
 * `federated_banner_mirrors` — the durable retry state of mirroring a federated
 * account's profile banner into Oxy (stored in `user_settings.profile_header_image`).
 *
 * One row per Oxy user: the banner URL its source currently advertises, and
 * whether that URL has been mirrored. An actor resolve records the URL (a write
 * only when it CHANGED); a periodic sweep mirrors due rows, backing off on
 * failure — transient failures quickly (5 min x 3^n, up to 6 h), a banner whose
 * bytes are not a usable image once a day. Nothing here is ever final.
 */
export const federatedBannerMirrors = pgTable(
  'federated_banner_mirrors',
  {
    oxyUserId: text().primaryKey(),
    /** The actor whose banner this is (the upload's provenance). */
    actorUri: text().notNull(),
    /** The banner URL the source advertises NOW. */
    sourceUrl: text().notNull(),
    state: text({ enum: FEDERATED_BANNER_MIRROR_STATES }).notNull().default('pending'),
    attempts: integer().notNull().default(0),
    retryAt: timestamptz().notNull().defaultNow(),
    /** A sweep's claim; a crashed sweep's rows are taken again once it passes. */
    leaseUntil: timestamptz(),
    /** Short, non-sensitive reason of the last failure (`not-media`, `upstream-error:503`, …). */
    lastFailure: text(),
    mirroredAt: timestamptz(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'federated_banner_mirrors_state_check',
      sql`${t.state} in (${sql.raw(inList(FEDERATED_BANNER_MIRROR_STATES))})`,
    ),
    // The sweep's claim: rows still owed a mirror, by due time.
    index('federated_banner_mirrors_due_idx').on(t.retryAt).where(sql`${t.state} <> 'mirrored'`),
  ],
);

/**
 * `federated_transport_handoffs` — the instant an account's posts stop coming from
 * a KEYLESS transport (mastox.eu) and start coming from a KEYED one (bird.makeup),
 * one row per account (Oxy's `canonicalAcct`, cached as `network_acct`).
 *
 * Written once, when Mention first holds an accepted follow of a keyed transport
 * of the account, and never moved. `handoff_at` is that Accept's time when Mention
 * already held posts from a keyless transport of the account, and NULL when it
 * held none — then the keyed transport is the account's only source. The rule
 * that reads it is `connectors/activitypub/transportHandoff.ts`.
 */
export const federatedTransportHandoffs = pgTable('federated_transport_handoffs', {
  networkAcct: text().primaryKey(),
  handoffAt: timestamptz(),
  createdAt: createdAt(),
});

/**
 * `federated_follows` — a follow edge across a protocol boundary.
 *
 * `remote_actor_uri` is a URI rather than a `federated_actors.id` because an
 * inbound Follow arrives for an actor Mention may not have fetched yet. That is
 * the honest shape and it is what the code queries on
 * (`FederatedFollow.distinct('remoteActorUri', …)`), so no foreign key.
 */
export const federatedFollows = pgTable(
  'federated_follows',
  {
    id: generatedId(),
    /** An Oxy account id — no foreign key. */
    localUserId: text().notNull(),
    /** The remote actor's URI/DID. Deliberately not a foreign key — see above. */
    remoteActorUri: text().notNull(),
    direction: text({ enum: FOLLOW_DIRECTIONS }).notNull(),
    status: text({ enum: FOLLOW_STATUSES }).notNull().default('pending'),
    network: text({ enum: FEDERATION_PROTOCOLS }).notNull().default('activitypub'),
    /**
     * The Follow activity URI we published, which embeds a `FederatedActor` id
     * (`<actor>/follows/<id>`). Remote servers hold this value, so it must
     * survive the migration byte for byte.
     */
    activityId: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'federated_follows_direction_check',
      sql`${t.direction} in (${sql.raw(inList(FOLLOW_DIRECTIONS))})`,
    ),
    check(
      'federated_follows_status_check',
      sql`${t.status} in (${sql.raw(inList(FOLLOW_STATUSES))})`,
    ),
    check(
      'federated_follows_network_check',
      sql`${t.network} in (${sql.raw(inList(FEDERATION_PROTOCOLS))})`,
    ),
    unique('federated_follows_local_remote_direction_key').on(
      t.localUserId,
      t.remoteActorUri,
      t.direction,
    ),
    index('federated_follows_local_direction_status_idx').on(t.localUserId, t.direction, t.status),
    index('federated_follows_remote_direction_idx').on(t.remoteActorUri, t.direction),
  ],
);

/** Whether an account's own follow collection may be shown. */
export const REMOTE_GRAPH_COLLECTION_STATES = ['visible', 'hidden'] as const;

/**
 * `remote_actor_refs` — the dictionary that lets `remote_follow_edges` store two
 * integers per edge instead of two URIs.
 *
 * The mirror lives on the database every Oxy app shares, so its size is the
 * design constraint. Measured on 1M synthetic edges over 200k accounts: URI-keyed
 * edges cost 353 bytes each (heap + three indexes); integer-keyed ones 97, plus
 * 183 bytes once per distinct account here — about 2.6x smaller at the overlap
 * a follow graph has. The id is internal to this database (it is never
 * published, unlike the text ids `CONVENTIONS.md` protects), so an identity
 * integer is the honest type.
 *
 * `uri` is the account's CANONICAL node: an actor URI, or for a Bluesky account
 * its DID — a Bridgy Fed actor URI (`https://bsky.brid.gy/ap/<did>`) is stored
 * as the DID, so one person is one node whichever protocol named them. A ref
 * that no edge uses any more is deleted with the edge that last used it.
 */
export const remoteActorRefs = pgTable('remote_actor_refs', {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  uri: text().notNull().unique('remote_actor_refs_uri_key'),
});

/**
 * `remote_follow_edges` — who follows whom BETWEEN remote accounts, as their
 * origins publish it (an ActivityPub `following`/`followers` collection, a
 * Bluesky `app.bsky.graph.follow`).
 *
 * Oxy owns the follow graph of its users and refuses a remote→remote edge, so
 * the connections of a federated profile would otherwise list only the people
 * who followed it from here. This is a MIRROR for display, never a follow:
 * nothing here enters Oxy's `user_follows`, so it cannot reach recommendations,
 * mutuals, follow events or a feed.
 *
 * An edge is kept before its other end is known here, and the profile lists join
 * it to `federated_actors` at read time, so an account synced later appears on
 * every list that already named it. That window is bounded: an edge with an end
 * still unknown expires `REMOTE_EDGE_UNKNOWN_TTL` after it was last seen
 * (`connectors/remoteGraphMirror.ts`); an edge with both ends known stays until
 * a re-crawl stops seeing it. `last_seen_at` is also the prune key for that
 * re-crawl — ActivityPub sends no unfollow to a third party.
 */
export const remoteFollowEdges = pgTable(
  'remote_follow_edges',
  {
    sourceId: integer()
      .notNull()
      .references(() => remoteActorRefs.id, { onDelete: 'cascade' }),
    targetId: integer()
      .notNull()
      .references(() => remoteActorRefs.id, { onDelete: 'cascade' }),
    /** The atproto follow record's key, when known (a firehose delete names only it). */
    recordKey: text(),
    lastSeenAt: timestamptz().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'remote_follow_edges_pkey', columns: [t.sourceId, t.targetId] }),
    // A profile's followers: every edge pointing at it.
    index('remote_follow_edges_target_idx').on(t.targetId),
    // The expiry sweep's range scan.
    index('remote_follow_edges_last_seen_at_idx').on(t.lastSeenAt),
  ],
);

/**
 * `remote_graph_crawls` — per remote account, when its follow graph was last read
 * into `remote_follow_edges` and whether its collections may be shown.
 *
 * The same cooldown + lease pair as the atproto profile-graph sync on
 * `federated_actors`, kept in its own table so that hot table gains no columns.
 * A `hidden` collection (the origin answered 401/403, advertises none, or states
 * a total but serves no items — Mastodon's "hide your network") is never rendered
 * and never crawled; NULL is "never read", which for an ActivityPub account
 * renders nothing either.
 */
export const remoteGraphCrawls = pgTable(
  'remote_graph_crawls',
  {
    actorUri: text().primaryKey(),
    followingState: text({ enum: REMOTE_GRAPH_COLLECTION_STATES }),
    followersState: text({ enum: REMOTE_GRAPH_COLLECTION_STATES }),
    /** The cooldown: when the last crawl finished. */
    crawledAt: timestamptz(),
    /** The lease: a crawl is running, since when. */
    crawlStartedAt: timestamptz(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'remote_graph_crawls_following_state_check',
      sql`${t.followingState} is null or ${t.followingState} in (${sql.raw(inList(REMOTE_GRAPH_COLLECTION_STATES))})`,
    ),
    check(
      'remote_graph_crawls_followers_state_check',
      sql`${t.followersState} is null or ${t.followersState} in (${sql.raw(inList(REMOTE_GRAPH_COLLECTION_STATES))})`,
    ),
  ],
);

/**
 * `federated_media_cache` — the activity-based S3 cache for remote media.
 *
 * `remote_url` is the cache key and is never rewritten. An `evicted` row is KEPT
 * with its file ids cleared, so a later access re-enqueues rather than
 * re-discovering the URL from scratch.
 */
export const federatedMediaCache = pgTable(
  'federated_media_cache',
  {
    id: generatedId(),
    remoteUrl: text().notNull().unique('federated_media_cache_remote_url_key'),
    /** The Oxy S3 file id for the cached bytes. Set only while `cached`. */
    oxyFileId: text(),
    /** The Oxy S3 file id for an extracted video poster frame. */
    posterFileId: text(),
    contentType: text(),
    sizeBytes: integer(),
    state: text({ enum: FEDERATED_MEDIA_CACHE_STATES }).notNull().default('pending'),
    /** Drives the activity-based eviction job. */
    lastAccessedAt: timestamptz().notNull().defaultNow(),
    cachedAt: timestamptz(),
    /** Consecutive failed attempts, for backoff and for giving up. */
    failCount: integer().notNull().default(0),
    nextAttemptAt: timestamptz(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'federated_media_cache_state_check',
      sql`${t.state} in (${sql.raw(inList(FEDERATED_MEDIA_CACHE_STATES))})`,
    ),
    check('federated_media_cache_fail_count_check', sql`${t.failCount} >= 0`),
    // The eviction job: cached entries idle past the TTL, oldest access first.
    index('federated_media_cache_state_accessed_idx').on(t.state, t.lastAccessedAt),
    // The worker claim: pending entries that are due.
    index('federated_media_cache_state_next_attempt_idx').on(t.state, t.nextAttemptAt),
  ],
);

/**
 * `federation_delivery_queue` — the LEGACY outbound delivery queue.
 *
 * Outbound delivery moved to BullMQ; this table exists to drain rows written
 * before that, and `migrated_to_bullmq` marks the ones already handed over so a
 * restart cannot enqueue the same delivery twice. It is a table with a planned
 * end, not a live queue — do not build anything new on it.
 *
 * `activity_json` is the one other legitimate `jsonb` in this schema: it is a
 * whole ActivityStreams document of arbitrary shape, defined by whatever
 * activity is being delivered.
 */
export const federationDeliveryQueue = pgTable(
  'federation_delivery_queue',
  {
    id: generatedId(),
    /** The full activity to POST. Genuinely shape-less, hence jsonb. */
    activityJson: jsonb().notNull(),
    targetInbox: text().notNull(),
    /** An Oxy account id — no foreign key. */
    senderOxyUserId: text().notNull(),
    attempts: integer().notNull().default(0),
    lastAttemptAt: timestamptz(),
    nextAttemptAt: timestamptz().notNull(),
    status: text({ enum: DELIVERY_STATUSES }).notNull().default('pending'),
    error: text(),
    migratedToBullmq: boolean().notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'federation_delivery_queue_status_check',
      sql`${t.status} in (${sql.raw(inList(DELIVERY_STATUSES))})`,
    ),
    check('federation_delivery_queue_attempts_check', sql`${t.attempts} >= 0`),
    index('federation_delivery_queue_drain_idx').on(t.status, t.nextAttemptAt),
  ],
);

/**
 * `jetstream_cursors` — where the Bluesky Jetstream consumer
 * (`connectors/atproto/jetstream/`) has durably processed the stream up to. One
 * row per stream (today only `bluesky`).
 *
 * The cursor is a Jetstream unix-microsecond timestamp (the `witnessedAt` of the
 * oldest event not yet fully handled), kept as text because it is an opaque
 * resume token here, exactly like `oxy_account_event_cursors.cursor`. In
 * Postgres rather than Redis for the same reason: a lost cursor resumes at the
 * live tip and silently skips every create and delete in between.
 */
export const jetstreamCursors = pgTable('jetstream_cursors', {
  /** The stream's name. A natural key: there is exactly one row per stream. */
  id: text().primaryKey(),
  cursor: text().notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});
