/**
 * Centralized BullMQ queue names + numeric tunables.
 *
 * Every queue name, attempt count, backoff interval, concurrency, and cadence
 * used by the federation queue system is declared here as a named constant — no
 * magic numbers leak into the queue/worker code.
 */

// --- Time helpers -----------------------------------------------------------

const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;
const MS_PER_MINUTE = MS_PER_SECOND * SECONDS_PER_MINUTE;
const MS_PER_HOUR = MS_PER_MINUTE * MINUTES_PER_HOUR;

// --- Queue names ------------------------------------------------------------

/** Inbound ActivityPub activities awaiting `processInboxActivity`. */
export const FEDERATION_INBOX_QUEUE = 'federation-inbox';

/** Outbound ActivityPub deliveries (signed POST to a remote inbox). */
export const FEDERATION_DELIVERY_QUEUE = 'federation-delivery';

/** Periodic federation maintenance jobs (cron-style repeatable jobs). */
export const FEDERATION_PERIODIC_QUEUE = 'federation-periodic';

/**
 * One-off Delete(actor) + follower teardown dispatched when a user turns
 * fediverse sharing OFF. Not a repeatable schedule (unlike the periodic
 * queue) — each toggle enqueues exactly one job.
 */
export const FEDERATION_SHARING_CLEANUP_QUEUE = 'federation-sharing-cleanup';

/**
 * One-off Instagram Graph syncs (a profile view, a follow). On a worker, not
 * detached in the API process that served the request: the import downloads
 * and re-hosts media for minutes, and the per-actor lease plus the job id keep
 * one run per actor and trigger.
 */
export const INSTAGRAM_GRAPH_SYNC_QUEUE = 'instagram-graph-sync';
/** Two at a time: each run spends Graph budget and uploads media. */
export const INSTAGRAM_GRAPH_SYNC_WORKER_CONCURRENCY = 2;
/**
 * The BullMQ job lock must outlive a whole run (`SYNC_DEADLINE_MS` plus the
 * post in flight when it passes), or a stalled-job check would hand the same
 * sync to a second worker.
 */
export const INSTAGRAM_GRAPH_SYNC_LOCK_DURATION_MS = 30 * MS_PER_MINUTE;

/** Retry copying Oxy asset metadata onto post content.media[] when ffprobe was pending at create. */
export const MEDIA_METADATA_ENRICH_QUEUE = 'media-metadata-enrich';

/** A post's notifications to the readers subscribed to its author. */
export const SUBSCRIBER_NOTIFICATION_QUEUE = 'subscriber-notifications';

/**
 * One job per Oxy `account.deleted` event: erase everything Mention holds for the
 * account (`services/accountErasure`). The event is recorded in `account_erasures`
 * BEFORE the job is enqueued, so losing the job loses nothing: the reconciliation
 * sweep re-runs any row left unfinished.
 */
export const ACCOUNT_ERASURE_QUEUE = 'account-erasure';

/**
 * Purge Mention's public post pages (`/p/<id>`) from Cloudflare's edge cache
 * after a post stops being public or changes, and sweep an author's pages when
 * the author is hidden (`services/webshell/postPageEdgePurge.ts`).
 */
export const POST_PAGE_EDGE_PURGE_QUEUE = 'post-page-edge-purge';

/**
 * One follow pair that did not converge to Oxy's follow graph
 * (`services/federation/followSync/`). Retried from the pair's state read then.
 */
export const FEDERATION_FOLLOW_SYNC_QUEUE = 'federation-follow-sync';

/**
 * Writes into Mention's own Bluesky repositories (`connectors/atproto/outbound/`).
 * A job drains one account's ordered list of writes, one repository at a time;
 * the writes themselves wait in that list, not in the job.
 */
export const ATPROTO_REPO_WRITES_QUEUE = 'atproto-repo-writes';

// --- Inbox worker tunables --------------------------------------------------

