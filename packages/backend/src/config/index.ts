import {
  readManagedDeployment,
  withManagedDeploymentEnvironment,
  mcpDeploymentIdentity,
} from '@mention/shared-types/deployment';
import * as z from 'zod';
import { MAX_POST_TEXT_LENGTH } from '@mention/shared-types/post';
import { MENTION_SERVICE_APPLICATION_ID } from '@oxy.so/mention-contracts';

const withoutTrailingSlash = (value: string): string => value.replace(/\/+$/, '');

const emptyAsUndefined = (value: unknown): unknown =>
  typeof value === 'string' && value.trim().length === 0 ? undefined : value;

const optionalString = (minimumLength = 1) =>
  z.preprocess(emptyAsUndefined, z.string().min(minimumLength).optional());

const trimmedOptionalString = z.preprocess(emptyAsUndefined, z.string().trim().min(1).optional());

const booleanFromEnv = (fallback: boolean) =>
  z.preprocess(
    emptyAsUndefined,
    z
      .enum(['true', 'false'])
      .default(fallback ? 'true' : 'false')
      .transform((value) => value === 'true'),
  );

const httpUrl = z
  .string()
  .trim()
  .url()
  .refine((value) => {
    const protocol = new URL(value).protocol;
    return protocol === 'http:' || protocol === 'https:';
  }, 'must use http:// or https://');

