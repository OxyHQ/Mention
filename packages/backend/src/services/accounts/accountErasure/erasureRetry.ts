/**
 * WHEN A FAILED ERASURE IS TRIED AGAIN, WHEN IT STOPS, AND WHAT ITS ERROR SAYS.
 *
 * The ledger owns the retries (`account_erasures`): the queue job runs one
 * attempt, and the reconciliation sweep runs the next one once the row's backoff
 * has passed. There used to be no backoff and no end: a step that fails the same
 * way every time (a statement that outlives the serving pool's
 * `statement_timeout`) was re-run about ten times an hour, forever, each attempt
 * a full scan of a shared primary, and nobody was told.
 *
 * BACKOFF: {@link ERASURE_RETRY_BASE_MS} after the first failure, doubling, at
 * most {@link ERASURE_RETRY_MAX_MS}. It is stored in `lease_until`, which is
 * already "no task may claim this row before": the live run's lease while the
 * row is `running`, the backoff while it is `failed`. No column of its own.
 *
 * CEILING: after {@link ERASURE_MAX_ATTEMPTS} attempts the row stays `failed`
 * and nothing retries it on its own. It needs an operator, who resumes it with
 * the erasure script (`scripts/eraseOxyAccount.ts`); the sweep publishes how
 * many rows are waiting for one (`account_erasure_stuck`), and reaching the
 * ceiling logs {@link ERASURE_RETRY_CEILING_LOG}, which the CloudWatch alarm
 * matches.
 */

/**
 * The first wait. The sweep that runs the retry ticks every five minutes
 * (`RECONCILIATION_INTERVAL_MS`), so a shorter wait would not be kept anyway.
 */
export const ERASURE_RETRY_BASE_MS = 5 * 60 * 1000;

/** The longest wait between two attempts. */
export const ERASURE_RETRY_MAX_MS = 6 * 60 * 60 * 1000;

/**
 * Attempts before an erasure needs an operator. With the waits above, the tenth
 * attempt runs about 23 hours after the first: 5, 10, 20, 40, 80, 160 and 320
 * minutes, then 6 hours twice. A transient cause (a deploy, a failover, Oxy or
 * the delivery backend down, a lock wait) is over well within a day; a step that
 * fails ten times across one fails for a reason a person has to fix. One earlier
 * erasure took 141 attempts, all against the same statement timeout, and
 * finished by luck; a person's deletion still has weeks of its legal deadline
 * left when this alarms.
 */
export const ERASURE_MAX_ATTEMPTS = 10;

/**
 * Logged once, at `error`, by the attempt that reaches the ceiling. A CROSS-REPO
 * CONTRACT: the CloudWatch log metric filter matches this exact text.
 */
export const ERASURE_RETRY_CEILING_LOG = '[AccountErasure] erasure reached the retry ceiling';

/** The wait after the attempt numbered `attempts` (1 for the first) failed. */
export function erasureRetryDelayMs(attempts: number): number {
  const exponent = Math.max(0, Math.floor(attempts) - 1);
  return Math.min(ERASURE_RETRY_BASE_MS * 2 ** exponent, ERASURE_RETRY_MAX_MS);
}

/** Whether a row that has made `attempts` attempts may still be retried on its own. */
export function isBelowRetryCeiling(attempts: number): boolean {
  return attempts < ERASURE_MAX_ATTEMPTS;
}

/** The longest stored or logged error text. Codes and step names, never content. */
export const ERASURE_ERROR_MAX_CHARS = 1_000;

/** The longest part of a failed statement kept in the message, after its SQLSTATE. */
const QUERY_EXCERPT_MAX_CHARS = 300;

/** How far down a `cause` chain the Postgres error is looked for. */
const MAX_CAUSE_DEPTH = 5;

const SQLSTATE = /^[0-9A-Z]{5}$/;

/** Stands in for the account id or handle wherever an error text repeats it. */
export const REDACTED_ACCOUNT = '<account>';

interface PostgresCause {
  code: string;
  message: string;
}

function field(value: unknown, key: string): unknown {
  return value && typeof value === 'object' ? Reflect.get(value, key) : undefined;
}

/**
 * The Postgres error under a driver or drizzle wrapper: the first error in the
 * `cause` chain that carries a SQLSTATE `code`. Its `detail` is NOT read: that is
 * where Postgres puts row values (`Key (id)=(...) already exists`).
 */
export function postgresCause(error: unknown): PostgresCause | null {
  let current: unknown = error;
  for (let depth = 0; depth <= MAX_CAUSE_DEPTH && current; depth += 1) {
    const code = field(current, 'code');
    const message = field(current, 'message');
    if (typeof code === 'string' && SQLSTATE.test(code) && typeof message === 'string') {
      return { code, message };
    }
    current = field(current, 'cause');
  }
  return null;
}

/**
 * Drizzle's `DrizzleQueryError` reads `Failed query: <sql>\nparams: <values>`.
 * The values are the account id and whatever else the statement was bound to,
 * so everything from `params:` on goes.
 */
function withoutParams(message: string): string {
  const at = message.search(/\n?params:/);
  return (at === -1 ? message : message.slice(0, at)).trim();
}

function redact(text: string, secrets: readonly (string | null | undefined)[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 3) out = out.split(secret).join(REDACTED_ACCOUNT);
  }
  return out;
}

/**
 * One line for `last_error` and the logs: the Postgres SQLSTATE and message
 * first (`57014 canceling statement due to statement timeout`), then what is
 * left of the wrapper's own message without its bound parameters, with the
 * account id and handle replaced, and bounded.
 */
export function describeErasureError(
  error: unknown,
  secrets: readonly (string | null | undefined)[] = [],
): string {
  const raw = withoutParams(error instanceof Error ? error.message : String(error));
  const cause = postgresCause(error);
  let text: string;
  if (!cause) {
    text = raw;
  } else if (raw.startsWith('Failed query:')) {
    const query = raw.slice('Failed query:'.length).trim().replace(/\s+/g, ' ');
    const excerpt =
      query.length > QUERY_EXCERPT_MAX_CHARS
        ? `${query.slice(0, QUERY_EXCERPT_MAX_CHARS)}…`
        : query;
    text = `${cause.code} ${cause.message} (query: ${excerpt})`;
  } else {
    text = raw.includes(cause.message)
      ? `${cause.code} ${raw}`
      : `${cause.code} ${cause.message} (${raw})`;
  }
  return redact(text, secrets).slice(0, ERASURE_ERROR_MAX_CHARS);
}

/**
 * A step of the erasure failed. Carries the step key and the SQLSTATE for the
 * logs and the alarm; its message is already {@link describeErasureError}'s, so
 * whatever records it (the ledger, BullMQ's failed job, a log line) holds no
 * bound parameter. The original error is deliberately NOT kept as `cause`.
 */
export class ErasureStepError extends Error {
  readonly step: string;
  readonly sqlState: string | null;

  constructor(step: string, error: unknown, secrets: readonly (string | null | undefined)[]) {
    super(`erasure step ${step} failed: ${describeErasureError(error, secrets)}`);
    this.name = 'ErasureStepError';
    this.step = step;
    this.sqlState = postgresCause(error)?.code ?? null;
  }
}