/**
 * Total attempts for an inbound activity (1 initial + retries). Inbound
 * processing is mostly local DB work; a small bounded retry covers transient
 * DB/Redis hiccups without holding poison messages forever.
 */
export const INBOX_JOB_ATTEMPTS = 5;

/** Base delay for the inbox exponential backoff (ms). */
export const INBOX_BACKOFF_BASE_MS = 5 * MS_PER_SECOND;

/**
 * The waits between attempts of an inbound removal whose owner Oxy could not be
 * asked about, about three days in all: its origin will not send it again, and an
 * outage can outlast the ordinary budget (`queue/inboxRemoval`).
 */
export const INBOX_REMOVAL_BACKOFF_INTERVALS_MS: readonly number[] = [
  10 * MS_PER_SECOND,
  30 * MS_PER_SECOND,
  2 * MS_PER_MINUTE,
  5 * MS_PER_MINUTE,
  15 * MS_PER_MINUTE,
  30 * MS_PER_MINUTE,
  1 * MS_PER_HOUR,
  2 * MS_PER_HOUR,
  4 * MS_PER_HOUR,
  8 * MS_PER_HOUR,
  12 * MS_PER_HOUR,
  24 * MS_PER_HOUR,
  24 * MS_PER_HOUR,
];

/** The waits for a removal that failed on a connection or a timeout: under four hours. */
export const INBOX_REMOVAL_TRANSIENT_INTERVALS_MS: readonly number[] = [
  30 * MS_PER_SECOND,
  2 * MS_PER_MINUTE,
  10 * MS_PER_MINUTE,
  30 * MS_PER_MINUTE,
  1 * MS_PER_HOUR,
  2 * MS_PER_HOUR,
];

/** Removals that may be waiting on those schedules at once. */
export const INBOX_REMOVAL_MAX_DELAYED = 2_000;

/** The most data a removal job may carry and still wait on them. */
export const INBOX_REMOVAL_MAX_DATA_BYTES = 4_096;

/** Concurrency for the inbox worker (per process). */
export const INBOX_WORKER_CONCURRENCY = 8;

// --- Delivery worker tunables -----------------------------------------------

/**
 * Per-attempt delays for outbound delivery retries, in milliseconds.
 *
 * This MIRRORS `deliveryQueueRepository#getNextRetryTime`'s 6-tier backoff
 * exactly: [1m, 5m, 30m, 2h, 12h, 48h]. With {@link DELIVERY_JOB_ATTEMPTS}
 * (= 7) total attempts, the delays are applied AFTER attempts 1..6 fail, and
 * attempt 7 is the final try (matching the table-backed queue giving up once
 * `attempts >= 6`). Indexed by `attemptsMade - 1` in the custom backoff
 * strategy; an out-of-range index returns the last interval as a safe floor
 * (the worker caps attempts so this is never actually reached past tier 6).
 */
export const DELIVERY_BACKOFF_INTERVALS_MS: readonly number[] = [
  1 * MS_PER_MINUTE, // after attempt 1
  5 * MS_PER_MINUTE, // after attempt 2
  30 * MS_PER_MINUTE, // after attempt 3
  2 * MS_PER_HOUR, // after attempt 4
  12 * MS_PER_HOUR, // after attempt 5
  48 * MS_PER_HOUR, // after attempt 6
];

/**
 * Total attempts for an outbound delivery: 1 initial + 6 backoff retries = 7,
 * matching `deliveryQueueRepository`'s `BACKOFF_INTERVALS_MS.length` (6) retry tiers
 * before giving up.
 */
export const DELIVERY_JOB_ATTEMPTS = DELIVERY_BACKOFF_INTERVALS_MS.length + 1;

/**
 * Named custom backoff strategy key registered on the delivery Worker's
 * `settings.backoffStrategy`. Referenced by job `opts.backoff.type`.
 */
export const DELIVERY_BACKOFF_STRATEGY = 'federation-delivery';

