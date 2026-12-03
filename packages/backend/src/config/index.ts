import {
  readManagedDeployment,
  withManagedDeploymentEnvironment,
  mcpDeploymentIdentity,
} from '@mention/shared-types/deployment';
import { MtnConfig as defaults } from '@mention/shared-types/mtn';
import * as z from 'zod';
import { MAX_POST_TEXT_LENGTH } from '@mention/shared-types/post';
import { MENTION_SERVICE_APPLICATION_ID } from '@oxy.so/mention-contracts';

const withoutTrailingSlash = (value: string): string => value.replace(/\/+$/, '');

const emptyAsUndefined = (value: unknown): unknown =>
  typeof value === 'string' && value.trim().length === 0 ? undefined : value;

const optionalString = (minimumLength = 1) =>
  z.preprocess(emptyAsUndefined, z.string().min(minimumLength).optional());

const trimmedOptionalString = z.preprocess(emptyAsUndefined, z.string().trim().min(1).optional());

const integerFromEnv = (
  fallback: number,
  { minimum = 0, maximum = Number.MAX_SAFE_INTEGER }: { minimum?: number; maximum?: number } = {},
) =>
  z.preprocess(
    emptyAsUndefined,
    z.coerce.number().int().min(minimum).max(maximum).default(fallback),
  );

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

/** A Cloudflare zone id: 32 lowercase hex characters. An id, not a secret. */
const cloudflareZoneId = z
  .string()
  .trim()
  .regex(/^[0-9a-f]{32}$/, 'must be a 32-character hex Cloudflare zone id');

/** `host=zoneId` pairs, comma-separated; absent or blank is `undefined` (the default applies). */
/**
 * The API hosts `/media/*` is served on and their Cloudflare zones: mention.earth
 * and mention.org (oxy-infra runbooks 72 and 73). Ids, not secrets.
 */
const DEFAULT_MEDIA_PURGE_ZONES: ReadonlyArray<{ host: string; zoneId: string }> = [
  { host: 'api.mention.earth', zoneId: '6c2a616f72102ee543329c87fa3b5e08' },
  { host: 'api.mention.org', zoneId: 'ddc06f6e288850f424a6c06d24fbd605' },
];

const purgeZones = z.preprocess(
  (value) => {
    if (value === undefined || value === null) return undefined;
    const text = String(value).trim();
    if (text.length === 0) return undefined;
    return text
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => {
        const separator = entry.indexOf('=');
        return separator === -1
          ? { host: entry, zoneId: '' }
          : { host: entry.slice(0, separator), zoneId: entry.slice(separator + 1) };
      });
  },
  z
    .array(z.strictObject({ host: domain, zoneId: cloudflareZoneId }))
    .refine(
      (zones) => new Set(zones.map((zone) => zone.host)).size === zones.length,
      'names a host twice',
    )
    .optional(),
);

