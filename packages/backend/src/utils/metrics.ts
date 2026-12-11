import {
  createEmfPublisherIfDeployed,
  type EmfPublisher,
  type MetricDefinition as EmfMetricDefinition,
} from '@oxy.so/telemetry/metrics';
import { logger } from './logger';

/**
 * Mention's operational metrics, published to CloudWatch (`Mention/Backend`)
 * through the shared Oxy EMF publisher (`@oxy.so/telemetry/metrics`).
 *
 * This used to be a prom-client registry that nothing scraped: the only reader
 * was an IP-locked `/internal/metrics`, so every counter reset on every deploy
 * and no history existed anywhere (the discovery gate's shadow measurement
 * among them). Now each metric is aggregated in memory and written once a
 * minute as CloudWatch EMF on stdout, which the task's `awslogs` driver already
 * ships, so it has history with no agent, sidecar or scraper.
 *
 * Every metric is ONE billed CloudWatch metric (dimension `Service` only), and
 * its labels are free properties of the log line: break a metric down in Logs
 * Insights, e.g. `filter ispresent(feed_discovery_gated_total) | stats
 * sum(feed_discovery_gated_total) by reason, source, shadow`. Route x method as
 * dimensions once cost ~80 % of the account's CloudWatch bill (#1334), which
 * is why a label is promoted to a dimension only by a definition's
 * `dimensionSets`, and only when its values are a closed set enforced in
 * {@link boundedLabelValue}.
 */

export interface MetricLabels {
  [key: string]: string | number;
}

type MetricKind = 'counter' | 'gauge' | 'histogram';

interface MetricDefinition {
  kind: MetricKind;
  help: string;
  labelNames: readonly string[];
  /**
   * Series ceiling for this metric alone, when {@link MAX_SERIES_PER_METRIC} is
   * the wrong bound.
   *
   * The default cap protects against label values derived from TRAFFIC, where
   * the ceiling is whatever a caller can invent. It is the wrong instrument for
   * a metric whose label values come from a set fixed at COMPILE time — there
   * the real bound is countable, and collapsing to `other` on crossing it
   * destroys the metric instead of protecting the registry. Raise this only
   * with that argument, and state the arithmetic where it is raised.
   */
  maxSeries?: number;
  /**
   * Labels also published as CloudWatch dimensions, one dimension set per inner
   * list, beside the `[Service]` set every metric has. Each distinct combination
   * of values is a billed custom metric, so a label belongs here only when
   * {@link boundedLabelValue} closes its values to a handful, and the product
   * of those handfuls is stated where the set is named.
   */
  dimensionSets?: readonly (readonly string[])[];
}