/** Concurrency for the delivery worker (per process). */
export const DELIVERY_WORKER_CONCURRENCY = 8;

/** Max `FederationDeliveryQueue` rows drained per page. */
export const DELIVERY_DRAIN_PAGE_SIZE = 500;

/**
 * Under `QUEUE_ADMISSION_MODE=enforce`, how often the leader hands
 * `federation_delivery_queue` rows to the queue: the deliveries a full queue
 * turned away wait there.
 */
export const DELIVERY_DRAIN_INTERVAL_MS = MS_PER_MINUTE;

/** How far back that periodic drain reads, which bounds its query. */
export const DELIVERY_DRAIN_WINDOW_MS = 14 * 24 * MS_PER_HOUR;

/**
 * Room above the delivery queue's ceiling and byte budget that only the table
 * drain may use, so jobs waiting out a retry cannot by themselves stop it.
 */
export const DELIVERY_DRAIN_RESERVE_JOBS = 2_000;
export const DELIVERY_DRAIN_RESERVE_BUDGET_FACTOR = 1.25;

/** How long after the queue last refused a delivery the overflow may end. */
export const DELIVERY_OVERFLOW_SETTLE_MS = MS_PER_MINUTE;

// --- Periodic job tunables --------------------------------------------------

/**
 * Repeatable-job scheduler ids (stable keys). `upsertJobScheduler` is
 * idempotent per id, so re-registering on every leader election is safe and
 * never produces duplicate schedules.
 */
export const PERIODIC_REFRESH_STALE_ACTORS = 'federation:refresh-stale-actors';
export const PERIODIC_SYNC_FOLLOWED_OUTBOX = 'federation:sync-followed-outbox';
export const PERIODIC_RECENT_OUTBOX_BACKFILL = 'federation:recent-outbox-backfill';
export const PERIODIC_MEDIA_CACHE_WORKER = 'federation:media-cache-worker';
export const PERIODIC_MEDIA_CACHE_EVICTION = 'federation:media-cache-eviction';
/** Followed Instagram-identity accounts' new posts, through the Graph API. */
export const PERIODIC_INSTAGRAM_GRAPH_SYNC = 'federation:instagram-graph-sync';
/** Delete from Oxy the re-hosted federated media no post references any more. */
export const PERIODIC_FEDERATED_MEDIA_DELETIONS = 'federation:federated-media-deletions';
/** Mirror federated accounts' banners into Oxy (retrying, see services/federation/federatedBannerMirror.ts). */
export const PERIODIC_FEDERATED_BANNER_MIRRORS = 'federation:federated-banner-mirrors';
/** Tell Oxy which files Mention uses (ADR 0043; services/media/oxyFiles/fileReferenceSync.ts). */
export const PERIODIC_OXY_FILE_REFERENCE_SYNC = 'oxy-files:reference-sync';
/** Follow Oxy's media change feed (services/media/mediaChangeSync.ts). */
export const PERIODIC_OXY_MEDIA_CHANGE_SYNC = 'oxy-files:media-change-sync';
/** Re-crawl followed accounts' graphs and expire stale mirror edges (connectors/remoteGraphMirror.ts). */
export const PERIODIC_REMOTE_GRAPH_MIRROR = 'federation:remote-graph-mirror';

/**
 * Recommendation-signal scheduler ids. These pipe Mention curation + engagement
 * into Oxy's cross-app recommendation graph (see EndorsementSignalService /
 * InterestScoreService). They share the periodic queue + worker but are
 * registered as their own repeatable jobs.
 */
export const PERIODIC_COMPUTE_INTEREST_SCORES = 'recommendations:compute-interest-scores';
export const PERIODIC_FLUSH_ENDORSEMENT_OUTBOX = 'recommendations:flush-endorsement-outbox';
export const PERIODIC_FLUSH_AFFINITY_EVENTS = 'recommendations:flush-affinity-events';