const httpOrigin = httpUrl
  .refine((value) => {
    const url = new URL(value);
    return (
      /^\/*$/.test(url.pathname) &&
      url.search.length === 0 &&
      url.hash.length === 0 &&
      url.username.length === 0 &&
      url.password.length === 0
    );
  }, 'must be an origin without credentials, path, query or fragment')
  .transform(withoutTrailingSlash);

const optionalHttpOrigin = z.preprocess(emptyAsUndefined, httpOrigin.optional());

/** The value that turns a defaulted origin list off; blank still means "use the default". */
const NO_ORIGINS = 'none';

/**
 * A comma-separated list of origins. Absent or blank takes `fallback`, `none`
 * is the empty list, and every entry must be a bare origin (`httpOrigin`).
 */
const commaSeparatedOrigins = (fallback: readonly string[]) =>
  z.preprocess((value) => {
    if (value === undefined || value === null) return [...fallback];
    if (Array.isArray(value)) return value;
    const text = String(value).trim();
    if (text.length === 0) return [...fallback];
    if (text.toLowerCase() === NO_ORIGINS) return [];
    return text
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);
  }, z.array(httpOrigin));

const redisUrl = z
  .string()
  .trim()
  .url()
  .refine((value) => {
    const protocol = new URL(value).protocol;
    return protocol === 'redis:' || protocol === 'rediss:';
  }, 'must use redis:// or rediss://');

const optionalRedisUrl = z.preprocess(emptyAsUndefined, redisUrl.optional());

const domain = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .refine(
    (value) =>
      value === 'localhost' ||
      /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(
        value,
      ),
    'must be a DNS hostname',
  );

const optionalDomain = z.preprocess(emptyAsUndefined, domain.optional());

/** The value of `FEDERATION_HANDLE_DOMAIN_ACCOUNTS` that switches every local account. */
export const ALL_HANDLE_DOMAIN_ACCOUNTS = 'all';

/** The most rows, and the most Follows, one follow sync override may name. */
export const FOLLOW_SYNC_OVERRIDE_CEILING = 20_000;

/** One held tick the follow sync's breaker may let through, and how much of it. */
export interface FollowSyncOverride {
  /** The instant the held feed cursor names, as the breaker's log gives it. */
  heldAtMs: number;
  maxRemovals: number;
  maxFollows: number;
}

/** A local username as a rollout list names it: lowercase, no `@`, no separators. */
const handleRolloutUsername = z
  .string()
  .regex(/^[a-z0-9_][a-z0-9_.-]{0,63}$/, 'must be a local username (no @, spaces or commas)');

/**
 * `FEDERATION_HANDLE_DOMAIN_ACCOUNTS`: the local accounts whose fediverse handle is
 * on `FEDERATION_HANDLE_DOMAIN`. Absent or blank is nobody, `all` is everyone,
 * anything else a comma-separated list of usernames (case-insensitive). `all`
 * beside names is refused rather than guessed at.
 */
const handleDomainAccounts = z.preprocess(
  (value) => {
    if (value === undefined || value === null) return [];
    if (Array.isArray(value)) return value;
    const text = String(value).trim().toLowerCase();
    if (text === ALL_HANDLE_DOMAIN_ACCOUNTS) return ALL_HANDLE_DOMAIN_ACCOUNTS;
    return [
      ...new Set(
        text
          .split(',')
          .map((entry) => entry.trim())
          .filter(Boolean),
      ),
    ];
  },
  z.union([
    z.literal(ALL_HANDLE_DOMAIN_ACCOUNTS),
    z
      .array(handleRolloutUsername)
      .refine(
        (names) => !names.includes(ALL_HANDLE_DOMAIN_ACCOUNTS),
        '`all` switches everyone and cannot be listed beside usernames',
      ),
  ]),
);

/**
 * The only schema allowed to read backend runtime environment variables.
 *
 * It names ONLY what a deployment must hand the process: its secrets, its data
 * stores, and the identity of the one deployment it is (the web and federation
 * domains the read-only `mention.org` identity service and a managed deployment
 * set for themselves). Everything else is a constant in
 * {@link fixedEnvironment}: a tunable, a limit, a TTL, a model or host name, a
 * rollout switch. Production's own origins are the defaults
 * {@link withProductionInstance} applies, so its task environment is `NODE_ENV`
 * and its secrets. Invalid supplied values fail fast; defaults apply only when a
 * value is absent or blank, never when it is malformed.
 */
const environmentSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    MENTION_PROCESS_ROLE: z.enum(['combined', 'backend', 'worker']).default('combined'),
    // Where this process listens, when that is not the default: 3000 in
    // production (what the image exposes and health-checks), 4110 elsewhere.
    // docker-compose.yml runs the image in development and sets 3000.
    PORT: z.preprocess(emptyAsUndefined, z.coerce.number().int().min(1).max(65_535).optional()),

    // Data stores. DATABASE_URL is optional in the schema so a task that does not
    // touch the database (and every unit test) still parses; every entry point
    // that needs a pool asserts it for itself.
    DATABASE_URL: trimmedOptionalString,
    REDIS_URL: optionalRedisUrl,
    /**
     * Where BullMQ keeps its jobs, when that is not the cache. The cache Redis
     * evicts keys carrying a TTL under memory pressure (`volatile-lru`), and
     * BullMQ's job locks carry one: an evicted lock reads as a stalled job,
     * which runs twice. It is meant to name a `noeviction` instance.
     * Unset, the queues use the cache connection above (local development).
     */
    QUEUE_REDIS_URL: optionalRedisUrl,

    // The identity of THIS deployment. Production's values are the defaults
    // `withProductionInstance` fills in; the mention.org identity service and a
    // managed deployment (`MENTION_DEPLOYMENT_CONFIG`) name their own.
    MENTION_PUBLIC_API_URL: optionalHttpOrigin,
    MENTION_WEB_ORIGIN: z.preprocess(emptyAsUndefined, httpOrigin.default('https://mention.earth')),
    // More web origins served by THIS service, answered exactly like
    // MENTION_WEB_ORIGIN: the same apex web plane, CORS and well-known documents.
    // They are aliases, never canonical: canonical links, OG URLs, sitemaps and
    // every ActivityPub id stay on MENTION_WEB_ORIGIN / FEDERATION_DOMAIN. Their
    // hosts are also accepted as the domain of a WebFinger `acct:`, which resolves
    // to the same local actor. `none` turns them off; a managed deployment has none
    // unless it names some (`parseRuntimeEnvironment`). docs/mention-org-domain-move.md
    MENTION_WEB_ALIAS_ORIGINS: commaSeparatedOrigins(['https://mention.org']),
    MENTION_API_ORIGIN: z.preprocess(
      emptyAsUndefined,
      httpOrigin.default('https://api.mention.earth'),
    ),
    // The static Expo export. A Cloudflare Worker on its own hostname, NOT the
    // apex: `mention.earth` is this backend, and asking it for the shell would loop.
    WEB_SHELL_ORIGIN: z.preprocess(
      emptyAsUndefined,
      httpOrigin.default('https://shell.mention.earth'),
    ),
    MENTION_MCP_PUBLIC_URL: z.preprocess(
      emptyAsUndefined,
      httpOrigin.default('https://mcp.mention.earth'),
    ),
    FEDERATION_DOMAIN: z.preprocess(emptyAsUndefined, domain.default('mention.earth')),
    ACTOR_DOMAIN: optionalDomain,
    FEDERATION_ENABLED: booleanFromEnv(true),
    /**
     * An ActivityPub `Move` between two identities of this instance
     * (`connectors/activitypub/federationMove.ts`). On the NEW identity,
     * `FEDERATION_ALSO_KNOWN_AS_DOMAIN` is the old domain every actor lists in
     * `alsoKnownAs`. On the OLD identity, `FEDERATION_MOVED_TO_DOMAIN` is the new
     * domain the accounts in `FEDERATION_MOVED_TO_ACCOUNTS` (usernames or `all`)
     * publish as `movedTo`.
     */
    FEDERATION_ALSO_KNOWN_AS_DOMAIN: optionalDomain,
    FEDERATION_MOVED_TO_DOMAIN: optionalDomain,
    FEDERATION_MOVED_TO_ACCOUNTS: handleDomainAccounts,
    MENTION_OXY_CLIENT_ID: trimmedOptionalString,
    // Retired: the process attests its workload role. Naming either refuses boot.
    OXY_SERVICE_API_KEY: trimmedOptionalString,
    OXY_SERVICE_API_SECRET: optionalString(),
    MENTION_SERVICE_APPLICATION_ID: trimmedOptionalString,

    // Secrets.
    // Presented to WEB_SHELL_ORIGIN on every request. The shell Worker serves
    // nothing without it (`main:packages/frontend/worker/index.js`), which is what
    // stops the export being a second, CORS-less copy of the app on a public
    // hostname. Required in production — see `validateEnvironment`; optional
    // elsewhere so a local `expo export` can be served without one.
    MENTION_SHELL_ACCESS_KEY: optionalString(32),
    /**
     * Shared with the Bloom web's edge Worker (its secret `BLOOM_EDGE_KEY`). A
     * request that presents it (`X-Bloom-Edge-Key`) is the Worker's, so its
     * `X-Bloom-Client-IP` and `X-Bloom-Verified-Bot` are the reader's address and
     * the edge's verdict for the reader (`middleware/bloomEdgeIdentity.ts`).
     * Unset, those headers are always dropped.
     */
    BLOOM_EDGE_KEY: optionalString(32),
    /**
     * The proof that a request crossed Mention's own Cloudflare zones: a
     * request-header Transform Rule on the API hosts sets it as
     * `X-Cloudflare-Origin-Key` (replacing anything a client sent), and only then
     * does `CF-IPCountry` count (`middleware/bloomEdgeIdentity.ts`). Its own key,
     * never the Worker's: a value in zone rules is readable from the dashboard, and
     * it proves nothing but the zone. Made once by CI with the rules
     * (`.github/scripts/sync-origin-country-key.sh`). Unset, the reader's country
     * is unknown.
     */
    ORIGIN_COUNTRY_KEY: optionalString(32),
    /** Root secret for the HMAC subkeys that sign HLS segments and GIF proxy URLs. */
    MENTION_PRIVATE_KEY: optionalString(),
    /**
     * The admin password of Mention's own PDS (`pds.mention.org`), the same SSM
     * parameter the PDS reads as `PDS_ADMIN_PASSWORD`. Invites, handle moves,
     * deactivation and deletion of Mention's Bluesky accounts are admin calls
     * (docs/bluesky-native.md). Unset, no account is created.
     */
    ATPROTO_PDS_ADMIN_PASSWORD: optionalString(16),
    /**
     * The former MCP token-signing secret. Nothing signs with it since the
     * Mention-issued MCP tokens were retired (2026-10-02); it stays only as the
     * last fallback salt in `getIpHashSalt`, which deployments without an
     * `IP_HASH_SALT` still rely on to boot.
     */
    MENTION_MCP_JWT_SECRET: optionalString(32),
    IP_HASH_SALT: optionalString(16),
    GIF_MEDIA_PROXY_SECRET: optionalString(32),
    KLIPY_APP_KEY: trimmedOptionalString,
    /**
     * The signing secret Oxy returned when Mention's file-events endpoint was
     * set (`PUT /applications/:id/files-webhook`, shown once). Without it the
     * route still answers Oxy's endpoint challenge — which is how the secret is
     * obtained in the first place — and refuses every event with 503, which Oxy
     * retries. `…_PREVIOUS` is accepted too, for a rotation.
     */
    OXY_FILES_WEBHOOK_SECRET: optionalString(16),
    OXY_FILES_WEBHOOK_SECRET_PREVIOUS: optionalString(16),
    /** CrowdSource signs each endpoint's webhooks with its own secret, not an identity. */
    CROWDSOURCE_WEBHOOK_SECRET: optionalString(16),
    CROWDSOURCE_WEBHOOK_SECRET_PREVIOUS: optionalString(16),
    /** Meta Graph (Instagram). The connector is a constant OFF until it launches. */
    META_GRAPH_ACCESS_TOKEN: trimmedOptionalString,
    META_IG_BUSINESS_ACCOUNT_ID: z.preprocess(
      emptyAsUndefined,
      z
        .string()
        .trim()
        .regex(/^\d{1,32}$/, 'META_IG_BUSINESS_ACCOUNT_ID must be a numeric Instagram user id')
        .optional(),
    ),
    /** Purges a post's public page from Cloudflare's edge; scoped to Cache Purge only. */
    CLOUDFLARE_PURGE_TOKEN: trimmedOptionalString,
    /** The service account JSON, base64; its `project_id` is the project (`getFirebaseConfig`). */
    FIREBASE_SERVICE_ACCOUNT_BASE64: trimmedOptionalString,

    /** Peable's signing secret for `POST /webhooks/peable/boost` (docs/boost.md). */
    BOOST_PEABLE_WEBHOOK_SECRET: trimmedOptionalString,

    /** Peable's signing secret for `POST /webhooks/peable/tips` (docs/tips.md). */
    TIPS_PEABLE_WEBHOOK_SECRET: trimmedOptionalString,
  })
  .superRefine((environment, context) => {
    if (
      environment.MENTION_PROCESS_ROLE !== 'combined' &&
      !(environment.REDIS_URL || environment.QUEUE_REDIS_URL)
    ) {
      context.addIssue({
        code: 'custom',
        path: ['MENTION_PROCESS_ROLE'],
        message:
          'split backend/worker processes require Redis for queue delivery and realtime events',
      });
    }
    if (environment.OXY_SERVICE_API_KEY || environment.OXY_SERVICE_API_SECRET) {
      context.addIssue({
        code: 'custom',
        path: ['OXY_SERVICE_API_KEY'],
        message:
          'Oxy service keys are retired here; configure an infrastructure workload role instead',
      });
    }
    if (
      environment.FIREBASE_SERVICE_ACCOUNT_BASE64 &&
      !firebaseProjectId(environment.FIREBASE_SERVICE_ACCOUNT_BASE64)
    ) {
      context.addIssue({
        code: 'custom',
        path: ['FIREBASE_SERVICE_ACCOUNT_BASE64'],
        message: 'must be a base64 service account JSON with a project_id',
      });
    }
  });