const DEFINITIONS = {
  federation_import_content_total: {
    kind: 'counter',
    help: 'ActivityPub content normalization decisions by bounded ingest path',
    labelNames: ['path', 'decision'],
  },
  federation_signature_evaluation_total: {
    kind: 'counter',
    help: 'Inbound signatures evaluated against the signature policy, by mode, verdict, sender software and whether they met the minimum',
    labelNames: ['mode', 'outcome', 'software', 'compliant'],
  },
  /**
   * `sender_host` is the one label here that comes from traffic, and it is
   * bounded by its only writer (`connectors/activitypub/inboundSignaturePolicy.ts`)
   * before it arrives: a host is named only for an accepted (authenticated)
   * signature, and only for the first 64 software/host pairs a process sees; the
   * rest are `other`, and a rejected one is `unauthenticated`. With 21 softwares
   * and 17 violations the ceiling in one process, which runs one mode, is
   * (64 + 21) x 17 accepted + 21 x 17 rejected = 1 802 series.
   */
  federation_signature_violation_total: {
    kind: 'counter',
    help: 'What inbound signatures lacked under the signature policy, one count per violation per request',
    labelNames: ['mode', 'outcome', 'software', 'sender_host', 'violation'],
    maxSeries: 2_048,
  },
  federation_inbound_removal_retry_total: {
    kind: 'counter',
    help: 'Inbound removals given an extra wait, or refused one because too many already wait',
    labelNames: ['outcome', 'cause'],
  },
  queue_admission_refused_total: {
    kind: 'counter',
    help: 'Jobs over a queue bound, by queue, bound and mode: refused under enforce, only counted under shadow',
    labelNames: ['queue', 'reason', 'mode'],
  },
  queue_pending_jobs: {
    kind: 'gauge',
    help: 'Unfinished jobs of a queue, the delayed ones included',
    labelNames: ['queue'],
  },
  queue_delayed_jobs: {
    kind: 'gauge',
    help: 'Jobs of a queue waiting out a delay or a retry',
    labelNames: ['queue'],
  },
  queue_failed_jobs: {
    kind: 'gauge',
    help: 'Failed jobs a queue holds',
    labelNames: ['queue'],
  },
  queue_pending_data_bytes: {
    kind: 'gauge',
    help: 'Data bytes of the unfinished jobs read from a queue',
    labelNames: ['queue'],
  },
  queue_pending_large_bytes: {
    kind: 'gauge',
    help: 'Data bytes of the unfinished jobs larger than the ordinary size, which the byte budget bounds',
    labelNames: ['queue'],
  },
  queue_failed_data_bytes: {
    kind: 'gauge',
    help: 'Data bytes of the failed jobs read from a queue',
    labelNames: ['queue'],
  },
  queue_fill_percent_max: {
    kind: 'gauge',
    help: 'How full the fullest queue bound is, in percent',
    labelNames: [],
  },
  federation_import_quality_total: {
    kind: 'counter',
    help: "Probation notes judged for import: the quality judge's reason beside the text screen it replaces",
    labelNames: ['mode', 'reason', 'text_screen'],
  },
  /**
   * Every label comes from a set fixed at compile time
   * (`connectors/shared/admissionPolicy.ts`): one mode per process, 4 roads, 14
   * reasons and 12 rule/decision pairs, so at most 672 series.
   */
  federation_import_admission_total: {
    kind: 'counter',
    help: 'New remote posts offered for import, by road, reason, decision and the rule behind it',
    labelNames: ['mode', 'road', 'reason', 'decision', 'rule'],
    maxSeries: 672,
  },
  federation_import_mention_held_total: {
    kind: 'counter',
    help: 'Mentions in posts nobody asked for that name no account held here: no account is created (enforce) or would not be (shadow)',
    labelNames: ['mode', 'road', 'reason'],
  },
  /**
   * Written only by `connectors/shared/originMedia.ts`: one mode per process, 7
   * rules, 3 media types, 2 `copied` values, and 17 road/reason pairs (4 roads by
   * 3 automatic origins and `edit`, plus `none`/`requested`): at most 714 series.
   */
  federation_media_hosting_total: {
    kind: 'counter',
    help: 'Remote media items offered by an import, by the rule that hosts them or leaves them at the origin, and whether they were copied',
    labelNames: ['mode', 'rule', 'media_type', 'road', 'reason', 'copied'],
    maxSeries: 714,
  },
  federation_media_hosting_bytes_total: {
    kind: 'counter',
    help: 'Bytes copied into Oxy by imports, by rule: under shadow, the unrequested ones are what enforce would not copy',
    labelNames: ['mode', 'rule', 'media_type', 'road', 'reason'],
    maxSeries: 357,
  },
  media_proxy_origin_only_total: {
    kind: 'counter',
    help: 'Proxy requests streamed from the origin without queueing a copy, by whether it was a playlist component',
    labelNames: ['component'],
  },
  media_proxy_blocked_host_total: {
    kind: 'counter',
    help: 'Media requests refused because the host is blocked by federation policy',
    // Not `route`: that label only takes a path (`boundedLabelValue`).
    labelNames: ['endpoint'],
  },
  post_equivalence_decision_total: {
    kind: 'counter',
    help: 'Cross-post equivalence decisions, by outcome and the evidence (or the refusal) behind it',
    labelNames: ['outcome', 'reason'],
  },
  federation_inbound_gate_total: {
    kind: 'counter',
    help: 'Inbound Announce and Update verdicts: whether somebody here asked for the work',
    labelNames: ['activity', 'decision', 'reason', 'mode'],
  },
  federation_profile_view_total: {
    kind: 'counter',
    help: 'What a view of a remote profile asked for, and what the profile view policy answered',
    labelNames: ['mode', 'work', 'viewer', 'decision'],
  },
  /**
   * One count per POST. `via` is `import` (a payload that already carried the
   * totals) or `view` (a read for somebody looking), `post` says whether the
   * import stored it just now (`new`), already held it (`stored`) or could not
   * say (`unknown`). `shadow` writes nothing and counts `would_record`.
   */
  federation_origin_totals_total: {
    kind: 'counter',
    help: 'Imported posts whose origin totals were seen, by what was done with them',
    labelNames: ['mode', 'source', 'via', 'post', 'result'],
    maxSeries: 256,
  },
  /** One count per page of an origin's engager list a reader asked for. */
  federation_origin_people_total: {
    kind: 'counter',
    help: 'Pages of origin likers and reposters asked for, by what answered them',
    labelNames: ['mode', 'source', 'kind', 'result'],
    maxSeries: 256,
  },
  /**
   * The post itself, looked at while its lists are read: `check` is what the
   * origin answered, `delete` and `edit` what was (or in shadow would be) done.
   */
  federation_origin_change_total: {
    kind: 'counter',
    help: 'Origin deletions and edits seen by on-demand reads, and what was done',
    labelNames: ['mode', 'source', 'change', 'result'],
    maxSeries: 128,
  },
  federation_origin_request_total: {
    kind: 'counter',
    help: 'Remote reads of origin totals for viewed posts, sent, refused by a budget, or counted in shadow',
    labelNames: ['mode', 'source', 'result'],
  },
  feed_discovery_gated_total: {
    kind: 'counter',
    help: 'Feed discovery candidates rejected by the discovery gate',
    labelNames: ['reason', 'source', 'shadow'],
  },
  quality_store_writes_total: {
    kind: 'counter',
    help: 'Rows the quality store wrote or removed, by table',
    labelNames: ['table', 'op'],
  },
  quality_store_dropped_total: {
    kind: 'counter',
    help: 'Observations the quality store dropped: past its buffer or its hourly budget, or in a failed write',
    labelNames: ['table', 'reason'],
  },
  quality_account_history_total: {
    kind: 'counter',
    help: 'Account histories the judge needed with the quality store on, by whether a stored note answered or the posts were read',
    labelNames: ['source'],
  },
  quality_account_note_drift_total: {
    kind: 'counter',
    help: 'New account readings beside a note of the same rules, by whether the note would have judged differently',
    labelNames: ['farm_changed'],
  },
  quality_account_review_total: {
    kind: 'counter',
    help: 'Accounts the quiet-hours review read again, or failed to',
    labelNames: ['outcome'],
  },
  quality_jury_signal_total: {
    kind: 'counter',
    help: 'What applied CrowdSource decisions did to the jury quality signals, by outcome',
    labelNames: ['outcome'],
  },
  quality_viewer_signal_total: {
    kind: 'counter',
    help: '"Show less like this" said or taken back, and how many people stand behind the post it was said about',
    labelNames: ['op', 'people'],
  },
  quality_signals_effect_total: {
    kind: 'counter',
    help: 'What consulting stored notes and signals changed, or in shadow would change, by consumer',
    labelNames: ['consumer', 'mode', 'effect', 'source'],
  },
  quality_evidence_unavailable_total: {
    kind: 'counter',
    help: 'Reads of stored quality evidence that failed or rested, leaving the decision as without it',
    labelNames: ['consumer'],
  },
  feed_recommendation_rejected_total: {
    kind: 'counter',
    help: 'Recommendation candidates removed by a quality rule, by rule and feed type',
    labelNames: ['reason', 'descriptor'],
  },
  feed_recommendation_held_total: {
    kind: 'counter',
    help: 'Recommendation candidates page variety held back, as copies or over a cap',
    labelNames: ['reason', 'descriptor'],
  },
  feed_recommendation_screen_unavailable_total: {
    kind: 'counter',
    help: 'Recommendation screens that could not read their evidence and kept every candidate',
    labelNames: ['reason', 'descriptor'],
  },
  feed_author_gate_neutral_total: {
    kind: 'counter',
    help: 'Feed candidates an author-aware gate filter could not judge, and therefore kept',
    labelNames: ['reason', 'source'],
  },
  feed_request_failure_total: {
    kind: 'counter',
    help: 'Feed requests that failed, by feed type, HTTP status and the typed error code',
    labelNames: ['descriptor', 'status', 'code'],
  },
  feed_source_failed_total: {
    kind: 'counter',
    help: 'Feed candidate sources that rejected while a page was being built',
    labelNames: ['descriptor', 'source'],
  },
  oxy_user_bulk_ids_total: {
    kind: 'counter',
    help: 'Oxy user ids requested by a bulk read, by the code that asked',
    labelNames: ['source'],
  },
  oxy_user_bulk_failed_total: {
    kind: 'counter',
    help: 'Oxy user ids a bulk read could not ask about (chunk timeout, 429, 5xx), by caller',
    labelNames: ['source'],
  },
  oxy_user_resolution_partial_total: {
    kind: 'counter',
    help: 'Hydrations where Oxy did not resolve every author (they render as the placeholder), by cause',
    labelNames: ['reason'],
  },
  feed_federated_share: {
    kind: 'gauge',
    help: 'Federated share of a feed candidate pool',
    labelNames: ['descriptor'],
  },
  feed_impression_total: {
    kind: 'counter',
    help: 'Deduplicated feed impressions',
    labelNames: ['origin', 'descriptor'],
  },
  feed_interaction_signal_total: {
    kind: 'counter',
    help: 'Derived feed view and skip signals',
    labelNames: ['signal', 'descriptor'],
  },
  feed_video_playback_total: {
    kind: 'counter',
    help: 'Foreground video exposures and playback outcomes by surface, feed and media duration band',
    labelNames: ['surface', 'descriptor', 'duration_band', 'outcome'],
  },
  feed_video_played_ms: {
    kind: 'histogram',
    help: 'First-pass media milliseconds played per foreground video exposure',
    labelNames: ['surface', 'descriptor', 'duration_band'],
  },
  feed_video_watched_ms: {
    kind: 'histogram',
    help: 'Actively watched wall-clock milliseconds per foreground video exposure',
    labelNames: ['surface', 'descriptor', 'duration_band'],
  },
  feed_report_total: {
    kind: 'counter',
    help: 'Reports originating from feed surfaces',
    labelNames: ['descriptor', 'origin'],
  },
  feed_interstitial_events_total: {
    kind: 'counter',
    help: 'Feed interstitial engagement events',
    labelNames: ['kind', 'event', 'descriptor'],
  },
  federated_media_delete_stuck: {
    kind: 'gauge',
    help: 'Federated media deletions still owed after many attempts (Oxy keeps failing to answer)',
    labelNames: [],
  },
  oxy_file_reference_stuck: {
    kind: 'gauge',
    help: 'Oxy file references still owed after many attempts (Oxy keeps failing to answer)',
    labelNames: [],
  },
  federated_actor_upsert_failed_total: {
    kind: 'counter',
    help: 'Federated actor cache rows that could not be written, by protocol and refusing constraint',
    labelNames: ['protocol', 'reason'],
  },
  account_erasure_completed_total: {
    kind: 'counter',
    help: 'Oxy account erasures that completed, by where the request came from',
    labelNames: ['source'],
  },
  account_erasure_failed_total: {
    kind: 'counter',
    help: 'Oxy account erasure attempts that failed, by source (retried with a backoff up to the retry ceiling)',
    labelNames: ['source'],
  },
  account_erasure_stuck_total: {
    kind: 'counter',
    help: 'Oxy account erasure attempts that failed at the retry ceiling, so the erasure waits for an operator, by source',
    labelNames: ['source'],
  },
  account_erasure_stuck: {
    kind: 'gauge',
    help: 'Oxy account erasures at the retry ceiling that wait for an operator (measured by the reconciliation sweep)',
    labelNames: [],
  },
  account_event_refused_total: {
    kind: 'counter',
    help: 'Oxy account-event tokens that failed verification, by intake path',
    labelNames: ['source'],
  },
  oxy_account_event_webhook_total: {
    kind: 'counter',
    help: 'Oxy account-event webhook deliveries, by outcome',
    labelNames: ['outcome'],
  },
  post_page_edge_purge_failed_total: {
    kind: 'counter',
    help: 'Cloudflare edge purges (post pages, and federated media for the media_* reasons) that were given up, by reason and stage',
    labelNames: ['reason', 'stage'],
  },
  media_edge_purged_total: {
    kind: 'counter',
    help: 'Federated-media cache tags Cloudflare confirmed purged from the edge, by reason',
    labelNames: ['reason'],
  },
  post_page_edge_purged_total: {
    kind: 'counter',
    help: 'Posts whose public page Cloudflare confirmed purged from the edge, by reason',
    labelNames: ['reason'],
  },
  post_page_author_sweep_total: {
    kind: 'counter',
    help: 'Hidden-author post page checks, by result (swept, refused, unchanged, visible, no_public_posts)',
    labelNames: ['result'],
  },
  post_deletion_side_effect_failed_total: {
    kind: 'counter',
    help: 'Best-effort work after a committed post deletion that did not complete, by step',
    labelNames: ['step'],
  },
  trend_events_total: {
    kind: 'counter',
    help: 'Trending-topic impressions and presses, by surface and batch freshness',
    labelNames: ['type', 'event', 'surface', 'freshness'],
  },
  trending_calculation_total: {
    kind: 'counter',
    help: 'Trending batch calculations by outcome (success, partial, failure)',
    labelNames: ['result'],
  },
  trend_summary_total: {
    kind: 'counter',
    help: 'On-demand trend summary generations, by outcome (generated, failed)',
    labelNames: ['result'],
  },
  /**
   * `collection` is one of the consumer's four handled NSIDs and `reason` the
   * failing error's class (and SQLSTATE), so the series stay a handful; the
   * default cap bounds anything else.
   */
  jetstream_dead_letter_total: {
    kind: 'counter',
    help: 'Bluesky Jetstream events skipped after failing every attempt, by collection and error class',
    labelNames: ['collection', 'reason'],
  },
  jetstream_lag_seconds: {
    kind: 'gauge',
    help: 'How far the handled Bluesky Jetstream cursor is behind live, on the stream leader',
    labelNames: [],
  },
  jetstream_reconnect_total: {
    kind: 'counter',
    help: 'Bluesky Jetstream reconnects, by reason (closed, stalled, backpressure)',
    labelNames: ['reason'],
  },
  engagement_outbox_backlog_events: {
    kind: 'gauge',
    help: 'Engagement outbox events not yet processed',
    labelNames: [],
  },
  engagement_outbox_oldest_age_seconds: {
    kind: 'gauge',
    help: 'Age of the oldest unprocessed engagement outbox event',
    labelNames: [],
  },
  trending_batch_age_seconds: {
    kind: 'gauge',
    help: 'Age of the trending batch being served, observed on a cache miss',
    labelNames: [],
  },
  feed_ranking_duration_ms: {
    kind: 'histogram',
    help: 'Feed ranking latency in milliseconds',
    labelNames: [],
  },
  feed_ranking_posts_processed: {
    kind: 'gauge',
    help: 'Posts processed by the latest feed ranking operation',
    labelNames: [],
  },
  /**
   * `client` (`human`, `crawler`) and `route_group` (`web`, `api`, `probe`) are
   * also dimensions, so a guard reads the people's API latency as a metric
   * (`client=human, route_group=api`, statistic p95) instead of the mixed
   * latency crawled post pages dominate: 3 x 2 = 6 billed metrics, plus `other`
   * if a process ever overflows the ceiling.
   *
   * The ceiling is raised because `client` doubles the label sets, which are
   * otherwise fixed at compile time: the route templates are the code's own, and
   * the busiest task over three days (2026-11-27 to -30) recorded 102 distinct
   * method/route/status sets. Two clients make at most ~204, and `route_group`
   * follows the route except where one route answers both HTML and JSON.
   */
  http_request_duration_ms: {
    kind: 'histogram',
    help: 'HTTP request latency by normalized route, result, client and route group',
    labelNames: ['method', 'route', 'status', 'client', 'route_group'],
    maxSeries: 512,
    dimensionSets: [['client', 'route_group']],
  },
  legacy_post_payload_total: {
    kind: 'counter',
    help: 'Bounded use of transitional post-create request aliases',
    labelNames: ['variant'],
  },
  web_vital_lcp_ms: {
    kind: 'histogram',
    help: 'Real-user Largest Contentful Paint in milliseconds',
    labelNames: ['route', 'rating', 'navigation'],
  },
  web_vital_inp_ms: {
    kind: 'histogram',
    help: 'Real-user Interaction to Next Paint in milliseconds',
    labelNames: ['route', 'rating', 'navigation'],
  },
  web_vital_cls_ratio: {
    kind: 'histogram',
    help: 'Real-user Cumulative Layout Shift score',
    labelNames: ['route', 'rating', 'navigation'],
  },
  bloom_edge_identity_total: {
    kind: 'counter',
    help: 'Requests carrying the Bloom edge Worker identity headers, by whether the key proved them',
    labelNames: ['result'],
  },
  web_shell_fetch_ms: {
    kind: 'histogram',
    help: 'Fetching the SPA shell from its origin (only on a cold or stale process cache)',
    labelNames: ['status'],
  },
  web_boot_milestone_ms: {
    kind: 'histogram',
    help: 'Real-user milliseconds from navigation start to each step of a document load',
    labelNames: ['milestone', 'route', 'navigation'],
  },
  web_runtime_events_total: {
    kind: 'counter',
    help: 'Bounded browser load, navigation and runtime error events',
    labelNames: ['kind', 'route', 'result'],
  },
  /**
   * CrowdSource moderation integration. Every label value below is a closed set
   * this codebase produces — a rejection reason from the webhook middleware, a
   * delivery outcome, an enforcement action and mode. None is caller-supplied, so
   * none can mint unbounded series.
   */
  crowdsource_webhook_rejected_total: {
    kind: 'counter',
    help: 'CrowdSource webhook deliveries refused, by reason',
    labelNames: ['rejection'],
  },
  crowdsource_report_delivery_total: {
    kind: 'counter',
    help: 'Report delivery attempts to CrowdSource, by outcome',
    labelNames: ['result'],
  },
  oxy_content_referral_total: {
    kind: 'counter',
    help: "Content referred to Oxy's claim review, by reason",
    labelNames: ['reason'],
  },
  crowdsource_enforcement_total: {
    kind: 'counter',
    help: 'Enforcement actions planned or applied from a CrowdSource decision',
    labelNames: ['action', 'mode', 'result'],
  },
  /**
   * Community-note lookups and writes that CrowdSource refused or never
   * answered. `operation` is one of this module's own six calls and `code` is
   * the SDK's closed error vocabulary plus `transport`, so the series count is
   * fixed by the code rather than by traffic.
   *
   * There is deliberately no success counter: a note is attached on the ordinary
   * hydration path, which is already measured, and a per-post counter there
   * would be one increment per row of every feed page served.
   */
  crowdsource_community_notes_failure_total: {
    kind: 'counter',
    help: 'Community-note calls to CrowdSource that failed, by operation and code',
    labelNames: ['operation', 'code'],
  },
  /**
   * Database instrumentation (`db/queryMetrics.ts`).
   *
   * `table` is validated against the drizzle schema's own table names before it
   * arrives here, and `operation` is a closed set of eight — so the ceiling is
   * 8 x (88 tables + `other`) = 712 series, a number fixed by the schema rather
   * than by traffic. That is above the default cap and below `maxSeries`.
   */
  db_query_duration_ms: {
    kind: 'histogram',
    help: 'Database statement latency in milliseconds, by operation and primary table',
    labelNames: ['operation', 'table'],
    maxSeries: 1_024,
  },
  db_query_errors_total: {
    kind: 'counter',
    help: 'Database statements that rejected, by operation and primary table',
    labelNames: ['operation', 'table'],
    maxSeries: 1_024,
  },
  db_request_queries: {
    kind: 'histogram',
    help: 'Database statements issued while serving one HTTP request',
    labelNames: ['method', 'route'],
  },
  db_request_duration_ms: {
    kind: 'histogram',
    help: 'Milliseconds one HTTP request spent inside database statements',
    labelNames: ['method', 'route'],
  },
  post_evaluation_total: {
    kind: 'counter',
    help: 'Jev shadow evaluations, by outcome and the model that answered (`none` when no model did)',
    labelNames: ['outcome', 'model'],
  },
  /**
   * Oxy egress instrumentation (`utils/oxyMetrics.ts`).
   *
   * `route` is templated and capped at 24 distinct values by that module before
   * it arrives here, and `method` and `status` are the closed sets
   * `boundedLabelValue` already enforces — so the ceiling is
   * 7 methods x 25 templates x 6 status classes = 1 050 series, a number fixed
   * by the cap rather than by traffic. Only a fraction is ever populated: this
   * codebase calls a handful of Oxy routes and almost all of them are GET.
   */
  oxy_call_duration_ms: {
    kind: 'histogram',
    help: 'Oxy API call latency in milliseconds, by route template',
    labelNames: ['method', 'route', 'status'],
    maxSeries: 1_024,
  },
  oxy_request_calls: {
    kind: 'histogram',
    help: 'Oxy API calls issued while serving one HTTP request',
    labelNames: ['method', 'route'],
  },
  oxy_request_duration_ms: {
    kind: 'histogram',
    help: 'Milliseconds one HTTP request spent waiting on Oxy',
    labelNames: ['method', 'route'],
  },
} as const satisfies Record<string, MetricDefinition>;