/**
 * Cadences for the repeatable jobs. These reuse the exact intervals the legacy
 * in-process `FederationJobScheduler` used so behavior is unchanged — only the
 * scheduling transport moves to BullMQ. (Media-cache cadences come from
 * `mediaCache/constants.ts` and are passed through by the scheduler, not
 * redefined here.)
 */
export const REFRESH_STALE_ACTORS_INTERVAL_MS = 6 * MS_PER_HOUR;
export const SYNC_FOLLOWED_OUTBOX_INTERVAL_MS = 15 * MS_PER_MINUTE;
export const RECENT_OUTBOX_BACKFILL_INTERVAL_MS = 15 * MS_PER_MINUTE;

/**
 * Interest-score recompute cadence. Engagement aggregation over a 30-day window
 * is a heavyweight scan, and the score is a slow-moving signal, so a 6-hour
 * cadence is plenty fresh while keeping the load light.
 */
export const COMPUTE_INTEREST_SCORES_INTERVAL_MS = 6 * MS_PER_HOUR;

/**
 * Endorsement-outbox drain cadence. Membership mutations attempt an immediate
 * push; this drain is the safety net for rows left pending (Oxy down, transient
 * error), so it runs every 2 minutes to keep the backlog small.
 */
export const FLUSH_ENDORSEMENT_OUTBOX_INTERVAL_MS = 2 * MS_PER_MINUTE;

/**
 * Affinity-event buffer drain cadence. Interaction events are buffered in Redis
 * (not pushed per-event); this drain batches them to Oxy. 30 seconds keeps the
 * buffer small and the affinity graph reasonably fresh while amortizing the
 * per-event push cost across a whole batch.
 */
export const FLUSH_AFFINITY_EVENTS_INTERVAL_MS = 30 * MS_PER_SECOND;

/**
 * Instagram Graph sync cadence. Each run spends at most one Graph call per
 * actor in its batch (`connectors/instagram/constants.ts`), so 30 minutes keeps
 * the job to a small, bounded share of the ~200 calls/hour budget.
 */
export const INSTAGRAM_GRAPH_SYNC_INTERVAL_MS = 30 * MS_PER_MINUTE;

/**
 * Remote follow-graph sweep cadence. Each run re-crawls at most 5 accounts local
 * users follow (each due once a day, so 240 a day keeps up with today's 79) and
 * expires at most 100 000 stale edges in batches of 5 000, so an idle run is two
 * indexed reads.
 */
export const REMOTE_GRAPH_MIRROR_INTERVAL_MS = 30 * MS_PER_MINUTE;

/**
 * Federated-media deletion drain cadence. Each run makes at most one Oxy batch
 * run makes at most 5 Oxy batch calls (≤ 20 files each), far inside Oxy's
 * 240 requests/minute per app; a failed
 * file waits out its own backoff in the outbox, so a frequent tick costs one
 * indexed read when nothing is due.
 */
export const FEDERATED_MEDIA_DELETIONS_INTERVAL_MS = MS_PER_MINUTE;

/**
 * Federated banner sweep cadence. Each run mirrors at most 50 due banners, 4 at
 * a time; a row that failed waits out its own backoff, so an idle tick is one
 * indexed read.
 */
export const FEDERATED_BANNER_MIRRORS_INTERVAL_MS = 2 * MS_PER_MINUTE;

/**
 * Oxy file-reference drain cadence. Each run decides at most 2,000 marked pairs
 * in ≤ 40 Oxy calls of 100; a pair that failed waits out its own backoff, so an
 * idle tick is one indexed read. Frequent because an APPLICATION file (a GIF)
 * Oxy sees unreferenced for a day is collected.
 */
export const OXY_FILE_REFERENCE_SYNC_INTERVAL_MS = 30 * MS_PER_SECOND;

/** A video's new HLS rung reaches its posts within a minute or so of Oxy publishing it. */
export const OXY_MEDIA_CHANGE_SYNC_INTERVAL_MS = 60 * MS_PER_SECOND;