/**
 * Every environment variable the backend reads, and no other. A test holds this
 * list to secrets, stores, deployment identity and the Boost switches, so a
 * tunable or rollout switch cannot come back as a variable: add a constant to
 * {@link fixedEnvironment} instead.
 */
export const RUNTIME_ENVIRONMENT_KEYS: readonly string[] = Object.keys(environmentSchema.shape);

/** Production's own instance: what an unset origin or domain means there. */
const PRODUCTION_INSTANCE = {
  /** mention.org is the web domain and the fediverse identity; mention.earth keeps only the moved actors and Bluesky handles. */
  webOrigin: 'https://mention.org',
  webAliasOrigins: 'https://mention.earth',
  /**
   * Where the URLs this API writes for its own `/media/*` routes point (the media proxy, posters, GIFs): mention.org's
   * API host. api.mention.earth serves the same routes until it is retired (docs/mention-org-vacate-earth.md); a media URL is
   * resolved on every read, never stored, so nothing written before needs rewriting.
   */
  publicApiUrl: 'https://api.mention.org',
  /**
   * The ActivityPub Move (docs/mention-org-vacate-earth.md). The service that names
   * no `FEDERATION_DOMAIN` (the main service) is the NEW identity, mention.org,
   * and lists the old actors in `alsoKnownAs`. The old identity (the service that
   * names `FEDERATION_DOMAIN=mention.earth`, read-only) publishes `movedTo`.
   */
  movedFromDomain: 'mention.earth',
  movedToDomain: 'mention.org',
} as const;

/** Cloudflare zone ids of the web hosts, for the post-page edge purge. Ids, not secrets. */
const WEB_HOST_PURGE_ZONES: Readonly<Record<string, string>> = {
  'mention.org': 'ddc06f6e288850f424a6c06d24fbd605',
  'mention.earth': '6c2a616f72102ee543329c87fa3b5e08',
};

/** Zones on Cloudflare's Free plan: mention.earth since 2026-11-28 (oxy-infra runbook 74). */
const FREE_PLAN_ZONES: readonly string[] = ['6c2a616f72102ee543329c87fa3b5e08'];

/**
 * Every former environment variable that is now a constant: tunables, limits,
 * TTLs, host names and rollout switches. Where a switch is still rolling out its
 * value is production's current one; changing it is a code change, reviewed and
 * deployed like any other. The Oxy catalogue binding is next to its reader
 * (`utils/oxyHelpers.ts`).
 */