const host = z
  .string()
  .trim()
  .max(253)
  .refine((value) => {
    if (/[/@?#\s]/.test(value)) return false;
    try {
      return new URL(`https://${value}`).hostname.length > 0;
    } catch {
      return false;
    }
  }, 'must be a hostname, optionally with a port, and must not include a URL scheme');

const optionalHost = z.preprocess(emptyAsUndefined, host.optional());

const commaSeparatedDomains = (fallback: readonly string[] = []) =>
  z.preprocess((value) => {
    if (value === undefined || value === null || value === '') return [...fallback];
    if (Array.isArray(value)) return value;
    return String(value)
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);
  }, z.array(domain));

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

/** `FEDERATION_FOLLOW_SYNC_OVERRIDE`: `<held cursor ms>-<removals>-<follows>`. */
const followSyncOverride = z.preprocess(
  emptyAsUndefined,
  z
    .string()
    .regex(/^[0-9]{13}-[0-9]{1,5}-[0-9]{1,5}$/, 'must be <cursor ms>-<removals>-<follows>')
    .transform((value): FollowSyncOverride => {
      const [heldAtMs, maxRemovals, maxFollows] = value.split('-').map(Number);
      return { heldAtMs, maxRemovals, maxFollows };
    })
    .refine(
      ({ maxRemovals, maxFollows }) =>
        Math.max(maxRemovals, maxFollows) <= FOLLOW_SYNC_OVERRIDE_CEILING,
      `may name at most ${FOLLOW_SYNC_OVERRIDE_CEILING}`,
    )
    .optional(),
);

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

const feedToggle = z.preprocess(
  emptyAsUndefined,
  z
    .enum(['on', 'off', 'true', 'false', '1', '0'])
    .optional()
    .transform((value) =>
      value === undefined ? undefined : value === 'on' || value === 'true' || value === '1',
    ),
);

const feedModuleSelection = (allowed: readonly string[]) =>
  z.preprocess(
    emptyAsUndefined,
    z
      .string()
      .trim()
      .min(1)
      .optional()
      .refine((value) => {
        if (value === undefined) return true;
        const normalized = value.toLowerCase();
        if (['default', 'on', 'true', '1', 'off', 'false', '0'].includes(normalized)) {
          return true;
        }
        const entries = value.split(',').map((entry) => entry.trim());
        return (
          entries.length > 0 &&
          entries.every((entry) => entry.length > 0 && allowed.includes(entry))
        );
      }, 'contains an unknown or empty feed module id'),
  );

const phase2bSignalIds = [
  'coldStartBoost',
  'penalizeSeen',
  'verifiedBoost',
  'socialProof',
  'noveltyBoost',
  'localBoost',
  'languageMismatchPenalty',
  'starterPackBoost',
  'mediaBoost',
  'positivity',
  'conversational',
  'dwellTime',
  'reciprocityBoost',
] as const;

/**
 * Every gate module `FOR_YOU_DISCOVERY_GATE` may name. It is the SECOND of two
 * lists that have to agree — `definitions/presets.ts` owns which modules each
 * gate profile actually runs — and it is the one that fails LOUDLY: a module
 * missing here makes the process refuse to boot when the env var names it.
 * `presetDefinitions.test.ts` asserts this list covers both profiles.
 */
export const discoveryGateModuleIds = [
  'minLength',
  'lowEffortGate',
  'nativeEngagement',
  'minQuality',
  'noContentWarning',
  // Nameable so it can be MEASURED in shadow before anyone decides whether it
  // should decide anything. Not in either default profile — see the module.
  'authorHasAvatar',
] as const;

/**
 * The only schema allowed to read backend runtime environment variables.
 * Invalid supplied values fail fast; defaults apply only when a value is absent
 * or blank, never when it is malformed.
 */
const environmentSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent']).optional(),
    // Local dev default only — ECS injects PORT explicitly (oxy-infra
    // terraform-uswest2/app-services-realtime.tf). 4110 is Mention's slot in
    // the per-app port map so several Oxy backends can run side by side.
    MENTION_PROCESS_ROLE: z.enum(['combined', 'backend', 'worker']).default('combined'),
    PORT: integerFromEnv(4_110, { minimum: 1, maximum: 65_535 }),
    APPLE_TEAM_ID: z.preprocess(
      emptyAsUndefined,
      z
        .string()
        .trim()
        .regex(/^[A-Z0-9]{10}$/)
        .optional(),
    ),
    ANDROID_APP_SIGNING_SHA256: z.preprocess(
      emptyAsUndefined,
      z
        .string()
        .optional()
        .transform(
          (value) => value?.split(',').map((fingerprint) => fingerprint.trim().toUpperCase()) ?? [],
        )
        .pipe(
          z.array(
            z
              .string()
              .regex(/^[0-9A-F]{2}(?::[0-9A-F]{2}){31}$/)
              .refine(
                (fingerprint) =>
                  fingerprint !==
                  'FA:C6:17:45:DC:09:03:78:6F:B9:ED:E6:2A:96:2B:39:9F:73:48:F0:BB:6F:89:9B:83:32:66:75:91:03:3B:9C',
                'must not trust the public React Native debug certificate',
              ),
          ),
        ),
    ),

    // PostgreSQL — the only store this service opens. Optional in the schema so
    // a task that does not touch the database (and every unit test) still
    // parses; every entry point that needs a pool asserts it for itself.
    DATABASE_URL: trimmedOptionalString,
    PG_MAX_POOL_SIZE: integerFromEnv(20, { minimum: 1, maximum: 1_000 }),
    PG_IDLE_TIMEOUT_SECONDS: integerFromEnv(30, { minimum: 1 }),
    PG_CONNECT_TIMEOUT_SECONDS: integerFromEnv(10, { minimum: 1 }),
    PG_MAX_LIFETIME_SECONDS: integerFromEnv(1_800, { minimum: 1 }),
    /**
     * `statement_timeout` for the pool a one-shot script or gate opens
     * (`connectPostgres`); `@oxy.so/db`'s client-side query deadline follows it.
     * A one-shot whose statements legitimately run longer raises it on its own
     * task; 0 lifts both.
     */
    PG_SCRIPT_STATEMENT_TIMEOUT_MS: integerFromEnv(300_000),
    /**
     * Per-statement timing, the per-request roundtrip tally, and the slow-query
     * log (`db/queryMetrics.ts`).
     *
     * DEFAULT ON, because the cost is one `hrtime` pair and one histogram
     * observation per statement — immeasurable beside the round trip it
     * measures — and a database metric that is off in production measures
     * nothing. The switch exists so it can be taken out of the path entirely
     * (the client is then left completely unpatched) if it is ever implicated
     * in an incident, not because it is expected to be.
     *
     * DEFAULT OFF UNDER TEST, because the slow-query line goes through the same
     * `logger.warn` the application uses. A suite that asserts "this path warns
     * about nothing" would then pass or fail on how fast the machine running it
     * happens to be: `listSubscriptionVisibility` asserted exactly that, and its
     * own multi-row fixture insert took 350 ms on a CI runner and under the
     * 200 ms threshold here, so the failure appeared only in CI. Instrumentation
     * is observability, not behaviour, and must not decide whether a suite is
     * green. The two suites that exercise it set `queryMetricsEnabled` before
     * connecting, so nothing about it goes unmeasured; an explicit
     * `DB_QUERY_METRICS_ENABLED` still wins in every environment.
     */
    DB_QUERY_METRICS_ENABLED: booleanFromEnv(process.env.NODE_ENV !== 'test'),
    /**
     * Statements at or above this take a `warn` line carrying the SQL text.
     *
     * 200 ms is roughly two orders of magnitude above an indexed point lookup
     * against this schema, so an ordinary request logs nothing and a statement
     * that trips it is genuinely worth reading. Lower it to profile; raising it
     * past a second makes the line redundant with the shared slow-operation
     * warning `recordLatency` already emits.
     */
    DB_SLOW_QUERY_MS: integerFromEnv(200, { minimum: 1, maximum: 600_000 }),

    /**
     * Whether Oxy API calls are timed (`utils/oxyMetrics.ts`).
     *
     * Off in tests for the same reason `DB_QUERY_METRICS_ENABLED` is:
     * instrumentation is observability, not behaviour, and must not decide
     * whether a suite is green. Its own suite sets it explicitly, so nothing
     * about it goes unmeasured, and an explicit value still wins everywhere.
     */
    OXY_REQUEST_METRICS_ENABLED: booleanFromEnv(process.env.NODE_ENV !== 'test'),

    REDIS_URL: optionalRedisUrl,
    REDIS_URI: optionalRedisUrl,
    REDIS_HOST: optionalHost,
    REDIS_PORT: integerFromEnv(6_379, { minimum: 1, maximum: 65_535 }),
    REDIS_DB: integerFromEnv(0, { maximum: 1_024 }),
    REDIS_PASSWORD: optionalString(),
    /**
     * Where BullMQ keeps its jobs, when that is not the cache. The cache Redis
     * evicts keys carrying a TTL under memory pressure (`volatile-lru`), and
     * BullMQ's job locks carry one: an evicted lock reads as a stalled job,
     * which runs twice. It is meant to name a `noeviction` instance.
     * Unset, the queues use the cache connection above (local development).
     */
    QUEUE_REDIS_URL: optionalRedisUrl,
    /**
     * What a queue's capacity does (`queue/capacity`): `off` nothing is checked,
     * `shadow` what would be refused is measured and every job is still added,
     * `enforce` a full queue refuses.
     */
    QUEUE_ADMISSION_MODE: z.preprocess(
      emptyAsUndefined,
      z.enum(['off', 'shadow', 'enforce']).default('shadow'),
    ),

    CACHE_USER_TTL: integerFromEnv(300, { minimum: 1 }),
    CACHE_POST_TTL: integerFromEnv(120, { minimum: 1 }),
    CACHE_FEED_TTL: integerFromEnv(900, { minimum: 1 }),
    CACHE_FOLLOW_TTL: integerFromEnv(600, { minimum: 1 }),
    FEDIVERSE_SHARING_CACHE_TTL_SECONDS: integerFromEnv(600, { minimum: 1 }),
    VIEWER_RECENT_TOPICS_TTL_SECONDS: integerFromEnv(6 * 60 * 60, { minimum: 1 }),
    USER_SUMMARY_CACHE_TTL_SECONDS: integerFromEnv(10 * 60, { minimum: 1 }),
    // Deliberately the shortest cache TTL here: it holds an AUTHORIZATION answer
    // (which channels' inboxes a person may read), and its staleness window is
    // exactly how long a removed operator keeps reading. See
    // `services/notifications/notificationInbox.ts`.
    NOTIFICATION_INBOX_CACHE_TTL_SECONDS: integerFromEnv(60, { minimum: 1 }),
    DWELL_AGGREGATE_TTL_SECONDS: integerFromEnv(7 * 24 * 60 * 60, { minimum: 1 }),
    SYRA_PODCAST_CACHE_TTL_SECONDS: integerFromEnv(300, { minimum: 1 }),

    MENTION_PUBLIC_API_URL: optionalHttpOrigin,
    FRONTEND_URL: optionalHttpOrigin,
    MENTION_FRONTEND_ORIGIN: z.preprocess(
      emptyAsUndefined,
      httpOrigin.default('https://mention.earth'),
    ),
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
    // The API's alias origins (served by this same service: any host that is not
    // a web origin is the API). Only the CSP's `connect-src` reads them.
    MENTION_API_ALIAS_ORIGINS: commaSeparatedOrigins(['https://api.mention.org']),
    // The static Expo export. A Cloudflare Worker on its own hostname, NOT the
    // apex: `mention.earth` is this backend, and asking it for the shell would
    // loop. It was `https://mention-frontend.pages.dev` until the shell moved off
    // Cloudflare Pages, which served those bytes to anyone who found the name.
    WEB_SHELL_ORIGIN: z.preprocess(
      emptyAsUndefined,
      httpOrigin.default('https://shell.mention.earth'),
    ),
    // Presented to WEB_SHELL_ORIGIN on every request. The shell Worker serves
    // nothing without it (`packages/frontend/worker/index.js`), which is what
    // stops the export being a second, CORS-less copy of the app on a public
    // hostname. Required in production — see the `missing` checks below; optional
    // elsewhere so a local `expo export` can be served without one.
    MENTION_SHELL_ACCESS_KEY: optionalString(32),
    OXY_API_URL: z.preprocess(emptyAsUndefined, httpOrigin.default('https://api.oxy.so')),
    CLARITY_API_URL: z.preprocess(emptyAsUndefined, httpOrigin.default('https://api.clarity.surf')),
    OXY_MEDIA_CDN_ORIGIN: z.preprocess(
      emptyAsUndefined,
      httpOrigin.default('https://cloud.oxy.so'),
    ),

    FEDERATION_DOMAIN: z.preprocess(emptyAsUndefined, domain.default('mention.earth')),
    ACTOR_DOMAIN: optionalDomain,
    /**
     * The domain of local accounts' fediverse handle (`acct:<user>@<this>`), when
     * it is not FEDERATION_DOMAIN: Mastodon's LOCAL_DOMAIN/WEB_DOMAIN split. Actor
     * and object ids stay on FEDERATION_DOMAIN / ACTOR_DOMAIN for good. Unset, it
     * is FEDERATION_DOMAIN and nothing changes. It must be a host this service
     * answers WebFinger on (FEDERATION_DOMAIN or a web host), or the handle could
     * not be verified. Only the accounts in FEDERATION_HANDLE_DOMAIN_ACCOUNTS
     * switch. `connectors/activitypub/federationHandleDomain.ts`,
     * docs/mention-org-domain-move.md (Phase 3).
     */
    FEDERATION_HANDLE_DOMAIN: optionalDomain,
    FEDERATION_HANDLE_DOMAIN_ACCOUNTS: handleDomainAccounts,
    /**
     * An ActivityPub `Move` between two identities of this instance
     * (`connectors/activitypub/federationMove.ts`). On the NEW identity,
     * `FEDERATION_ALSO_KNOWN_AS_DOMAIN` is the old domain every actor lists in
     * `alsoKnownAs`. On the OLD identity, `FEDERATION_MOVED_TO_DOMAIN` is the new
     * domain the accounts in `FEDERATION_MOVED_TO_ACCOUNTS` (usernames or `all`)
     * publish as `movedTo`. All off by default.
     */
    FEDERATION_ALSO_KNOWN_AS_DOMAIN: optionalDomain,
    FEDERATION_MOVED_TO_DOMAIN: optionalDomain,
    FEDERATION_MOVED_TO_ACCOUNTS: handleDomainAccounts,
    OXY_IDENTITY_APEX: optionalDomain,
    FEDERATION_ENABLED: booleanFromEnv(true),
    FEDERATION_MAX_CONTENT_LENGTH: integerFromEnv(50_000, {
      minimum: 1,
      maximum: 2 * 1_024 * 1_024,
    }),
    /**
     * How the discovery backfill treats accounts no local user follows: `off` is
     * the old behaviour (100 posts of everyone), `shadow` only logs what the
     * admission policy would drop or skip, `enforce` (default) applies it
     * (`connectors/activitypub/importAdmission.ts`).
     */
    FEDERATION_DISCOVERY_ADMISSION: z.preprocess(
      emptyAsUndefined,
      z.enum(['off', 'shadow', 'enforce']).default('enforce'),
    ),
    /**
     * Whether followed accounts whose posts arrive by push (Jetstream, the
     * ActivityPub inbox) are polled less often: `off` polls everyone every 15
     * minutes, `shadow` (default) does the same and logs what it would skip and
     * what push missed, `enforce` backs off
     * (`MtnConfig.federation.followedPollBackoff`).
     */
    FEDERATION_FOLLOWED_POLL_BACKOFF: z.preprocess(
      emptyAsUndefined,
      z.enum(['off', 'shadow', 'enforce']).default('shadow'),
    ),
    /**
     * What viewing a remote profile may spend: `off` the old behaviour (every
     * view starts the full sync), `shadow` (default) the same, counting what
     * `enforce` would skip, `enforce` gives signed-out views a fleet-wide budget
     * and keeps the follow-graph crawl, starter packs, feeds and history for
     * followed accounts and signed-in requests (`MtnConfig.federation.profileView`,
     * `connectors/profileViewAdmission.ts`).
     */
    FEDERATION_PROFILE_VIEW_POLICY: z.preprocess(
      emptyAsUndefined,
      z.enum(['off', 'shadow', 'enforce']).default('shadow'),
    ),
    /**
     * The request header the edge sets to `1` (or `true`) for a verified bot,
     * e.g. a Cloudflare Transform Rule on `cf.client.bot`. A crawler's profile
     * view serves what is stored and imports nothing, in every policy mode
     * (`utils/crawlerRequest.ts`), so the header can only ever reduce work.
     */
    CRAWLER_SIGNAL_HEADER: z.preprocess(
      emptyAsUndefined,
      z
        .string()
        .trim()
        .toLowerCase()
        .regex(/^[a-z0-9-]+$/, 'CRAWLER_SIGNAL_HEADER must be a header name')
        .default('x-verified-bot'),
    ),
    /**
     * The minimum an inbound HTTP Signature must cover at the `/ap` inboxes:
     * `off` applies none, `report` (default) gives the same verdicts as `off`
     * and counts what falls short, `enforce` refuses it. `enforce` needs at
     * least 72 hours of `report` data first (docs/federation-behaviors.md).
     * `connectors/activitypub/inboundSignaturePolicy.ts`.
     */
    FEDERATION_SIGNATURE_POLICY: z.preprocess(
      emptyAsUndefined,
      z.enum(['off', 'report', 'enforce']).default('report'),
    ),
    /**
     * Which screen judges the content of those accounts' notes: `off` the text
     * screen alone, `shadow` (default) the text screen while the quality judge
     * (`services/quality/judge.ts`) is measured beside it, `enforce` the judge.
     * Nothing is dropped either way unless discovery admission is `enforce`.
     */
    FEDERATION_IMPORT_QUALITY: z.preprocess(
      emptyAsUndefined,
      z.enum(['off', 'shadow', 'enforce']).default('shadow'),
    ),
    /**
     * The admission of every import road by who asked for it: `off` asks
     * nothing, `shadow` (default) counts what would be dropped or left as a
     * link, `enforce` holds what nobody asked for to a probation cap and the
     * quality judge, and creates no account for a mention inside it
     * (`connectors/shared/admissionPolicy.ts`).
     */
    FEDERATION_IMPORT_ADMISSION: z.preprocess(
      emptyAsUndefined,
      z.enum(['off', 'shadow', 'enforce']).default('shadow'),
    ),
    /**
     * The totals an imported post has on its own network
     * (`post_origin_engagement`, `connectors/originEngagement/`): `off` does
     * nothing, `shadow` (default) counts what an import carried and which reads a
     * view would cost, writing no row and sending no request, `enforce` stores
     * what imports carry and re-reads viewed posts within fleet-wide budgets.
     */
    FEDERATION_ORIGIN_TOTALS: z.preprocess(
      emptyAsUndefined,
      z.enum(['off', 'shadow', 'enforce']).default('shadow'),
    ),
    /**
     * Whether the counts shown for an imported post (post DTOs, the vote
     * response, the live post room) include those totals
     * (`services/engagement/shownEngagement.ts`). `off` (default) shows
     * Mention's own counters; turn it `on` once totals are being stored. Changes
     * no ordering and no stored counter either way.
     */
    FEDERATION_ORIGIN_TOTALS_DISPLAY: z.preprocess(
      emptyAsUndefined,
      z.enum(['off', 'on']).default('off'),
    ),
    /**
     * The people who liked or reposted an imported post, read from its own network
     * when somebody opens the list (`connectors/originEngagement/people.ts`):
     * `off` (default) nothing, `shadow` counts which reads a list would cost and
     * sends no request, `enforce` reads them, within fleet-wide budgets.
     */
    FEDERATION_ORIGIN_PEOPLE: z.preprocess(
      emptyAsUndefined,
      z.enum(['off', 'shadow', 'enforce']).default('off'),
    ),
    /**
     * Deletions and edits that read observes at the origin
     * (`connectors/originEngagement/postCheck.ts`). Needs
     * `FEDERATION_ORIGIN_PEOPLE=enforce`: `off` (default) checks nothing,
     * `shadow` checks the post and counts what it would remove or rewrite,
     * `enforce` applies it.
     */
    FEDERATION_ORIGIN_CHANGES: z.preprocess(
      emptyAsUndefined,
      z.enum(['off', 'shadow', 'enforce']).default('off'),
    ),
    /**
     * Whether Oxy's follow changes reach the other networks
     * (`services/federation/followSync/`, Oxy ADR 0069): `off` (default) reads
     * nothing, `shadow` reads the follow feed and counts what it would send,
     * writing no follow row and sending nothing, `enforce` sends Follow and
     * Undo(Follow) and removes rows.
     */
    FEDERATION_FOLLOW_SYNC: z.preprocess(
      emptyAsUndefined,
      z.enum(['off', 'shadow', 'enforce']).default('off'),
    ),
    /**
     * Lets ONE tick the follow sync's breaker holds through, named by the held
     * cursor and bounded (`services/federation/followSync/budget.ts`). Inert once
     * that cursor has moved.
     */
    FEDERATION_FOLLOW_SYNC_OVERRIDE: followSyncOverride,
    FEDERATION_DELIVERY_RETRIES: integerFromEnv(5, { maximum: 20 }),
    FEDERATION_BLOCKED_DOMAINS: commaSeparatedDomains(),
    /**
     * Whether an inbound `Announce` or `Update` nobody here asked for still costs
     * a resolution or an import: `off` asks nothing, `shadow` (default) counts
     * what would be dropped, `enforce` drops it
     * (`connectors/activitypub/inboundGate.ts`).
     */
    FEDERATION_INBOUND_GATE: z.preprocess(
      emptyAsUndefined,
      z.enum(['off', 'shadow', 'enforce']).default('shadow'),
    ),
    /**
     * The quality judge's memory (`services/quality/store/`): `off` (default)
     * writes and reads nothing, `shadow` writes the rejected posts and the account
     * notes while every decision is still made as before, `enforce` also answers
     * the judge's need for an account's history from a fresh note.
     */
    QUALITY_STORE: z.preprocess(
      emptyAsUndefined,
      z.enum(['off', 'shadow', 'enforce']).default('off'),
    ),
    /** The quiet-hours review of account notes, while `QUALITY_STORE` is not `off`. */
    QUALITY_ACCOUNT_REVIEW: booleanFromEnv(true),
    /**
     * Whether recommendations, ranking, search and import consult what the judge
     * and outside signals hold (`services/quality/consume/`): `off` (default)
     * reads nothing, `shadow` reads and counts what would change, `enforce`
     * applies it. Rows exist only while `QUALITY_STORE` or another writer made
     * them.
     */
    QUALITY_SIGNALS: z.preprocess(
      emptyAsUndefined,
      z.enum(['off', 'shadow', 'enforce']).default('off'),
    ),
    /**
     * "Show less like this" (`services/quality/store/viewerSignals.ts`): `off`
     * (default) offers nothing and reads nothing, `shadow` is not offered by the
     * app but keeps the taps sent and counts what they would change, `enforce`
     * offers it and applies it to that reader's recommendations. It never changes
     * anybody else's.
     */
    QUALITY_FEEDBACK: z.preprocess(
      emptyAsUndefined,
      z.enum(['off', 'shadow', 'enforce']).default('off'),
    ),
    CROSSPOST_RECHECK_INTERVAL_MS: integerFromEnv(60_000, { minimum: 1_000, maximum: 86_400_000 }),
    CROSSPOST_RECHECK_BATCH_SIZE: integerFromEnv(100, { minimum: 1, maximum: 1_000 }),
    /**
     * ON by default. It was closed while Oxy had no service-token upload or
     * delete route, which is no longer true — `oxyMediaStore.ts` uses one — and
     * production has carried it as `true` since. A default nothing runs is not a
     * default.
     */
    FEDERATION_MEDIA_CACHE_WRITE_ENABLED: booleanFromEnv(true),
    /**
     * The eviction job alone (`services/media/mediaCache/evictionJob.ts`), ON by
     * default: `false` stops it deleting idle cache files from Oxy while the rest
     * of the cache keeps working. Its pace is the three values below. Oxy allows
     * 240 cache deletes a minute per application; the default spends half of it,
     * leaving the rest to the GIF library move and the worker's own cleanups.
     */
    FEDERATION_MEDIA_CACHE_EVICTION_ENABLED: booleanFromEnv(true),
    /** Idle entries one eviction run selects (one indexed read) and evicts at most. */
    FEDERATION_MEDIA_CACHE_EVICTION_BATCH_SIZE: integerFromEnv(500, { minimum: 1, maximum: 5_000 }),
    /** How often the eviction job runs; a run also stops at 80 % of this. */
    FEDERATION_MEDIA_CACHE_EVICTION_INTERVAL_MS: integerFromEnv(10 * 60_000, {
      minimum: 60_000,
      maximum: 86_400_000,
    }),
    /** The eviction job's delete pace; never above Oxy's 240 a minute. */
    FEDERATION_MEDIA_CACHE_EVICTION_DELETES_PER_MINUTE: integerFromEnv(120, {
      minimum: 1,
      maximum: 240,
    }),
    /**
     * The media of a post nobody asked for: `off` copies every remote file into
     * Oxy at import, `shadow` (default) does the same and counts what `enforce`
     * would leave at the origin, `enforce` leaves it there, served through the
     * media proxy and never copied (`connectors/shared/originMedia.ts`).
     */
    FEDERATION_UNREQUESTED_MEDIA: z.preprocess(
      emptyAsUndefined,
      z.enum(['off', 'shadow', 'enforce']).default('shadow'),
    ),

    MENTION_MCP_PUBLIC_URL: z.preprocess(
      emptyAsUndefined,
      httpOrigin.default('https://mcp.mention.earth'),
    ),
    MENTION_INSIGHTS_PLUS_REQUIRED: booleanFromEnv(false),
    BOOST_ENABLED: booleanFromEnv(false),
    BOOST_LABEL_ENABLED: booleanFromEnv(false),
    BOOST_PEABLE_MERCHANT_ID: trimmedOptionalString,
    BOOST_PEABLE_WEBHOOK_SECRET: trimmedOptionalString,
    BOOST_PEABLE_MODE: z.preprocess(emptyAsUndefined, z.enum(['test', 'live']).optional()),
    BOOST_PEABLE_RETURN_URL: trimmedOptionalString,
    BOOST_PEABLE_TAX_CODE: trimmedOptionalString,
    BOOST_TERMS_VERSION: trimmedOptionalString,
    MENTION_GOLD_REPUTATION_CHECK_ENABLED: booleanFromEnv(false),
    MENTION_INSIGHTS_OFFICIAL_ACCOUNT_IDS: z.preprocess(
      emptyAsUndefined,
      z
        .string()
        .regex(/^[A-Za-z0-9_-]+(?:,[A-Za-z0-9_-]+)*$/)
        .optional(),
    ),
    /**
     * The former MCP token-signing secret. Nothing signs with it since the
     * Mention-issued MCP tokens were retired (2026-10-02); it stays only as the
     * last fallback salt in `getIpHashSalt`, which deployments without an
     * `IP_HASH_SALT` still rely on to boot.
     */
    MENTION_MCP_JWT_SECRET: optionalString(32),

    /**
     * ON by default. The read/discovery path it gates has been rolled out and
     * production has carried `ATPROTO_ENABLED=true` since then, so `false` was
     * a default no deployment used and one more line in every task definition.
     */
    ATPROTO_ENABLED: booleanFromEnv(true),
    ATPROTO_APPVIEW: z.preprocess(emptyAsUndefined, host.default('public.api.bsky.app')),
    ATPROTO_PLC_DIRECTORY: z.preprocess(emptyAsUndefined, host.default('plc.directory')),
    /**
     * The Bluesky Jetstream consumer (`connectors/atproto/jetstream/`): live
     * posts and deletes, read by the scheduler leader. ON with the connector;
     * `false` closes the stream and leaves the periodic author-feed sync. The URL
     * is one or more comma-separated Jetstream v2 origins
     * (`network.bsky.jetstream.subscribeEvents`), tried in order and rotated on
     * every reconnect. us-west first: the backend runs in us-west-2.
     */
    ATPROTO_JETSTREAM_ENABLED: booleanFromEnv(true),
    ATPROTO_JETSTREAM_URL: z.preprocess(
      emptyAsUndefined,
      z
        .string()
        .default('wss://jetstream.us-west.bsky.network,wss://jetstream.us-east.bsky.network')
        .transform((value) =>
          value
            .split(',')
            .map((url) => withoutTrailingSlash(url.trim()))
            .filter((url) => url.length > 0),
        )
        .pipe(
          z
            .array(
              z
                .string()
                .url()
                .refine((value) => new URL(value).protocol === 'wss:', 'must use wss://'),
            )
            .min(1),
        ),
    ),

    /**
     * Purge a post's public page (`/p/<id>`) from Cloudflare's edge cache when
     * it stops being public or changes (`services/webshell/postPageEdgePurge.ts`).
     * ON by default in production, OFF elsewhere, and INERT without the token:
     * the edge then keeps a page for the origin's `s-maxage` (5 minutes), the
     * behaviour before this existed. The token is scoped to Zone > Cache Purge on
     * mention.earth only (oxy-infra runbook 73).
     */
    /**
     * The IndexNow key (`services/webshell/indexNow.ts`): public by design, served
     * at `<web origin>/<key>.txt` so IndexNow can check the submissions are ours.
     * Unset (local, CI) means IndexNow is off. Production reads it from SSM
     * (`/oxy/mention/INDEXNOW_KEY`); 8 to 128 of `[A-Za-z0-9-]`, IndexNow's rule.
     */
    INDEXNOW_KEY: z.preprocess(
      emptyAsUndefined,
      z
        .string()
        .trim()
        .regex(/^[A-Za-z0-9-]{8,128}$/, 'INDEXNOW_KEY must be 8-128 characters of [A-Za-z0-9-]')
        .optional(),
    ),
    EDGE_CACHE_PURGE_ENABLED: booleanFromEnv(process.env.NODE_ENV === 'production'),
    CLOUDFLARE_PURGE_TOKEN: trimmedOptionalString,
    /** The mention.earth zone (oxy-infra runbook 72). An id, not a secret. */
    CLOUDFLARE_ZONE_ID: z.preprocess(
      emptyAsUndefined,
      z
        .string()
        .trim()
        .regex(/^[0-9a-f]{32}$/, 'CLOUDFLARE_ZONE_ID must be a 32-character hex zone id')
        .default('6c2a616f72102ee543329c87fa3b5e08'),
    ),
    /**
     * One Cloudflare zone per web host for the post-page purge, as comma-separated
     * `host=zoneId` pairs (`mention.earth=<id>,mention.org=<id>`). Every web host
     * (`MENTION_WEB_ORIGIN` and `MENTION_WEB_ALIAS_ORIGINS`) is purged in its own
     * zone; a host without one is skipped and logged once. Absent or blank, it is
     * today's single zone: the canonical web host in `CLOUDFLARE_ZONE_ID`.
     * docs/mention-org-domain-move.md
     */
    CLOUDFLARE_PURGE_ZONES: purgeZones,
    /**
     * The zones the federated-media proxy (`/media/proxy`, `/media/poster`) is
     * cached in, as `host=zoneId` pairs for the API hosts. A media purge is by
     * cache tag, which is zone-wide, so every zone listed here is purged; the host
     * only says which API host the zone serves. Absent or blank: both API hosts,
     * api.mention.earth (mention.earth zone) and api.mention.org (mention.org
     * zone), which the purge token covers (oxy-infra runbook 73).
     * `services/media/mediaEdgePurge.ts`
     */
    CLOUDFLARE_MEDIA_PURGE_ZONES: purgeZones,
    /**
     * The zones on Cloudflare's Free plan, as comma-separated zone ids. Free
     * allows 5 tag, prefix or host purges a minute per account, so calls to these
     * zones share one budget across the fleet
     * (`services/webshell/freePlanPurgeBudget.ts`). Absent or blank:
     * mention.earth, Free since 2026-11-28 (oxy-infra runbook 74).
     */
    CLOUDFLARE_FREE_PLAN_ZONES: z.preprocess(
      (value) => {
        if (value === undefined || value === null) return undefined;
        const ids = String(value)
          .split(',')
          .map((entry) => entry.trim())
          .filter(Boolean);
        return ids.length > 0 ? ids : undefined;
      },
      z.array(cloudflareZoneId).default(['6c2a616f72102ee543329c87fa3b5e08']),
    ),

    /**
     * Instagram posts through Meta's Graph API (Business Discovery). OFF by
     * default and INERT unless the token and the business account id are both
     * configured too: the connector reads, never writes, and every call spends a
     * shared ~200 calls/hour budget (see `connectors/instagram/`).
     */
    INSTAGRAM_GRAPH_ENABLED: booleanFromEnv(false),
    META_GRAPH_ACCESS_TOKEN: trimmedOptionalString,
    META_IG_BUSINESS_ACCOUNT_ID: z.preprocess(
      emptyAsUndefined,
      z
        .string()
        .trim()
        .regex(/^\d{1,32}$/, 'META_IG_BUSINESS_ACCOUNT_ID must be a numeric Instagram user id')
        .optional(),
    ),
    META_GRAPH_API_VERSION: z.preprocess(
      emptyAsUndefined,
      z
        .string()
        .trim()
        .regex(/^v\d{1,3}\.\d{1,3}$/, 'META_GRAPH_API_VERSION must look like v23.0')
        .default('v23.0'),
    ),
    INSTAGRAM_GRAPH_FOLLOW_BACKFILL_LIMIT: integerFromEnv(50, { minimum: 1, maximum: 200 }),

    /**
     * Operational kill switch for deleting re-hosted federated media from Oxy.
     * ON by default (a deletion at the source is a privacy obligation). `false`
     * PAUSES the drain only: deletions keep being queued and resume when it is
     * switched back on.
     */
    FEDERATED_MEDIA_DELETE_ENABLED: booleanFromEnv(true),

    GIF_LIBRARY_WRITE_ENABLED: booleanFromEnv(true),

    /**
     * The signing secret Oxy returned when Mention's file-events endpoint was
     * set (`PUT /applications/:id/files-webhook`, shown once). Without it the
     * route still answers Oxy's endpoint challenge — which is how the secret is
     * obtained in the first place — and refuses every event with 503, which Oxy
     * retries. `…_PREVIOUS` is accepted too, for a rotation.
     */
    OXY_FILES_WEBHOOK_SECRET: optionalString(16),
    OXY_FILES_WEBHOOK_SECRET_PREVIOUS: optionalString(16),
    KLIPY_MEDIA_HOSTS: commaSeparatedDomains(['klipy.com']),
    GIF_MEDIA_PROXY_SECRET: optionalString(32),
    KLIPY_APP_KEY: trimmedOptionalString,
    FFMPEG_PATH: z.preprocess(emptyAsUndefined, z.string().trim().min(1).default('ffmpeg')),

    OXY_SERVICE_API_KEY: trimmedOptionalString,
    OXY_SERVICE_API_SECRET: optionalString(),
    MENTION_OXY_CLIENT_ID: trimmedOptionalString,
    MENTION_SERVICE_APPLICATION_ID: trimmedOptionalString,
    MOVE_APPLICATION_ID: trimmedOptionalString,
    IP_HASH_SALT: optionalString(16),
    DEVICE_ID_SALT: optionalString(16),
    FIREBASE_SERVICE_ACCOUNT_BASE64: trimmedOptionalString,
    FIREBASE_PROJECT_ID: trimmedOptionalString,

    MENTION_PRIVATE_KEY: optionalString(),

    SYRA_API_URL: z.preprocess(emptyAsUndefined, httpOrigin.default('https://api.syra.fm')),
    // Mercaria (commerce, #951). Optional, and deliberately WITHOUT a default
    // here: absent means `@mercaria.co/sdk`'s own production origins, so no
    // Mercaria hostname is written anywhere in Mention. Set them only to point
    // at a staging or local Mercaria. `services/monetization/commerce/mercariaClient.ts` is
    // the one reader.
    MERCARIA_API_URL: optionalHttpOrigin,
    MERCARIA_WEB_URL: optionalHttpOrigin,
    POST_CLASSIFICATION_ENABLED: booleanFromEnv(false),
    // An account many people are mentioning may appear in the trends, unless it is a
    // minor or private (Oxy decides) or the person switched it off. The off switch.
    TREND_PEOPLE_ENABLED: booleanFromEnv(true),
    // Reports which topics a published post carries to Oxy's shared topic
    // catalogue (ADR 0060), which learns relations from it. The off switch.
    TOPIC_OBSERVATIONS_ENABLED: booleanFromEnv(true),

    DISCOVERY_GATE_ROLLOUT: z.preprocess(
      emptyAsUndefined,
      z.enum(['shadow', 'experiment', 'enforce']).default('shadow'),
    ),
    FOR_YOU_DISCOVERY_GATE: feedModuleSelection(discoveryGateModuleIds),
    FOR_YOU_PHASE2B_SIGNALS: feedModuleSelection(phase2bSignalIds),
    FOR_YOU_DISCOVERY_LANGUAGE: feedToggle,

    /**
     * CrowdSource participatory moderation (§14.6).
     *
     * There is no `CROWDSOURCE_ENABLED` and no `CROWDSOURCE_SERVICE_KEY`, and
     * neither is coming back. Mention is one of Oxy's own services: it presents
     * the Oxy service token its infrastructure already issues and CrowdSource
     * resolves the tenant from the application that token names (oxy ADR 0026).
     * There is no key to hold, so there is nothing for a flag to mean beyond
     * "can this process authenticate" — which is a fact about where it runs, not
     * a variable somebody sets. `crowdSourceClient.ts` decides it.
     *
     * §14.6's `CROWDSOURCE_APP_ID` is absent for the same reason it always was:
     * the application is whatever the identity resolves to, and a variable
     * holding it could only ever disagree.
     *
     * What remains are the things that genuinely are configuration.
     * `CROWDSOURCE_BASE_URL` points at a local backend;
     * `@crowdsource.you/core/express` verifies inbound signatures with
     * `CROWDSOURCE_WEBHOOK_SECRET` and `CROWDSOURCE_WEBHOOK_SECRET_PREVIOUS` —
     * a signing secret CrowdSource issues per endpoint, not an identity, which
     * is why that one stays.
     */
    CROWDSOURCE_BASE_URL: optionalHttpOrigin,
    CROWDSOURCE_WEBHOOK_SECRET: optionalString(16),
    CROWDSOURCE_WEBHOOK_SECRET_PREVIOUS: optionalString(16),
    CROWDSOURCE_OUTBOX_BATCH_SIZE: integerFromEnv(50, { minimum: 1, maximum: 500 }),
    CROWDSOURCE_OUTBOX_POLL_INTERVAL_MS: integerFromEnv(5_000, {
      minimum: 250,
      maximum: 300_000,
    }),
    /**
     * `observe` is the first deployment and the default (§14.6's safe rollout):
     * decisions are received, stored and planned, and nothing is removed.
     */
    CROWDSOURCE_ENFORCEMENT_MODE: z.preprocess(
      emptyAsUndefined,
      z.enum(['observe', 'manual', 'automatic']).default('observe'),
    ),
  })
  .superRefine((environment, context) => {
    if (
      environment.MENTION_PROCESS_ROLE !== 'combined' &&
      !(environment.REDIS_URL || environment.REDIS_URI || environment.REDIS_HOST)
    ) {
      context.addIssue({
        code: 'custom',
        path: ['MENTION_PROCESS_ROLE'],
        message:
          'split backend/worker processes require Redis for queue delivery and realtime events',
      });
    }
    if (
      environment.REDIS_URL &&
      environment.REDIS_URI &&
      environment.REDIS_URL !== environment.REDIS_URI
    ) {
      context.addIssue({
        code: 'custom',
        path: ['REDIS_URI'],
        message: 'must match REDIS_URL when both aliases are supplied',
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
    const handleDomain = environment.FEDERATION_HANDLE_DOMAIN;
    if (handleDomain && handleDomain !== environment.FEDERATION_DOMAIN) {
      const servedHosts = webHostsOf(
        environment.MENTION_WEB_ORIGIN,
        aliasOriginsOf(environment.MENTION_WEB_ALIAS_ORIGINS, environment.MENTION_WEB_ORIGIN),
      );
      if (!servedHosts.includes(handleDomain)) {
        context.addIssue({
          code: 'custom',
          path: ['FEDERATION_HANDLE_DOMAIN'],
          message: `must be FEDERATION_DOMAIN or a web host this service answers WebFinger on (${servedHosts.join(', ')})`,
        });
      }
    }
    const hasFirebaseCredential = Boolean(environment.FIREBASE_SERVICE_ACCOUNT_BASE64);
    const hasFirebaseProject = Boolean(environment.FIREBASE_PROJECT_ID);
    if (hasFirebaseCredential !== hasFirebaseProject) {
      context.addIssue({
        code: 'custom',
        path: [hasFirebaseCredential ? 'FIREBASE_PROJECT_ID' : 'FIREBASE_SERVICE_ACCOUNT_BASE64'],
        message: 'Firebase credential and project id must be configured together',
      });
    }
  });

export type RuntimeEnvironment = z.output<typeof environmentSchema>;
type EnvironmentSource = Readonly<Record<string, string | undefined>>;

/** Parse an explicit source; exported so configuration validation is unit-testable. */
/** The alias lists whose public-instance defaults a managed deployment never inherits. */
const ALIAS_ORIGIN_KEYS = ['MENTION_WEB_ALIAS_ORIGINS', 'MENTION_API_ALIAS_ORIGINS'] as const;

/**
 * A managed deployment answers on its own origin only: the public instance's
 * `mention.org` aliases are not its hosts, so absent or blank means `none` there.
 * A value the operator names is still honoured.
 */
function withoutPublicAliasDefaults(source: EnvironmentSource): EnvironmentSource {
  if (!readManagedDeployment(source)) return source;
  const resolved: Record<string, string | undefined> = { ...source };
  for (const key of ALIAS_ORIGIN_KEYS) {
    if (!resolved[key]?.trim()) resolved[key] = NO_ORIGINS;
  }
  return resolved;
}

export function parseRuntimeEnvironment(source: EnvironmentSource): RuntimeEnvironment {
  const parsed = environmentSchema.safeParse(
    withManagedDeploymentEnvironment(withoutPublicAliasDefaults(source)),
  );
  if (!parsed.success) {
    throw new Error(`Invalid Mention runtime configuration:\n${z.prettifyError(parsed.error)}`);
  }
  if (readManagedDeployment(source)) {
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
  return parsed.data;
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
    url: environmentValue.REDIS_URL ?? environmentValue.REDIS_URI,
    host: environmentValue.REDIS_HOST ?? 'localhost',
    port: environmentValue.REDIS_PORT,
    password: environmentValue.REDIS_PASSWORD,
    db: environmentValue.REDIS_DB,
    explicitlyConfigured: Boolean(
      environmentValue.REDIS_URL || environmentValue.REDIS_URI || environmentValue.REDIS_HOST,
    ),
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
  const redisEnvironment = z
    .object({
      REDIS_URL: optionalRedisUrl,
      REDIS_URI: optionalRedisUrl,
      REDIS_HOST: optionalHost,
    })
    .superRefine((value, context) => {
      if (value.REDIS_URL && value.REDIS_URI && value.REDIS_URL !== value.REDIS_URI) {
        context.addIssue({
          code: 'custom',
          path: ['REDIS_URI'],
          message: 'must match REDIS_URL when both aliases are supplied',
        });
      }
    })
    .parse(source);
  return Boolean(
    redisEnvironment.REDIS_URL || redisEnvironment.REDIS_URI || redisEnvironment.REDIS_HOST,
  );
}

/** Whether BullMQ has a Redis: its own `QUEUE_REDIS_URL`, or the cache's. */
export function isQueueRedisRuntimeConfigured(source: EnvironmentSource = process.env): boolean {
  return (
    Boolean(optionalRedisUrl.parse(source.QUEUE_REDIS_URL)) || isRedisRuntimeConfigured(source)
  );
}

/**
 * The dynamic feed flags' schema, built ONCE.
 *
 * Only the `.parse` is per-call, which is what the "read at call time" contract
 * these flags exist for actually requires — an env change has to be visible
 * without a redeploy, the schema shape does not.
 *
 * Hoisted because the readers below turned out to be a hot path.
 * `viewerLanguageSql` consults `FOR_YOU_DISCOVERY_LANGUAGE` once per discovery
 * lane, so an authenticated For You request evaluates this five or six times, and
 * rebuilding the object each time meant re-running two `feedModuleSelection`
 * chains (each a fresh `preprocess` + `refine`) before parsing 87 environment
 * keys. Measured: 43.5 us per call constructed-and-parsed against 1.07 us parsed
 * alone — 40x, or ~215 us of blocking event-loop CPU per request, spent
 * re-deriving a value that cannot change within one.
 */
const dynamicFeedFlagsSchema = z.object({
  DISCOVERY_GATE_ROLLOUT: z.preprocess(
    emptyAsUndefined,
    z.enum(['shadow', 'experiment', 'enforce']).default('shadow'),
  ),
  FOR_YOU_DISCOVERY_GATE: feedModuleSelection(discoveryGateModuleIds),
  FOR_YOU_PHASE2B_SIGNALS: feedModuleSelection(phase2bSignalIds),
  FOR_YOU_DISCOVERY_LANGUAGE: feedToggle,
  FEED_ENGAGEMENT_RANKS: feedToggle,
});

function parseDynamicFeedFlags(source: EnvironmentSource = process.env) {
  return dynamicFeedFlagsSchema.parse(source);
}

export type DiscoveryGateRolloutMode = 'shadow' | 'experiment' | 'enforce';

export function getDiscoveryGateRolloutMode(): DiscoveryGateRolloutMode {
  return parseDynamicFeedFlags().DISCOVERY_GATE_ROLLOUT;
}

export function getDiscoveryGateSelection(): string | undefined {
  return parseDynamicFeedFlags().FOR_YOU_DISCOVERY_GATE;
}

export function getPhase2bSignalSelection(): string | undefined {
  return parseDynamicFeedFlags().FOR_YOU_PHASE2B_SIGNALS;
}

/**
 * Whether the For You discovery LANGUAGE predicate is enabled. Read at call time
 * (not at module load) so it is a runtime rollback lever like the gate flags
 * beside it: `FOR_YOU_DISCOVERY_LANGUAGE=off` restores the pre-filter behavior
 * without a redeploy. `undefined` ⇒ fall back to
 * `MtnConfig.feed.discoveryLanguage.enabled`.
 */
export function isDiscoveryLanguageFilterEnabled(): boolean | undefined {
  return parseDynamicFeedFlags().FOR_YOU_DISCOVERY_LANGUAGE;
}

/**
 * Whether the popular scans may read `post_engagement_ranks` (the banded read in
 * `db/posts/engagementRankScan.ts`) instead of ordering `posts` through
 * `posts_engagement_rank_idx`. Only the lanes in `ENGAGEMENT_RANK_TABLE_LANES`
 * do; ask `readsEngagementRankTable(lane)`, not this, in a reader. Off until `scripts/backfillPostEngagementRanks.ts`
 * has copied and verified the table; read at call time, so
 * `FEED_ENGAGEMENT_RANKS=off` goes back to the expression index without a
 * redeploy for as long as that index exists. Both modes return the same rows in
 * the same order (`popularEngagementBands.test.ts`).
 */
export function isEngagementRankTableReadEnabled(): boolean {
  return parseDynamicFeedFlags().FEED_ENGAGEMENT_RANKS ?? false;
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
      DEVICE_ID_SALT: optionalString(16),
      MENTION_MCP_JWT_SECRET: optionalString(32),
    })
    .parse(source);
  // Prefer a dedicated salt. Existing deployments can safely fall back to the
  // former MCP signing secret, which nothing signs with any more: hashedIpKey
  // domain-separates its input with `rl|`, so no raw IP is exposed.
  return parsed.IP_HASH_SALT ?? parsed.DEVICE_ID_SALT ?? parsed.MENTION_MCP_JWT_SECRET;
}

export function getFirebaseConfig():
  | { serviceAccountBase64: string; projectId: string }
  | undefined {
  if (!environment.FIREBASE_SERVICE_ACCOUNT_BASE64 || !environment.FIREBASE_PROJECT_ID) {
    return undefined;
  }
  return {
    serviceAccountBase64: environment.FIREBASE_SERVICE_ACCOUNT_BASE64,
    projectId: environment.FIREBASE_PROJECT_ID,
  };
}

/**
 * The root secret Mention derives its media HMAC subkeys from (signed HLS
 * segments, the GIF media proxy). Read dynamically so tests and key rotation
 * can change it.
 */
export function getMediaHmacRoot(source: EnvironmentSource = process.env): string | undefined {
  return z.object({ MENTION_PRIVATE_KEY: optionalString() }).parse(source).MENTION_PRIVATE_KEY;
}

export const MtnConfig = {
  ...defaults,
  promotion: Object.freeze({
    ...defaults.promotion,
    enabled: environment.BOOST_ENABLED,
    labelEnabled: environment.BOOST_ENABLED && environment.BOOST_LABEL_ENABLED,
  }),
};

export const config = {
  deployment: readManagedDeployment(process.env),
  deploymentMcp: mcpDeploymentIdentity(process.env),
  goldReputationCheckEnabled: environment.MENTION_GOLD_REPUTATION_CHECK_ENABLED,
  boostPayments: Object.freeze({
    merchantId: environment.BOOST_PEABLE_MERCHANT_ID,
    webhookSecret: environment.BOOST_PEABLE_WEBHOOK_SECRET,
    mode: environment.BOOST_PEABLE_MODE,
    returnUrl: environment.BOOST_PEABLE_RETURN_URL,
    taxCode: environment.BOOST_PEABLE_TAX_CODE,
    termsVersion: environment.BOOST_TERMS_VERSION,
  }),
  insights: {
    plusRequired: environment.MENTION_INSIGHTS_PLUS_REQUIRED,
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
  frontendUrl: environment.FRONTEND_URL,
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
    unrequestedMedia: environment.FEDERATION_UNREQUESTED_MEDIA,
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
    /** Public by design (served as `/<key>.txt`); absent turns IndexNow off. */
    key: environment.INDEXNOW_KEY,
  },
  edgePurge: {
    /**
     * The EFFECTIVE gate: the flag AND the token. The token itself is read
     * through {@link getCloudflarePurgeToken}, never placed on this object.
     */
    enabled: environment.EDGE_CACHE_PURGE_ENABLED && Boolean(environment.CLOUDFLARE_PURGE_TOKEN),
    /**
     * The zone each web host is purged in (`CLOUDFLARE_PURGE_ZONES`). Default:
     * the canonical web host in `CLOUDFLARE_ZONE_ID`, the single zone purged
     * before there were alias hosts.
     */
    zones: (environment.CLOUDFLARE_PURGE_ZONES ?? [
      { host: originHost(environment.MENTION_WEB_ORIGIN), zoneId: environment.CLOUDFLARE_ZONE_ID },
    ]) as ReadonlyArray<{ host: string; zoneId: string }>,
    /** The zones `/media/*` is cached in (`CLOUDFLARE_MEDIA_PURGE_ZONES`). */
    mediaZones: (environment.CLOUDFLARE_MEDIA_PURGE_ZONES ??
      DEFAULT_MEDIA_PURGE_ZONES) as ReadonlyArray<{ host: string; zoneId: string }>,
    /** Zones on the Free plan, whose purges share one fleet-wide budget (`CLOUDFLARE_FREE_PLAN_ZONES`). */
    freePlanZoneIds: environment.CLOUDFLARE_FREE_PLAN_ZONES as readonly string[],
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
  if (config.runtime.isProduction && !config.frontendUrl) missing.push('FRONTEND_URL');
  if (config.runtime.isProduction && !environment.MENTION_PUBLIC_API_URL) {
    missing.push('MENTION_PUBLIC_API_URL');
  }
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