/** Concurrency for the periodic worker. MUST be 1 so a repeatable job never overlaps itself. */
export const PERIODIC_WORKER_CONCURRENCY = 1;

// --- Sharing-cleanup worker tunables -----------------------------------------

/**
 * Total attempts for a sharing-cleanup job (1 initial + retries). The job is
 * mostly local DB reads/writes plus one broadcast handed off to the delivery
 * queue itself (which has its own retry budget) — except the per-follower
 * Oxy bridge-unfollow calls, which `runSharingCleanup` deliberately lets throw
 * on failure (rows left un-bridged are left in place, never deleted) so THIS
 * job retries and picks them back up. A small bounded retry — mirroring the
 * inbox worker's reasoning — covers transient DB/Oxy-bridge/Redis hiccups
 * without holding a poison job forever.
 */
export const SHARING_CLEANUP_JOB_ATTEMPTS = 5;

/** Base delay for the sharing-cleanup exponential backoff (ms). */
export const SHARING_CLEANUP_BACKOFF_BASE_MS = 5 * MS_PER_SECOND;

/** Concurrency for the sharing-cleanup worker (per process). */
export const SHARING_CLEANUP_WORKER_CONCURRENCY = 4;

// --- Follow-sync retry worker tunables ---------------------------------------

/**
 * About a week of attempts: exponential from 30 s, then every 6 h. A pair that
 * outlasts them is logged, stays among the failed jobs and is counted by the
 * divergence report; a new change of the pair starts it again. Waits for the
 * sync's budget, a Follow still being sent or Oxy's rate limit spend none.
 */
export const FOLLOW_SYNC_JOB_ATTEMPTS = 40;
export const FOLLOW_SYNC_BACKOFF_BASE_MS = 30 * MS_PER_SECOND;
export const FOLLOW_SYNC_BACKOFF_MAX_MS = 6 * 60 * 60 * MS_PER_SECOND;
/** The name of the capped exponential backoff the worker supplies. */
export const FOLLOW_SYNC_BACKOFF_STRATEGY = 'follow-sync';
/** The wait before the first retry: the tick that failed has only just run. */
export const FOLLOW_SYNC_FIRST_DELAY_MS = 10 * MS_PER_SECOND;
/** The wait after Oxy's rate limit refused a retry, unless it named a longer one. */
export const FOLLOW_SYNC_THROTTLED_WAIT_MS = 60 * MS_PER_SECOND;
export const FOLLOW_SYNC_WORKER_CONCURRENCY = 2;
/**
 * Retries a minute across the fleet (BullMQ's limiter is per queue). One asks Oxy
 * about six times, so this is a fifth of the 600 a minute Oxy allows the
 * application, which the leader's feed reads share.
 */
export const FOLLOW_SYNC_RATE_MAX = 20;
export const FOLLOW_SYNC_RATE_DURATION_MS = 60 * MS_PER_SECOND;

// --- Bluesky repository writes ----------------------------------------------

/**
 * Tries for a drain that fails on something that may pass (the PDS down, a 5xx,
 * a network error): exponential from 30 s, about two days in all. The writes
 * stay in the account's list when the job gives up, and the next write queued
 * for the account drains them.
 */
export const ATPROTO_REPO_WRITES_JOB_ATTEMPTS = 12;
export const ATPROTO_REPO_WRITES_BACKOFF_BASE_MS = 30 * MS_PER_SECOND;
/** Drains run at once across repositories; one repository never runs two. */
export const ATPROTO_REPO_WRITES_WORKER_CONCURRENCY = 4;

// --- Media-metadata enrich worker tunables -----------------------------------

/** Total attempts when Oxy ffprobe was not ready at post create. */
export const MEDIA_METADATA_ENRICH_JOB_ATTEMPTS = 8;

/** Base delay for the media-metadata enrich exponential backoff (ms). */
export const MEDIA_METADATA_ENRICH_BACKOFF_BASE_MS = 30 * MS_PER_SECOND;