function fixedEnvironment(nodeEnv: 'development' | 'test' | 'production') {
  type Mode = 'off' | 'shadow' | 'enforce';
  const mode = (value: Mode): Mode => value;
  // A few switches have launched in production but have not been turned on in the
  // suites written against their neutral defaults; a test run keeps those, as it
  // does for the metrics above. Everything else is one value everywhere.
  const launched = nodeEnv !== 'test';
  return {
    LOG_LEVEL: undefined as
      | 'trace'
      | 'debug'
      | 'info'
      | 'warn'
      | 'error'
      | 'fatal'
      | 'silent'
      | undefined,
    APPLE_TEAM_ID: undefined as string | undefined,
    /** Extra App Links certificates; none, since Play signs `org.mention.app` with the ecosystem key (appAssociation.routes.ts). */
    ANDROID_APP_SIGNING_SHA256: [] as string[],

    // A test run opens one pool per worker against one shared server: smaller there.
    PG_MAX_POOL_SIZE: nodeEnv === 'test' ? 8 : 20,
    PG_IDLE_TIMEOUT_SECONDS: 30,
    PG_CONNECT_TIMEOUT_SECONDS: 10,
    PG_MAX_LIFETIME_SECONDS: 1_800,
    /** `statement_timeout` for the pool a one-shot script or gate opens; 0 lifts it. */
    PG_SCRIPT_STATEMENT_TIMEOUT_MS: 300_000,
    /** Per-statement timing and the slow-query log; off under test (observability is not behaviour). */
    DB_QUERY_METRICS_ENABLED: nodeEnv !== 'test',
    DB_SLOW_QUERY_MS: 200,
    OXY_REQUEST_METRICS_ENABLED: nodeEnv !== 'test',

    /** `queue/capacity`: `shadow` measures what would be refused and adds every job. */
    QUEUE_ADMISSION_MODE: mode('shadow'),

    CACHE_USER_TTL: 300,
    CACHE_POST_TTL: 120,
    CACHE_FEED_TTL: 900,
    CACHE_FOLLOW_TTL: 600,
    FEDIVERSE_SHARING_CACHE_TTL_SECONDS: 600,
    VIEWER_RECENT_TOPICS_TTL_SECONDS: 6 * 60 * 60,
    USER_SUMMARY_CACHE_TTL_SECONDS: 10 * 60,
    // Deliberately the shortest cache TTL: it holds an AUTHORIZATION answer (which
    // channels' inboxes a person may read), and its staleness window is exactly how
    // long a removed operator keeps reading (`services/notifications/notificationInbox.ts`).
    NOTIFICATION_INBOX_CACHE_TTL_SECONDS: 60,
    DWELL_AGGREGATE_TTL_SECONDS: 7 * 24 * 60 * 60,
    SYRA_PODCAST_CACHE_TTL_SECONDS: 300,

    OXY_API_URL: 'https://api.oxy.so',
    CLARITY_API_URL: 'https://api.clarity.surf',
    OXY_MEDIA_CDN_ORIGIN: 'https://cloud.oxy.so',
    SYRA_API_URL: 'https://api.syra.fm',
    /** `@mercaria.co/sdk`'s own production origins apply: no Mercaria host is written here. */
    MERCARIA_API_URL: undefined as string | undefined,
    MERCARIA_WEB_URL: undefined as string | undefined,
    /** The API hosts' other origin (served by this same service); only the CSP reads it. */
    MENTION_API_ALIAS_ORIGINS: ['https://api.mention.org'],

    FEDERATION_HANDLE_DOMAIN: undefined as string | undefined,
    FEDERATION_HANDLE_DOMAIN_ACCOUNTS: [] as string[] | 'all',
    OXY_IDENTITY_APEX: undefined as string | undefined,
    FEDERATION_MAX_CONTENT_LENGTH: 50_000,
    FEDERATION_DELIVERY_RETRIES: 5,
    FEDERATION_BLOCKED_DOMAINS: [] as string[],
    /** The request header the edge sets for a verified bot (`utils/crawlerRequest.ts`). */
    CRAWLER_SIGNAL_HEADER: 'x-verified-bot',
    CROSSPOST_RECHECK_INTERVAL_MS: 60_000,
    CROSSPOST_RECHECK_BATCH_SIZE: 100,

    // Federation and quality switches, at production's value. `off | shadow |
    // enforce`: shadow measures and decides nothing; enforce applies.
    FEDERATION_DISCOVERY_ADMISSION: mode('enforce'),
    FEDERATION_FOLLOWED_POLL_BACKOFF: mode('shadow'),
    FEDERATION_PROFILE_VIEW_POLICY: mode('shadow'),
    FEDERATION_SIGNATURE_POLICY: 'report' as 'off' | 'report' | 'enforce',
    FEDERATION_IMPORT_QUALITY: mode(launched ? 'enforce' : 'shadow'),
    FEDERATION_IMPORT_ADMISSION: mode('shadow'),
    FEDERATION_ORIGIN_TOTALS: mode(launched ? 'enforce' : 'shadow'),
    FEDERATION_ORIGIN_TOTALS_DISPLAY: (launched ? 'on' : 'off') as 'off' | 'on',
    FEDERATION_ORIGIN_PEOPLE: mode('off'),
    FEDERATION_ORIGIN_CHANGES: mode('off'),
    FEDERATION_FOLLOW_SYNC: mode('off'),
    FEDERATION_FOLLOW_SYNC_OVERRIDE: undefined as FollowSyncOverride | undefined,
    FEDERATION_INBOUND_GATE: mode('shadow'),
    QUALITY_STORE: mode('off'),
    QUALITY_ACCOUNT_REVIEW: true,
    QUALITY_SIGNALS: mode('off'),
    QUALITY_FEEDBACK: mode(launched ? 'enforce' : 'off'),

    FEDERATION_MEDIA_CACHE_WRITE_ENABLED: true,
    FEDERATION_MEDIA_CACHE_EVICTION_ENABLED: true,
    FEDERATION_MEDIA_CACHE_EVICTION_BATCH_SIZE: 500,
    FEDERATION_MEDIA_CACHE_EVICTION_INTERVAL_MS: 10 * 60_000,
    /** Never above Oxy's 240 cache deletes a minute per application. */
    FEDERATION_MEDIA_CACHE_EVICTION_DELETES_PER_MINUTE: 120,

    MENTION_GOLD_ETHOS_CHECK_ENABLED: launched,
    /** Oxy account ids of Mention's own official accounts. */
    MENTION_INSIGHTS_OFFICIAL_ACCOUNT_IDS:
      '69b2d3df5d12f58c9800d651,6a4341961ad60df36c187337,6a30ddd30ef11d23d365b209,01a0f389-d325-77b2-876b-755cc02a408c',

    ATPROTO_ENABLED: true,
    ATPROTO_APPVIEW: 'public.api.bsky.app',
    ATPROTO_PLC_DIRECTORY: 'plc.directory',
    ATPROTO_JETSTREAM_ENABLED: true,
    /** Jetstream v2 origins, tried in order and rotated on reconnect; us-west first (the backend runs in us-west-2). */
    ATPROTO_JETSTREAM_URL: [
      'wss://jetstream.us-west.bsky.network',
      'wss://jetstream.us-east.bsky.network',
    ],

    EDGE_CACHE_PURGE_ENABLED: nodeEnv === 'production',
    CLOUDFLARE_PURGE_ZONES: undefined as
      | ReadonlyArray<{ host: string; zoneId: string }>
      | undefined,
    CLOUDFLARE_MEDIA_PURGE_ZONES: undefined as
      | ReadonlyArray<{ host: string; zoneId: string }>
      | undefined,
    CLOUDFLARE_FREE_PLAN_ZONES: FREE_PLAN_ZONES,

    /** Instagram (Business Discovery) is not launched: off, and inert without its credentials. */
    INSTAGRAM_GRAPH_ENABLED: false,
    META_GRAPH_API_VERSION: 'v23.0',
    INSTAGRAM_GRAPH_FOLLOW_BACKFILL_LIMIT: 50,
    FEDERATED_MEDIA_DELETE_ENABLED: true,
    GIF_LIBRARY_WRITE_ENABLED: true,
    KLIPY_MEDIA_HOSTS: ['klipy.com'],
    FFMPEG_PATH: 'ffmpeg',
    POST_CLASSIFICATION_ENABLED: false,
    TREND_PEOPLE_ENABLED: true,
    TOPIC_OBSERVATIONS_ENABLED: true,

    /** The Oxy application id of Oxy Move, the only caller the content-import API admits. */
    MOVE_APPLICATION_ID: '4bac8f1baed68fd02d65d592' as string | undefined,

    /**
     * Paid Boost's Peable checkout (docs/boost.md): the Oxy merchant, on which
     * Mention sells its own product in its own app scope. A deployment without the
     * webhook secret answers `payment_unavailable`.
     */
    BOOST_PEABLE_MERCHANT_ID: 'merch_e78538355d2d3c5be4da912a',
    BOOST_PEABLE_PRODUCT_ID: 'prod_05c6f7dabe677bc9833e5b88',
    BOOST_PEABLE_MODE: 'live' as 'test' | 'live',
    BOOST_PEABLE_RETURN_URL: 'https://mention.org/',
    /** Peable's "General - Electronically Supplied Services", the merchant's default. */
    BOOST_PEABLE_TAX_CODE: 'txcd_10000000',
    /** The date of the published Terms (`BOOST_TERMS_URL`); change it when their Boost section changes. */
    BOOST_TERMS_VERSION: '2026-12-31',

    CROWDSOURCE_BASE_URL: undefined as string | undefined,
    CROWDSOURCE_OUTBOX_BATCH_SIZE: 50,
    CROWDSOURCE_OUTBOX_POLL_INTERVAL_MS: 5_000,
    /** `observe` stores and plans decisions and removes nothing (§14.6's safe rollout). */
    CROWDSOURCE_ENFORCEMENT_MODE: 'observe' as 'observe' | 'manual' | 'automatic',
  };
}

type FixedEnvironment = ReturnType<typeof fixedEnvironment>;
export type RuntimeEnvironment = z.output<typeof environmentSchema> & FixedEnvironment;
type EnvironmentSource = Readonly<Record<string, string | undefined>>;

/**
 * A managed deployment answers on its own origin only: the public instance's
 * `mention.org` aliases are not its hosts, so absent or blank means `none` there.
 * A value the operator names is still honoured.
 */
function withoutPublicAliasDefaults(source: EnvironmentSource): EnvironmentSource {
  if (!readManagedDeployment(source)) return source;
  if (source.MENTION_WEB_ALIAS_ORIGINS?.trim()) return source;
  return { ...source, MENTION_WEB_ALIAS_ORIGINS: NO_ORIGINS };
}

/**
 * Production's own origins and its Move, for whatever the task did not name.
 * Only a production process that is not a managed deployment takes them, so
 * development, tests and a tenant keep the neutral defaults. The main service
 * names no domain and is the NEW identity (mention.org, `alsoKnownAs` the old
 * actors); the read-only old identity names `FEDERATION_DOMAIN=mention.earth`
 * and is the one given `movedTo`.
 */
