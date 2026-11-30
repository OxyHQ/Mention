/**
 * How the follow sync reads its failures: why a pair did not converge, in words
 * a log keeps, and whether to wait before asking again.
 */

import { oxyErrorCode, oxyErrorDetails, oxyErrorStatus } from '../../media/oxyFiles/oxyErrors';

/**
 * Nothing is wrong with the pair: it cannot be applied yet. A retry job that
 * meets this waits without spending an attempt.
 */
export class FollowSyncDeferredError extends Error {
  constructor(
    message: string,
    readonly retryInMs: number,
  ) {
    super(message);
    this.name = 'FollowSyncDeferredError';
  }
}

/** The longest reason a log line carries. */
const REASON_MAX_CHARS = 200;
/** The most reasons one summary names. */
const MAX_REASONS = 10;

/**
 * Why something failed, without what differs from pair to pair, so that equal
 * failures count together: ids and URLs are taken out, and so are a database
 * error's statement and parameters.
 */
export function followSyncErrorReason(error: unknown): string {
  const status = oxyErrorStatus(error);
  const code = oxyErrorCode(error);
  if (status !== undefined) {
    return `HTTP ${status}${code ? ` ${code}` : ''}: ${messageOf(error)}`.slice(
      0,
      REASON_MAX_CHARS,
    );
  }
  if (!(error instanceof Error)) return 'unknown';
  // A failed query's own message is the statement; its cause says what failed.
  const cause = error.cause instanceof Error ? error.cause : undefined;
  if (cause && error.message.startsWith('Failed query')) {
    const causeCode = (cause as { code?: unknown }).code;
    return `database ${typeof causeCode === 'string' ? causeCode : cause.name}: ${messageOf(cause)}`.slice(
      0,
      REASON_MAX_CHARS,
    );
  }
  return `${error.name}: ${messageOf(error)}`.slice(0, REASON_MAX_CHARS);
}

function messageOf(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  return (
    message
      .replace(/\b(?:https?|at):\/\/[^\s"'<>]+/gi, '<url>')
      .replace(/\bdid:[^\s,;)\]]+/gi, '<id>')
      // Anything long with a digit in it names one thing, whatever its format.
      .replace(/\b(?=[\w-]*\d)[\w-]{16,}\b/g, '<id>')
  );
}

export interface ReasonCount {
  reason: string;
  pairs: number;
}

/** The commonest reasons of a set of failures, most pairs first. */
export function followSyncReasonCounts(errors: Iterable<unknown>): ReasonCount[] {
  const counts = new Map<string, number>();
  for (const error of errors) {
    const reason = followSyncErrorReason(error);
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return [...counts]
    .map(([reason, pairs]) => ({ reason, pairs }))
    .sort((a, b) => b.pairs - a.pairs)
    .slice(0, MAX_REASONS);
}

/** Whether Oxy refused for the rate. */
export function isOxyRateLimited(error: unknown): boolean {
  return oxyErrorStatus(error) === 429;
}

/**
 * Whether Oxy refused for the rate or could not answer: 429, or 503 (which is
 * also how the publication policy read reports any failure of its own, a 429
 * included). Worth asking again later, not at once.
 */
export function isOxyThrottled(error: unknown): boolean {
  return isOxyRateLimited(error) || oxyErrorStatus(error) === 503;
}

/** The wait Oxy asked for with a refusal, when it named one. */
export function oxyRetryAfterMs(error: unknown): number | undefined {
  const seconds = oxyErrorDetails(error)?.retryAfterSeconds;
  return typeof seconds === 'number' && seconds > 0 ? seconds * 1_000 : undefined;
}