/**
 * Slack added to the enrich job's backoff total: the first attempt runs as the
 * post is created, but each retry also waits for a free worker and then for its
 * own Oxy round trip, so the last attempt lands a little after the pure backoff
 * sum says it should.
 */
const MEDIA_HLS_PROCESSING_MARGIN_MS = 5 * MS_PER_MINUTE;

/**
 * How long after a post is created the enrich job can still stamp a native
 * video's `hlsReadyAt`; while a video without one is younger than this, its DTO
 * says `processing: true` (`utils/mediaResolver.ts`).
 *
 * BullMQ's exponential backoff waits `base × 2^(n−1)` before retry n, and there
 * are `attempts − 1` retries, so the last attempt runs
 * `base × (2^(attempts−1) − 1)` after the first (30 s × 127 ≈ 63.5 min today),
 * plus {@link MEDIA_HLS_PROCESSING_MARGIN_MS}. Past it nothing stamps the ladder
 * any more, so a video still without one is "no ladder", not "processing".
 * Derived, never restated: changing the attempts or the base moves it.
 */
export const MEDIA_HLS_PROCESSING_WINDOW_MS =
  MEDIA_METADATA_ENRICH_BACKOFF_BASE_MS * (2 ** (MEDIA_METADATA_ENRICH_JOB_ATTEMPTS - 1) - 1) +
  MEDIA_HLS_PROCESSING_MARGIN_MS;

/** Concurrency for the media-metadata enrich worker (per process). */
export const MEDIA_METADATA_ENRICH_WORKER_CONCURRENCY = 4;

// --- Account-erasure worker tunables ----------------------------------------

/**
 * ONE attempt per job: the ledger owns the retries. A failed attempt records its
 * backoff in `account_erasures` and the reconciliation sweep enqueues the next
 * attempt (a new job id per attempt generation) once it has passed, until the
 * retry ceiling (`services/accounts/accountErasure/erasureRetry.ts`). BullMQ's own
 * retries ran five attempts per generation on top of that, with no ceiling.
 */
export const ACCOUNT_ERASURE_JOB_ATTEMPTS = 1;

/**
 * One erasure at a time per process. Each walks a whole account; running several
 * on one task would only contend for the same pool.
 */
export const ACCOUNT_ERASURE_WORKER_CONCURRENCY = 1;

// --- Subscriber-notification worker tunables ---------------------------------

export const SUBSCRIBER_NOTIFICATION_JOB_ATTEMPTS = 6;
export const SUBSCRIBER_NOTIFICATION_BACKOFF_BASE_MS = 15 * MS_PER_SECOND;
export const SUBSCRIBER_NOTIFICATION_WORKER_CONCURRENCY = 2;

// --- Post-page edge purge worker tunables ------------------------------------

/**
 * 1 initial + 7 retries, exponential from 5 s: 5, 10, 20, 40, 80, 160, 320 s,
 * about ten minutes in all. Past that the page has long expired from the edge
 * on its own (`s-maxage=300`), so a later retry would purge nothing.
 */
export const POST_PAGE_EDGE_PURGE_JOB_ATTEMPTS = 8;
export const POST_PAGE_EDGE_PURGE_BACKOFF_BASE_MS = 5 * MS_PER_SECOND;

/**
 * A purge waits this long after the commit that caused it, and the worker
 * evicts the origin's own caches again first: a read that loaded the old row
 * just before the commit may have re-cached it, and the edge refills from the
 * origin the moment a page is purged.
 */
export const POST_PAGE_EDGE_PURGE_DELAY_MS = 2 * MS_PER_SECOND;

/**
 * An author check waits for every task to apply the Oxy invalidation that
 * caused it (each evicts its own SDK response cache), so the visibility it
 * re-asks is the new one.
 */
export const POST_PAGE_EDGE_PURGE_AUTHOR_DELAY_MS = 5 * MS_PER_SECOND;

