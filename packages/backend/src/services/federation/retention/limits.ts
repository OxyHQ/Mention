/**
 * Every bound on what the retention run costs the shared database. The nightly
 * caps are in `./policy.ts` (they are rules) and in configuration.
 */

export const RETENTION_LIMITS = {
  /** Posts read, judged and deleted together. */
  batchSize: 200,
  /** Posts whose facts one statement reads, and accounts one Oxy read asks about. */
  factsPerStatement: 500,
  accountsPerRead: 500,
  /** Batch sizes after a failed batch: smaller, then one post at a time. */
  retryBatchSizes: [20, 1],
  /** `statement_timeout` of every read. */
  statementTimeoutMs: 10_000,
  /** `statement_timeout` of the statements of one deletion. */
  deleteStatementTimeoutMs: 20_000,
  /** How long a deletion waits for a row a live writer holds. */
  lockTimeoutMs: 3_000,
  /**
   * The least rest between batches. The rest is never shorter than the batch it
   * follows either, so the run is working at most half of the time.
   */
  pauseMs: 500,
  /** A batch slower than this means the database is struggling. */
  slowBatchMs: 10_000,
  /** The rest after a slow or failed batch, doubling each time in a row. */
  backoff: { baseMs: 15_000, maxMs: 5 * 60_000 },
  /** Slow or failed batches in a row before the run stops. */
  maxConsecutiveSlow: 5,
  conversation: {
    /** Levels walked up from a post before its conversation is too large. */
    maxDepth: 40,
    /** Ancestors walked for one batch before the rest count as too large. */
    maxAncestors: 2000,
    /** Replies of one thread read before it is too large to clear. */
    maxThreadPosts: 200,
    /** Posts replying to, quoting or reposting one post read, looking for a native one. */
    maxReferrers: 500,
  },
  /** Accounts whose recent posts one run may read for the image-farm rule. */
  maxHistoryReads: 20_000,
} as const;