function withProductionInstance(source: EnvironmentSource): EnvironmentSource {
  if (source.NODE_ENV !== 'production' || readManagedDeployment(source)) return source;
  const resolved: Record<string, string | undefined> = { ...source };
  const fill = (key: string, value: string) => {
    if (!resolved[key]?.trim()) resolved[key] = value;
  };
  fill('MENTION_WEB_ORIGIN', PRODUCTION_INSTANCE.webOrigin);
  fill('MENTION_WEB_ALIAS_ORIGINS', PRODUCTION_INSTANCE.webAliasOrigins);
  fill('MENTION_PUBLIC_API_URL', PRODUCTION_INSTANCE.publicApiUrl);
  fill('FEDERATION_DOMAIN', PRODUCTION_INSTANCE.movedToDomain);
  const domain = resolved.FEDERATION_DOMAIN?.trim().toLowerCase();
  if (domain === PRODUCTION_INSTANCE.movedToDomain) {
    fill('FEDERATION_ALSO_KNOWN_AS_DOMAIN', PRODUCTION_INSTANCE.movedFromDomain);
  } else if (domain === PRODUCTION_INSTANCE.movedFromDomain) {
    fill('FEDERATION_MOVED_TO_DOMAIN', PRODUCTION_INSTANCE.movedToDomain);
    fill('FEDERATION_MOVED_TO_ACCOUNTS', ALL_HANDLE_DOMAIN_ACCOUNTS);
  }
  return resolved;
}

/** Parse an explicit source; exported so configuration validation is unit-testable. */
export function parseRuntimeEnvironment(source: EnvironmentSource): RuntimeEnvironment {
  const parsed = environmentSchema.safeParse(
    withManagedDeploymentEnvironment(withProductionInstance(withoutPublicAliasDefaults(source))),
  );
  if (!parsed.success) {
    throw new Error(`Invalid Mention runtime configuration:\n${z.prettifyError(parsed.error)}`);
  }
  const managed = Boolean(readManagedDeployment(source));
  if (managed) {
    const requiredKeys = [
      'DATABASE_URL',
      'REDIS_URL',
      'MENTION_OXY_CLIENT_ID',
      'MENTION_SERVICE_APPLICATION_ID',
      'MENTION_SHELL_ACCESS_KEY',
    ] as const;
    for (const key of requiredKeys) {
      if (!parsed.data[key])
        throw new Error(`${key} is required for a dedicated Managed Mention data plane`);
    }
  }
  const fixed = fixedEnvironment(parsed.data.NODE_ENV);
  return {
    ...parsed.data,
    ...fixed,
    PORT: parsed.data.PORT ?? (parsed.data.NODE_ENV === 'production' ? 3_000 : 4_110),
    // A tenant has no mention.org aliases and no Oxy Move.
    ...(managed ? { MENTION_API_ALIAS_ORIGINS: [], MOVE_APPLICATION_ID: undefined } : {}),
  };
}

const environment = parseRuntimeEnvironment(process.env);

/** Bare lowercase hostname of an origin the schema has already validated. */
function originHost(origin: string): string {
  return new URL(origin).hostname.toLowerCase();
}

/** The alias origins, without the canonical origin itself and without repeats. */
function aliasOriginsOf(aliases: readonly string[], canonical: string): string[] {
  return [...new Set(aliases)].filter((origin) => origin !== canonical);
}

/**
 * Every host of the web app: the canonical origin's first, then each alias's, as
 * bare lowercase hostnames, once each. Exported for tests; read `config.web.hosts`.
 */
export function webHostsOf(canonical: string, aliases: readonly string[]): string[] {
  return [...new Set([canonical, ...aliases].map(originHost))];
}

/**
 * The `acct:` domains WebFinger answers for besides the federation domain:
 * EVERY web host, the canonical one included. Built from the alias origins
 * alone, mention.org dropped out the moment it became canonical (its alias is
 * mention.earth, which is the federation domain) and `acct:u@mention.org`
 * started answering 404 (2026-11-28, after #2116).
 */
export function webfingerAliasDomainsOf(
  webOrigin: string,
  aliasOrigins: readonly string[],
  federationDomain: string,
  handleDomain?: string,
): string[] {
  const own = federationDomain.trim().toLowerCase();
  // The handle domain (`FEDERATION_HANDLE_DOMAIN`, Phase 3) must answer for the
  // handle it hands out. The config already requires it to be a web host, so
  // this only keeps the guarantee local; unset, the list is unchanged.
  const handle = handleDomain?.trim().toLowerCase();
  return [...new Set([...webHostsOf(webOrigin, aliasOrigins), ...(handle ? [handle] : [])])].filter(
    (host) => host !== own,
  );
}

const webAliasOrigins = aliasOriginsOf(
  environment.MENTION_WEB_ALIAS_ORIGINS,
  environment.MENTION_WEB_ORIGIN,
);

export interface RedisConnectionConfig {
  url?: string;
  host: string;
  port: number;
  password?: string;
  db: number;
  explicitlyConfigured: boolean;
}

function redisConfigFrom(environmentValue: RuntimeEnvironment): RedisConnectionConfig {
  return {
    url: environmentValue.REDIS_URL,
    host: 'localhost',
    port: 6_379,
    db: 0,
    explicitlyConfigured: Boolean(environmentValue.REDIS_URL),
  };
}

/** Secret-bearing Redis connection settings. Callers must never log this object. */
export function getRedisConnectionConfig(): RedisConnectionConfig {
  return { ...redisConfigFrom(environment) };
}

/**
 * The BullMQ connection settings: `QUEUE_REDIS_URL` when set, otherwise the
 * cache's. Secret-bearing like {@link getRedisConnectionConfig}.
 */
export function getQueueRedisConnectionConfig(): RedisConnectionConfig {
  const cache = redisConfigFrom(environment);
  return environment.QUEUE_REDIS_URL
    ? { ...cache, url: environment.QUEUE_REDIS_URL, explicitlyConfigured: true }
    : cache;
}

/**
 * Dynamic configured-state check retained for lifecycle/tests that intentionally
 * toggle Redis after module import. Parsing still happens here, centrally.
 */
export function isRedisRuntimeConfigured(source: EnvironmentSource = process.env): boolean {
  return Boolean(z.object({ REDIS_URL: optionalRedisUrl }).parse(source).REDIS_URL);
}

/** Whether BullMQ has a Redis: its own `QUEUE_REDIS_URL`, or the cache's. */
export function isQueueRedisRuntimeConfigured(source: EnvironmentSource = process.env): boolean {
  return (
    Boolean(optionalRedisUrl.parse(source.QUEUE_REDIS_URL)) || isRedisRuntimeConfigured(source)
  );
}

export type DiscoveryGateRolloutMode = 'shadow' | 'experiment' | 'enforce';

/**
 * How the For You discovery gate runs: `shadow` measures what it would drop and
 * drops nothing; `experiment` and `enforce` apply it. A constant since it stopped
 * being environment.
 */
export function getDiscoveryGateRolloutMode(): DiscoveryGateRolloutMode {
  return 'shadow';
}

export function getGifMediaProxySecret(): string | undefined {
  return environment.GIF_MEDIA_PROXY_SECRET;
}

/**
 * The Meta Graph API token. A function, not a `config` field, so the secret is
 * never part of an object someone might log or serialize.
 */
export function getMetaGraphAccessToken(): string | undefined {
  return environment.META_GRAPH_ACCESS_TOKEN;
}

/**
 * The Cloudflare token that may purge mention.earth's cache and nothing else.
 * A function, not a `config` field, so the secret is never part of an object
 * someone might log or serialize.
 */
export function getCloudflarePurgeToken(): string | undefined {
  return environment.CLOUDFLARE_PURGE_TOKEN;
}

export function getKlipyAppKey(): string {
  return environment.KLIPY_APP_KEY ?? '';
}