type MetricName = keyof typeof DEFINITIONS;

const ALLOWED_DESCRIPTORS = new Set([
  'following',
  'for_you',
  'explore',
  'videos',
  'media',
  'saved',
  'trending',
  'mutuals',
  'friends_popular',
  'friends_of_friends',
  'author',
  'custom',
  'hashtag',
  'topic',
  'list',
  'feedgen',
  'unknown',
]);
const ALLOWED_ORIGINS = new Set(['local', 'federated']);
const ALLOWED_SIGNALS = new Set(['view', 'skip']);
const ALLOWED_SHADOW = new Set(['true', 'false']);
const ALLOWED_LEGACY_POST_VARIANTS = new Set([
  'content-images',
  'top-level-media',
  'top-level-text',
  'content-location-object',
  'post-location-object',
]);
const MAX_SERIES_PER_METRIC = 256;
const LABEL_VALUE_PATTERN = /^[a-zA-Z0-9_.:-]{1,64}$/;
const MODEL_REFERENCE_PATTERN =
  /^[a-z0-9][a-z0-9._-]{0,39}\/[a-zA-Z0-9._:-]{1,80}(?:@[a-zA-Z0-9._:-]{1,40})?$/;

function seriesKey(labels: Record<string, string>): string {
  return Object.entries(labels)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}=${value}`)
    .join('|');
}

function boundedLabelValue(label: string, rawValue: string): string {
  const value = rawValue.trim();
  if (label === 'method') {
    return ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(value)
      ? value
      : 'OTHER';
  }
  if (label === 'status') {
    return ['1xx', '2xx', '3xx', '4xx', '5xx'].includes(value) ? value : 'other';
  }
  if (label === 'route') {
    return /^\/[a-zA-Z0-9_./:*-]{0,119}$/.test(value) ? value : '/other';
  }
  // Both are CloudWatch dimensions (`http_request_duration_ms`): closed sets.
  if (label === 'client') {
    return value === 'human' || value === 'crawler' ? value : 'other';
  }
  if (label === 'route_group') {
    return value === 'web' || value === 'api' || value === 'probe' ? value : 'other';
  }
  if (label === 'descriptor') {
    return ALLOWED_DESCRIPTORS.has(value) ? value : 'unknown';
  }
  if (label === 'origin') {
    return ALLOWED_ORIGINS.has(value) ? value : 'unknown';
  }
  if (label === 'signal') {
    return ALLOWED_SIGNALS.has(value) ? value : 'unknown';
  }
  if (label === 'shadow') {
    return ALLOWED_SHADOW.has(value) ? value : 'false';
  }
  if (label === 'variant') {
    return ALLOWED_LEGACY_POST_VARIANTS.has(value) ? value : 'other';
  }
  if (label === 'model') {
    // `publisher/model@revision`: a handful per decisions profile, so the
    // default series cap bounds it; anything else collapses to `other`.
    return MODEL_REFERENCE_PATTERN.test(value) || value === 'none' ? value : 'other';
  }
  return LABEL_VALUE_PATTERN.test(value) ? value : 'other';
}

/** One label set of one metric, as recorded since the last {@link MetricsCollector.reset}. */
export interface MetricSeries {
  metric: MetricName;
  labels: Readonly<Record<string, string>>;
  /** Observations (histogram) or increments (counter) recorded. */
  count: number;
  /** Sum of the observed values or increments. */
  sum: number;
  /** Last value set (gauge) or observed. */
  value: number;
}

function emfDefinition(metricName: MetricName, definition: MetricDefinition): EmfMetricDefinition {
  const dimensions = definition.dimensionSets ? { dimensionSets: definition.dimensionSets } : {};
  if (definition.kind === 'counter')
    return { name: metricName, unit: 'Count', kind: 'sum', ...dimensions };
  if (definition.kind === 'gauge')
    return { name: metricName, unit: 'None', kind: 'gauge', ...dimensions };
  return {
    name: metricName,
    unit: metricName.endsWith('_ms') ? 'Milliseconds' : 'None',
    kind: 'distribution',
    ...dimensions,
  };
}

export class MetricsCollector {
  private readonly emfDefinitions = new Map<MetricName, EmfMetricDefinition>();
  private readonly series = new Map<string, Set<string>>();
  private readonly recorded = new Map<MetricName, Map<string, MetricSeries>>();

  constructor(private readonly publisher: EmfPublisher | null) {}

  recordLatency(metricName: MetricName, durationMs: number, labels?: MetricLabels): void {
    if (!Number.isFinite(durationMs) || durationMs < 0) return;
    const normalized = this.observe(metricName, 'histogram', durationMs, labels);

    if (durationMs > 1_000) {
      logger.warn('Slow operation detected', {
        metric: metricName,
        durationMs,
        labels: normalized,
      });
    }
  }

  /**
   * Observe a histogram sample without a slow-operation warning. Use this for
   * counts and browser timings, where the one-second server operation threshold
   * in {@link recordLatency} does not describe the sample.
   */
  observeValue(metricName: MetricName, value: number, labels?: MetricLabels): void {
    if (!Number.isFinite(value) || value < 0) return;
    this.observe(metricName, 'histogram', value, labels);
  }

  incrementCounter(metricName: MetricName, value = 1, labels?: MetricLabels): void {
    if (!Number.isFinite(value) || value < 0) return;
    this.observe(metricName, 'counter', value, labels);
  }

  setGauge(metricName: MetricName, value: number, labels?: MetricLabels): void {
    if (!Number.isFinite(value)) return;
    this.observe(metricName, 'gauge', value, labels);
  }

  /** Test-only synchronous view of a bounded counter series. */
  getCounter(metricName: MetricName, labels?: MetricLabels): number {
    return this.lookup(metricName, 'counter', labels)?.sum ?? 0;
  }

  /** Test-only synchronous view of a bounded gauge series. */
  getGauge(metricName: MetricName, labels?: MetricLabels): number {
    return this.lookup(metricName, 'gauge', labels)?.value ?? 0;
  }

  /** Every label set recorded since the last reset, for one metric or all (tests). */
  getSeries(metricName?: MetricName): MetricSeries[] {
    const metricsToRead = metricName ? [metricName] : [...this.recorded.keys()];
    return metricsToRead.flatMap((name) =>
      [...(this.recorded.get(name)?.values() ?? [])].map((entry) => ({
        ...entry,
        labels: { ...entry.labels },
      })),
    );
  }

  reset(): void {
    this.recorded.clear();
    this.series.clear();
  }

  /** Flush the last interval during graceful shutdown. */
  stop(): void {
    this.publisher?.stop();
  }

  private observe(
    metricName: MetricName,
    kind: MetricKind,
    value: number,
    labels: MetricLabels | undefined,
  ): Record<string, string> {
    const definition = this.definitionFor(metricName, kind);
    const normalized = this.normalizeLabels(metricName, definition, labels);
    const key = seriesKey(normalized);
    const byLabels = this.recorded.get(metricName) ?? new Map<string, MetricSeries>();
    this.recorded.set(metricName, byLabels);
    const entry = byLabels.get(key) ?? {
      metric: metricName,
      labels: normalized,
      count: 0,
      sum: 0,
      value: 0,
    };
    entry.count += 1;
    entry.sum += value;
    entry.value = value;
    byLabels.set(key, entry);

    let emf = this.emfDefinitions.get(metricName);
    if (!emf) {
      emf = emfDefinition(metricName, definition);
      this.emfDefinitions.set(metricName, emf);
    }
    this.publisher?.record(emf, value, normalized);
    return normalized;
  }

  private lookup(
    metricName: MetricName,
    kind: MetricKind,
    labels: MetricLabels | undefined,
  ): MetricSeries | undefined {
    const definition = this.definitionFor(metricName, kind);
    const normalized = this.normalizeLabels(metricName, definition, labels, false);
    return this.recorded.get(metricName)?.get(seriesKey(normalized));
  }

  private definitionFor(metricName: MetricName, expectedKind: MetricKind): MetricDefinition {
    const definition = DEFINITIONS[metricName] as MetricDefinition | undefined;
    if (!definition) {
      throw new Error(`Unknown metric: ${String(metricName)}`);
    }
    if (definition.kind !== expectedKind) {
      throw new Error(`Metric ${metricName} is a ${definition.kind}, not a ${expectedKind}`);
    }
    return definition;
  }

  private normalizeLabels(
    metricName: MetricName,
    definition: MetricDefinition,
    labels?: MetricLabels,
    registerSeries = true,
  ): Record<string, string> {
    const normalized: Record<string, string> = {};
    for (const label of definition.labelNames) {
      normalized[label] = boundedLabelValue(label, String(labels?.[label] ?? 'unknown'));
    }

    if (!registerSeries) return normalized;

    const key = seriesKey(normalized);
    const knownSeries = this.series.get(metricName) ?? new Set<string>();
    const ceiling = definition.maxSeries ?? MAX_SERIES_PER_METRIC;
    // Reserve the final slot for the collapsed `other` series. Otherwise the
    // first overflow could create a 257th series before later values converge.
    if (!knownSeries.has(key) && knownSeries.size >= ceiling - 1) {
      for (const label of definition.labelNames) normalized[label] = 'other';
    }
    knownSeries.add(seriesKey(normalized));
    this.series.set(metricName, knownSeries);
    return normalized;
  }
}

/**
 * Published only on ECS, where CloudWatch extracts EMF from the task's
 * `awslogs` stream; anywhere else the lines would be noise in a terminal.
 */
export const metrics = new MetricsCollector(
  createEmfPublisherIfDeployed({ namespace: 'Mention/Backend', service: 'mention' }),
);
