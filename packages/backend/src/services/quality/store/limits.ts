/**
 * Every bound on what the quality store costs the shared database. They are per
 * task: the writers run wherever a verdict is reached, the review on the
 * scheduler leader alone.
 */

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export const QUALITY_STORE_LIMITS = {
  /** How long observations gather before one write. */
  flushIntervalMs: 30 * 1000,
  /** `statement_timeout` of every statement the store runs. */
  statementTimeoutMs: 2000,
  /** A write slower than this means the database is struggling. */
  slowMs: 1000,
  /** The rest after a slow or failed write or review, doubling each time in a row. */
  backoff: { baseMs: MINUTE_MS, maxMs: 30 * MINUTE_MS },
  postVerdicts: {
    /**
     * Observations held for the next write; more are dropped. Most are passes,
     * which cost one primary-key lookup and write nothing.
     */
    maxPending: 2000,
    maxWritesPerHour: 2000,
    /** How long a task remembers what it already recorded for a post. */
    rememberMs: HOUR_MS,
    rememberMax: 20_000,
  },
  accountNotes: {
    maxPending: 250,
    maxWritesPerHour: 1000,
    /** Counts that moved are rewritten at most this often. */
    rewriteAfterMs: DAY_MS,
    /** A note this old is due for review, and any new reading renews it. */
    reviewAfterMs: 5 * DAY_MS,
    /** A note older than this is not used: the posts are read again. */
    maxAgeMs: 7 * DAY_MS,
  },
  review: {
    /** The UTC hours the review runs in, as `scripts/lib/backfillThrottle.ts` spells them. */
    windowUtc: '02-06',
    /** One batch per tick, so a night is at most 2 400 accounts. */
    tickMs: MINUTE_MS,
    accountsPerTick: 10,
    /** A batch reads up to 60 posts per account, cold; slower than this and it rests. */
    slowMs: 1500,
    /** Accounts whose read failed, set aside until the window closes. */
    maxSetAside: 500,
  },
} as const;