export function getIpHashSalt(source: EnvironmentSource = process.env): string | undefined {
  const parsed = z
    .object({
      IP_HASH_SALT: optionalString(16),
      MENTION_MCP_JWT_SECRET: optionalString(32),
    })
    .parse(source);
  // Prefer a dedicated salt. Existing deployments can safely fall back to the
  // former MCP signing secret, which nothing signs with any more: hashedIpKey
  // domain-separates its input with `rl|`, so no raw IP is exposed.
  return parsed.IP_HASH_SALT ?? parsed.MENTION_MCP_JWT_SECRET;
}

/** The `project_id` of a base64 Firebase service account JSON, or `undefined` if it has none. */
function firebaseProjectId(serviceAccountBase64: string): string | undefined {
  try {
    const account: unknown = JSON.parse(
      Buffer.from(serviceAccountBase64, 'base64').toString('utf8'),
    );
    const projectId = (account as { project_id?: unknown } | null)?.project_id;
    return typeof projectId === 'string' && projectId.length > 0 ? projectId : undefined;
  } catch {
    return undefined;
  }
}

export function getFirebaseConfig():
  | { serviceAccountBase64: string; projectId: string }
  | undefined {
  const serviceAccountBase64 = environment.FIREBASE_SERVICE_ACCOUNT_BASE64;
  const projectId = serviceAccountBase64 ? firebaseProjectId(serviceAccountBase64) : undefined;
  return serviceAccountBase64 && projectId ? { serviceAccountBase64, projectId } : undefined;
}

/**
 * The admin password of Mention's PDS, or undefined. A function, not a `config`
 * field, so the secret is never part of an object that may be logged.
 */
export function getPdsAdminPassword(source: EnvironmentSource = process.env): string | undefined {
  return z.object({ ATPROTO_PDS_ADMIN_PASSWORD: optionalString(16) }).parse(source)
    .ATPROTO_PDS_ADMIN_PASSWORD;
}

/**
 * The root secret Mention derives its media HMAC subkeys from (signed HLS
 * segments, the GIF media proxy). Read dynamically so tests and key rotation
 * can change it.
 */
export function getMediaHmacRoot(source: EnvironmentSource = process.env): string | undefined {
  return z.object({ MENTION_PRIVATE_KEY: optionalString() }).parse(source).MENTION_PRIVATE_KEY;
}