/**
 * At most 2 Cloudflare calls a second across the fleet (BullMQ's limiter is
 * per queue, not per worker): 600 per 5 minutes, half of Cloudflare's
 * 1,200-per-5-minutes API budget, which other automation shares. Each call
 * purges up to 30 URLs, so a sweep moves 30 posts a second.
 */
export const POST_PAGE_EDGE_PURGE_RATE_MAX = 2;
export const POST_PAGE_EDGE_PURGE_RATE_DURATION_MS = MS_PER_SECOND;
export const POST_PAGE_EDGE_PURGE_WORKER_CONCURRENCY = 2;

/** BullMQ priorities (1 is first): a person's own action never waits behind a sweep. */
export const POST_PAGE_EDGE_PURGE_PRIORITY_ACTION = 1;
export const POST_PAGE_EDGE_PURGE_PRIORITY_AUTHOR = 2;
export const POST_PAGE_EDGE_PURGE_PRIORITY_SWEEP = 5;

/**
 * Pacing of federated-media tag purges in one zone (`services/media/mediaEdgePurge.ts`).
 * Tag purges have their own Cloudflare budget, and on Free (mention.earth since
 * 2026-11-28, oxy-infra runbook 74) it is 5 calls a minute per account with a
 * bucket of 25, shared by every Free zone of the account. So one request's first
 * {@link MEDIA_EDGE_PURGE_BURST} calls per zone go at once, and each later one
 * {@link MEDIA_EDGE_PURGE_SPACING_MS} after the one before it: inside the Free
 * rate, and leaving most of the bucket to everything else. A 429 is retried
 * with the queue's backoff anyway.
 */
export const MEDIA_EDGE_PURGE_BURST = 10;

/**
 * Attempts of a media purge job: 1 initial + 14 retries, exponential from 5 s,
 * about 23 hours in all. A media answer stays at the edge for a day (a poster a
 * week), not a post page's five minutes, so a purge is worth retrying for as
 * long as the entry can still be served. Waits for the Free-plan budget
 * (`freePlanPurgeBudget.ts`) spend no attempt.
 */
export const MEDIA_EDGE_PURGE_JOB_ATTEMPTS = 15;
export const MEDIA_EDGE_PURGE_SPACING_MS = 12 * MS_PER_SECOND;

// --- Queue memory bounds ------------------------------------------------------

const SECONDS_PER_DAY = 24 * 60 * 60;
const MIB = 1024 * 1024;

/** Finished jobs a queue keeps: at most `count`, and none older than `age` seconds. */
export interface KeptJobs {
  count: number;
  age?: number;
}

const keep = (count: number, days: number): KeptJobs => ({ count, age: days * SECONDS_PER_DAY });

/**
 * Finished-job retention per queue. BullMQ applies the limits when another job
 * of the queue finishes, so the count is the bound on memory. A finished job
 * keeps its id from being added again, so the counts of completed jobs are what
 * they were and the ages generous; subscriber notifications, which rely on that
 * to announce a post once, have no age.
 */
export const QUEUE_RETENTION: Readonly<Record<string, { completed: KeptJobs; failed: KeptJobs }>> =
  {
    [FEDERATION_INBOX_QUEUE]: { completed: keep(1_000, 30), failed: keep(1_000, 14) },
    [FEDERATION_DELIVERY_QUEUE]: { completed: keep(1_000, 30), failed: keep(5_000, 14) },
    [FEDERATION_PERIODIC_QUEUE]: { completed: keep(100, 30), failed: keep(500, 14) },
    [FEDERATION_SHARING_CLEANUP_QUEUE]: { completed: keep(500, 30), failed: keep(2_000, 14) },
    [INSTAGRAM_GRAPH_SYNC_QUEUE]: { completed: keep(200, 30), failed: keep(500, 14) },
    [MEDIA_METADATA_ENRICH_QUEUE]: { completed: keep(500, 30), failed: keep(2_000, 14) },
    [SUBSCRIBER_NOTIFICATION_QUEUE]: { completed: { count: 500 }, failed: keep(2_000, 14) },
    [ACCOUNT_ERASURE_QUEUE]: { completed: keep(500, 30), failed: keep(2_000, 30) },
    [POST_PAGE_EDGE_PURGE_QUEUE]: { completed: keep(500, 30), failed: keep(2_000, 14) },
    [FEDERATION_FOLLOW_SYNC_QUEUE]: { completed: keep(500, 30), failed: keep(5_000, 30) },
    [ATPROTO_REPO_WRITES_QUEUE]: { completed: keep(500, 7), failed: keep(2_000, 14) },
  };

