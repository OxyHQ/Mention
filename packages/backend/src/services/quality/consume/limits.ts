/** Every bound on what consulting the stored evidence costs the shared database. */
export const QUALITY_CONSUME_LIMITS = {
  /** `statement_timeout` of every read: a page waits for it, so it is short. */
  readTimeoutMs: 500,
  /** How long a task keeps the jury rulings it read. */
  juryTtlMs: 60 * 1000,
  /** The newest rulings read; older ones past this say nothing. */
  maxRulings: 5000,
  /** How long a reader whose preference could not be read is left without one. */
  readerRestMs: 60 * 1000,
  maxRestingReaders: 5000,
  /** Different readers failing, none answered in between, before a task rests them all. */
  failedReadersBeforeRest: 5,
} as const;