export const config = {
  deployment: readManagedDeployment(process.env),
  deploymentMcp: mcpDeploymentIdentity(process.env),
  goldEthosCheckEnabled: environment.MENTION_GOLD_ETHOS_CHECK_ENABLED,
  boostPayments: Object.freeze({
    merchantId: environment.BOOST_PEABLE_MERCHANT_ID,
    productId: environment.BOOST_PEABLE_PRODUCT_ID,
    webhookSecret: environment.BOOST_PEABLE_WEBHOOK_SECRET,
    mode: environment.BOOST_PEABLE_MODE,
    returnUrl: environment.BOOST_PEABLE_RETURN_URL,
    taxCode: environment.BOOST_PEABLE_TAX_CODE,
    termsVersion: environment.BOOST_TERMS_VERSION,
  }),
  /**
   * FairCoin tips to creators (docs/tips.md). The one setting is the webhook's signing secret: the merchant
   * is the one Peable binds to Mention's workload, and the network follows that merchant's mode.
   */
  tipPayments: Object.freeze({
    webhookSecret: environment.TIPS_PEABLE_WEBHOOK_SECRET,
  }),
  insights: {
    plusRequired: true,
    officialAccountIds: new Set(environment.MENTION_INSIGHTS_OFFICIAL_ACCOUNT_IDS?.split(',')),
  },
  runtime: {
    processRole: environment.MENTION_PROCESS_ROLE,
    nodeEnv: environment.NODE_ENV,
    port: environment.PORT,
    isProduction: environment.NODE_ENV === 'production',
  },
  appAssociation: {
    appleTeamId: environment.APPLE_TEAM_ID ?? null,
    androidSigningCertSha256: environment.ANDROID_APP_SIGNING_SHA256,
  },
  logging: {
    level: environment.LOG_LEVEL ?? (environment.NODE_ENV === 'production' ? 'info' : 'debug'),
  },
  postgres: {
    /**
     * Absent means no pool is opened. A task that never queries boots fine
     * without it; anything that does asserts it at its own entry point.
     */
    url: environment.DATABASE_URL,
    /**
     * A Postgres connection is a server-side PROCESS, not a thread, so an
     * oversized pool costs the database real memory. Raise deliberately,
     * against a measurement.
     */
    maxPoolSize: environment.PG_MAX_POOL_SIZE,
    idleTimeoutSeconds: environment.PG_IDLE_TIMEOUT_SECONDS,
    connectTimeoutSeconds: environment.PG_CONNECT_TIMEOUT_SECONDS,
    maxLifetimeSeconds: environment.PG_MAX_LIFETIME_SECONDS,
    scriptStatementTimeoutMs: environment.PG_SCRIPT_STATEMENT_TIMEOUT_MS,
    queryMetricsEnabled: environment.DB_QUERY_METRICS_ENABLED,
    slowQueryMs: environment.DB_SLOW_QUERY_MS,
    /**
     * `statement_timeout` on every connection the SERVING process opens
     * (`server.ts`). The database is shared by every Oxy app, so a statement
     * that outlives the request that asked for it holds a connection and IO
     * nobody is waiting for.
     */
    statementTimeoutMs: 15_000,
    /**
     * The budget a leader job raises its own transaction to
     * (`withStatementTimeout`) for a statement that legitimately reads more than
     * a request ever does: the follower-snapshot author scan and the
     * interest-score aggregate.
     */
    backgroundStatementTimeoutMs: 120_000,
  },
  /** The canonical web origin: CORS's one allowed origin and the base of links the backend writes. */
  frontendUrl: environment.MENTION_WEB_ORIGIN,
  oxyApiUrl: environment.OXY_API_URL,
  clarityApiUrl: environment.CLARITY_API_URL,
  oxy: {
    requestMetricsEnabled: environment.OXY_REQUEST_METRICS_ENABLED,
  },
  federationDomain: environment.FEDERATION_DOMAIN,
  publicApiUrl: environment.MENTION_PUBLIC_API_URL ?? 'http://localhost:4110',
  queues: {
    admissionMode: environment.QUEUE_ADMISSION_MODE,
  },
  redis: {
    configured: redisConfigFrom(environment).explicitlyConfigured,
  },
  federation: {
    domain: environment.FEDERATION_DOMAIN,
    actorDomain: environment.ACTOR_DOMAIN ?? environment.FEDERATION_DOMAIN,
    /**
     * Extra `acct:` domains WebFinger answers for: every web host other than the
     * federation domain ({@link webfingerAliasDomainsOf}). They
     * resolve to the SAME local actor; the JRD `subject`, the actor id and every
     * link stay on `domain` (`connectors/activitypub/webfingerAliasDomains.ts`).
     */
    webfingerAliasDomains: webfingerAliasDomainsOf(
      environment.MENTION_WEB_ORIGIN,
      webAliasOrigins,
      environment.FEDERATION_DOMAIN,
      environment.FEDERATION_HANDLE_DOMAIN,
    ),
    /**
     * The domain of a switched account's fediverse handle
     * (`FEDERATION_HANDLE_DOMAIN`, default `domain`), and which accounts switch
     * (`FEDERATION_HANDLE_DOMAIN_ACCOUNTS`: usernames or `all`; empty is nobody).
     * Read through `connectors/activitypub/federationHandleDomain.ts`.
     */
    handleDomain: environment.FEDERATION_HANDLE_DOMAIN ?? environment.FEDERATION_DOMAIN,
    handleDomainAccounts: environment.FEDERATION_HANDLE_DOMAIN_ACCOUNTS,
    alsoKnownAsDomain: environment.FEDERATION_ALSO_KNOWN_AS_DOMAIN,
    movedToDomain: environment.FEDERATION_MOVED_TO_DOMAIN,
    movedToAccounts: environment.FEDERATION_MOVED_TO_ACCOUNTS,
    oxyIdentityApex: environment.OXY_IDENTITY_APEX,
    enabled: environment.FEDERATION_ENABLED,
    maxContentLength: environment.FEDERATION_MAX_CONTENT_LENGTH,
    discoveryAdmission: environment.FEDERATION_DISCOVERY_ADMISSION,
    importQuality: environment.FEDERATION_IMPORT_QUALITY,
    importAdmission: environment.FEDERATION_IMPORT_ADMISSION,
    followedPollBackoff: environment.FEDERATION_FOLLOWED_POLL_BACKOFF,
    profileViewPolicy: environment.FEDERATION_PROFILE_VIEW_POLICY,
    crawlerSignalHeader: environment.CRAWLER_SIGNAL_HEADER,
    signaturePolicy: environment.FEDERATION_SIGNATURE_POLICY,
    originTotals: environment.FEDERATION_ORIGIN_TOTALS,
    originTotalsDisplay: environment.FEDERATION_ORIGIN_TOTALS_DISPLAY,
    originPeople: environment.FEDERATION_ORIGIN_PEOPLE,
    originChanges: environment.FEDERATION_ORIGIN_CHANGES,
    followSync: environment.FEDERATION_FOLLOW_SYNC,
    followSyncOverride: environment.FEDERATION_FOLLOW_SYNC_OVERRIDE,
    deliveryRetries: environment.FEDERATION_DELIVERY_RETRIES,
    blockedDomains: environment.FEDERATION_BLOCKED_DOMAINS,
    inboundGate: environment.FEDERATION_INBOUND_GATE,
    crosspostRecheckIntervalMs: environment.CROSSPOST_RECHECK_INTERVAL_MS,
    crosspostRecheckBatchSize: environment.CROSSPOST_RECHECK_BATCH_SIZE,
    mediaCacheWriteEnabled: environment.FEDERATION_MEDIA_CACHE_WRITE_ENABLED,
    mediaCacheEviction: {
      enabled: environment.FEDERATION_MEDIA_CACHE_EVICTION_ENABLED,
      batchSize: environment.FEDERATION_MEDIA_CACHE_EVICTION_BATCH_SIZE,
      intervalMs: environment.FEDERATION_MEDIA_CACHE_EVICTION_INTERVAL_MS,
      deletesPerMinute: environment.FEDERATION_MEDIA_CACHE_EVICTION_DELETES_PER_MINUTE,
    },
  },
  mcp: {
    resourceUrl: environment.MENTION_MCP_PUBLIC_URL,
  },
  web: {
    origin: environment.MENTION_WEB_ORIGIN,
    /** More origins of this same web app (`MENTION_WEB_ALIAS_ORIGINS`); never canonical. */
    aliasOrigins: webAliasOrigins,
    /**
     * Every host of this web app, canonical first, then the aliases (bare lowercase
     * hostnames, once each). A link on any of them is one of OUR pages.
     */
    hosts: webHostsOf(environment.MENTION_WEB_ORIGIN, webAliasOrigins),
    shellOrigin: environment.WEB_SHELL_ORIGIN,
    shellAccessKey: environment.MENTION_SHELL_ACCESS_KEY,
    /** The Bloom edge Worker's key (`BLOOM_EDGE_KEY`); see `middleware/bloomEdgeIdentity.ts`. */
    bloomEdgeKey: environment.BLOOM_EDGE_KEY,
    /** The zones' proof for `CF-IPCountry` (`ORIGIN_COUNTRY_KEY`); see `middleware/bloomEdgeIdentity.ts`. */
    originCountryKey: environment.ORIGIN_COUNTRY_KEY,
    apiOrigin: environment.MENTION_API_ORIGIN,
    /** More origins of this same API (`MENTION_API_ALIAS_ORIGINS`), for the CSP. */
    apiAliasOrigins: aliasOriginsOf(
      environment.MENTION_API_ALIAS_ORIGINS,
      environment.MENTION_API_ORIGIN,
    ),
    oxyMediaCdnOrigin: environment.OXY_MEDIA_CDN_ORIGIN,
  },
  federatedMediaDeletion: {
    enabled: environment.FEDERATED_MEDIA_DELETE_ENABLED,
  },
  indexNow: {
    /** Only production tells search engines what changed (`services/webshell/indexNow.ts`). */
    enabled: environment.NODE_ENV === 'production',
  },
  edgePurge: {
    /**
     * The EFFECTIVE gate: the flag AND the token. The token itself is read
     * through {@link getCloudflarePurgeToken}, never placed on this object.
     */
    enabled: environment.EDGE_CACHE_PURGE_ENABLED && Boolean(environment.CLOUDFLARE_PURGE_TOKEN),
    /**
     * The zone the canonical web host is purged in: the single zone purged before
     * there were alias hosts. A host without a known zone is skipped and logged once.
     */
    zones: [originHost(environment.MENTION_WEB_ORIGIN)].flatMap((host) =>
      WEB_HOST_PURGE_ZONES[host] ? [{ host, zoneId: WEB_HOST_PURGE_ZONES[host] }] : [],
    ) as ReadonlyArray<{ host: string; zoneId: string }>,
    /**
     * The API hosts `/media/*` is served on and their zones: mention.earth and
     * mention.org (oxy-infra runbooks 72 and 73). Ids, not secrets.
     */
    mediaZones: [
      { host: 'api.mention.earth', zoneId: WEB_HOST_PURGE_ZONES['mention.earth'] },
      { host: 'api.mention.org', zoneId: WEB_HOST_PURGE_ZONES['mention.org'] },
    ] as ReadonlyArray<{ host: string; zoneId: string }>,
    /** Zones on the Free plan, whose purges share one fleet-wide budget. */
    freePlanZoneIds: environment.CLOUDFLARE_FREE_PLAN_ZONES,
  },
  instagramGraph: {
    /**
     * The EFFECTIVE gate: the flag AND both credentials. A half-configured
     * deployment is inert rather than failing calls it knows cannot succeed.
     */
    enabled:
      environment.INSTAGRAM_GRAPH_ENABLED &&
      Boolean(environment.META_GRAPH_ACCESS_TOKEN) &&
      Boolean(environment.META_IG_BUSINESS_ACCOUNT_ID),
    businessAccountId: environment.META_IG_BUSINESS_ACCOUNT_ID,
    apiVersion: environment.META_GRAPH_API_VERSION,
    followBackfillLimit: environment.INSTAGRAM_GRAPH_FOLLOW_BACKFILL_LIMIT,
  },
  quality: {
    /** See `QUALITY_STORE` above. */
    store: environment.QUALITY_STORE,
    accountReview: environment.QUALITY_ACCOUNT_REVIEW,
    /** See `QUALITY_SIGNALS` above. */
    signals: environment.QUALITY_SIGNALS,
    /** See `QUALITY_FEEDBACK` above. */
    feedback: environment.QUALITY_FEEDBACK,
  },
  atproto: {
    enabled: environment.ATPROTO_ENABLED,
    appViewHost: environment.ATPROTO_APPVIEW,
    plcDirectoryHost: environment.ATPROTO_PLC_DIRECTORY,
    jetstream: {
      enabled: environment.ATPROTO_ENABLED && environment.ATPROTO_JETSTREAM_ENABLED,
      urls: environment.ATPROTO_JETSTREAM_URL,
    },
  },
  oxyFiles: {
    webhookSecret: environment.OXY_FILES_WEBHOOK_SECRET,
    webhookPreviousSecret: environment.OXY_FILES_WEBHOOK_SECRET_PREVIOUS,
  },
  gif: {
    libraryWriteEnabled: environment.GIF_LIBRARY_WRITE_ENABLED,
    allowedMediaDomains: environment.KLIPY_MEDIA_HOSTS,
  },
  media: {
    ffmpegPath: environment.FFMPEG_PATH,
  },
  identity: {
    mentionOxyClientId: environment.MENTION_OXY_CLIENT_ID,
    serviceApplicationId:
      environment.MENTION_SERVICE_APPLICATION_ID ?? MENTION_SERVICE_APPLICATION_ID,
  },
  imports: {
    /**
     * The Oxy application id of Oxy Move — the ONLY caller the content-import
     * API admits (`routes/imports.ts`). Unset means nobody may import: the
     * routes answer 403 to every caller rather than falling back to any other
     * application, internal ones included.
     */
    moveApplicationId: environment.MOVE_APPLICATION_ID,
  },
  cache: {
    userTTL: environment.CACHE_USER_TTL,
    postTTL: environment.CACHE_POST_TTL,
    feedTTL: environment.CACHE_FEED_TTL,
    followTTL: environment.CACHE_FOLLOW_TTL,
    fediverseSharingTtlSeconds: environment.FEDIVERSE_SHARING_CACHE_TTL_SECONDS,
    viewerRecentTopicsTtlSeconds: environment.VIEWER_RECENT_TOPICS_TTL_SECONDS,
    userSummaryTtlSeconds: environment.USER_SUMMARY_CACHE_TTL_SECONDS,
    notificationInboxTtlSeconds: environment.NOTIFICATION_INBOX_CACHE_TTL_SECONDS,
    dwellAggregateTtlSeconds: environment.DWELL_AGGREGATE_TTL_SECONDS,
    syraPodcastTtlSeconds: environment.SYRA_PODCAST_CACHE_TTL_SECONDS,
    l1MaxEntries: 1_000,
    l1TTL: 60,
  },
  rateLimit: {
    authenticated: { max: 1_000, windowMs: 15 * 60 * 1_000 },
    unauthenticated: { max: 100, windowMs: 15 * 60 * 1_000 },
  },
  socket: {
    pingTimeout: 60_000,
    pingInterval: 20_000,
    upgradeTimeout: 30_000,
    connectTimeout: 45_000,
    maxBufferSize: 1e6,
    compressionThreshold: 1_024,
  },
  posts: {
    maxSources: 5,
    maxSourceTitleLength: 200,
    maxArticleTitleLength: 280,
    maxArticleExcerptLength: 280,
    defaultPollDurationDays: 7,
    maxPollDurationDays: 30,
    // What a poll may CONTAIN, shared by the two writers of one. `POST /polls`
    // stated these locally while the composer path (`POST /posts`,
    // `POST /posts/thread`) stated none at all, so one poll surface bounded a
    // poll and the other inserted whatever arrived. `db/polls/pollRepository.ts`
    // is the single writer; these are the single envelope.
    maxPollQuestionLength: 280,
    maxPollOptions: 4,
    maxPollOptionLength: 100,
    maxEventNameLength: 200,
    maxEventLocationLength: 200,
    maxEventDescriptionLength: 500,
    defaultPageSize: 20,
    maxPageSize: 100,
    defaultNearbyRadiusMeters: 10_000,
    maxNearbyPosts: 50,
    maxAreaPosts: 100,
    defaultLikesLimit: 50,
    maxHashtagLength: 100,
    maxHashtagsPerPost: 30,
    maxTextLength: MAX_POST_TEXT_LENGTH,
    maxAltTextLength: 2_000,
  },
  search: {
    maxDateRangeDays: 365,
    maxTimeMS: 3_000,
  },
  inference: {
    timeoutMs: 30_000,
  },
  syra: {
    apiUrl: environment.SYRA_API_URL,
  },
  mercaria: {
    /** `undefined` → the SDK's default API origin. */
    apiUrl: environment.MERCARIA_API_URL,
    /** `undefined` → the SDK's default web origin, which canonical links are built on. */
    webUrl: environment.MERCARIA_WEB_URL,
    /**
     * Per request. Well under the SDK's 15s default: a product card is an
     * enrichment of a post that must render without it, so a slow Mercaria has
     * to degrade to `unavailable` quickly rather than hold a response open.
     */
    timeoutMs: 5_000,
    /** Distinct refs read in flight at once by one hydration call. */
    hydrationConcurrency: 4,
  },
  classification: {
    enabled: environment.POST_CLASSIFICATION_ENABLED,
  },
  trendPeople: {
    enabled: environment.TREND_PEOPLE_ENABLED,
  },
  topicObservations: {
    enabled: environment.TOPIC_OBSERVATIONS_ENABLED,
  },
  crowdSource: {
    baseUrl: environment.CROWDSOURCE_BASE_URL,
    webhookSecret: environment.CROWDSOURCE_WEBHOOK_SECRET,
    webhookPreviousSecret: environment.CROWDSOURCE_WEBHOOK_SECRET_PREVIOUS,
    outboxBatchSize: environment.CROWDSOURCE_OUTBOX_BATCH_SIZE,
    outboxPollIntervalMs: environment.CROWDSOURCE_OUTBOX_POLL_INTERVAL_MS,
    enforcementMode: environment.CROWDSOURCE_ENFORCEMENT_MODE,
  },
} as const;