/** Stack traces a job keeps, and the longest failure text it stores. */
export const JOB_STACK_TRACE_LIMIT = 1;
export const JOB_ERROR_MESSAGE_MAX_CHARS = 300;
export const JOB_ERROR_STACK_MAX_CHARS = 1_000;

/** Entries a queue's event stream keeps; nothing here reads it back. */
export const QUEUE_EVENTS_MAX_LENGTH = 1_000;

/** What a queue may hold at once, when capacity is enforced (`queue/capacity`). */
export interface QueueCapacity {
  /** Jobs not yet finished: waiting, delayed, prioritized, paused and active. */
  maxPending: number;
  /** For queues whose job data varies in size. */
  payload?: {
    /** Data up to this size is bounded by the job counts alone. */
    smallBytes: number;
    /** What all larger job data may add up to. */
    budgetBytes: number;
    /** The largest data one job may carry. */
    maxBytes: number;
  };
}

/** The periodic queue is absent: each of its schedules holds one waiting job. */
export const QUEUE_CAPACITY: Readonly<Record<string, QueueCapacity>> = {
  [FEDERATION_INBOX_QUEUE]: {
    maxPending: 8_000,
    payload: { smallBytes: 8_000, budgetBytes: 32 * MIB, maxBytes: 2 * MIB },
  },
  [FEDERATION_DELIVERY_QUEUE]: {
    maxPending: 8_000,
    payload: { smallBytes: 8_000, budgetBytes: 32 * MIB, maxBytes: 2 * MIB },
  },
  [FEDERATION_SHARING_CLEANUP_QUEUE]: { maxPending: 1_000 },
  [INSTAGRAM_GRAPH_SYNC_QUEUE]: { maxPending: 1_000 },
  [MEDIA_METADATA_ENRICH_QUEUE]: { maxPending: 20_000 },
  [SUBSCRIBER_NOTIFICATION_QUEUE]: { maxPending: 5_000 },
  [ACCOUNT_ERASURE_QUEUE]: { maxPending: 2_000 },
  [POST_PAGE_EDGE_PURGE_QUEUE]: { maxPending: 20_000 },
  // Held to in every admission mode (`queue/producers`).
  [FEDERATION_FOLLOW_SYNC_QUEUE]: { maxPending: 10_000 },
  [ATPROTO_REPO_WRITES_QUEUE]: { maxPending: 20_000 },
};

/**
 * A reservation of payload budget whose job is not there yet is kept this long,
 * and the budget is recounted at most this often.
 */
export const PAYLOAD_RESERVATION_GRACE_MS = MS_PER_MINUTE;
export const PAYLOAD_RECOUNT_INTERVAL_MS = 5 * MS_PER_SECOND;

/** What an origin is told to wait before delivering again to a full inbox. */
export const INBOX_RETRY_AFTER_SECONDS = 5 * SECONDS_PER_MINUTE;

/** How often the worker fleet publishes the shared queues' sizes. */
export const QUEUE_METRICS_INTERVAL_MS = MS_PER_MINUTE;

/** The most jobs of one queue whose data sizes a report reads. */
export const QUEUE_METRICS_SCAN_LIMIT = 20_000;