/**
 * The variables a task cannot boot without.
 */
export function validateEnvironment(): void {
  const missing: string[] = [];
  if (config.runtime.isProduction && !getIpHashSalt()) {
    missing.push('IP_HASH_SALT');
  }
  // Without it the shell Worker answers 403 to this backend and EVERY apex web
  // request falls back to the bootable-but-empty shell in `apexFrontendProxy`.
  // That is the whole web plane down, so it fails at boot instead: a task that
  // will not start is rolled back by the ECS circuit breaker, while one that
  // starts and 502s is a silent outage.
  if (config.runtime.isProduction && !environment.MENTION_SHELL_ACCESS_KEY) {
    missing.push('MENTION_SHELL_ACCESS_KEY');
  }
  if (config.deployment && !environment.MENTION_SERVICE_APPLICATION_ID) {
    missing.push('MENTION_SERVICE_APPLICATION_ID (the managed receiver registered application)');
  }
  // Workload providers resolve temporary credentials lazily (ECS, local role or SSO).
  // Actual attestation, not environment-variable heuristics, proves authority.
  if (config.gif.libraryWriteEnabled && !environment.KLIPY_APP_KEY && config.runtime.isProduction) {
    missing.push('KLIPY_APP_KEY');
  }

  if (missing.length > 0) {
    throw new Error(`Missing required runtime configuration: ${missing.join(', ')}`);
  }
}
