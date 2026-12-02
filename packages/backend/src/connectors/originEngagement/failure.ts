/**
 * What a failed origin request does to its host and to the claims it held, for
 * every on-demand read.
 *
 * Only an answer that speaks for the whole host (429, 5xx) rests it, in every
 * process: a refusal or a missing page is about one object, and no answer at all
 * may be our own signing, DNS or network. A claim is given back when the failure
 * says nothing about what was claimed.
 */

import { retryAfterSeconds } from '../activitypub/mastodonPublicStatuses';
import type { FetchFailure } from './fetch';
import { backOffOriginHost, type OriginBudget, releaseOriginClaims } from './limits';

/** A server error names no wait. */
const SERVER_ERROR_BACKOFF_SECONDS = 5 * 60;

function isHostFailure(status: number): boolean {
  return status === 429 || status >= 500;
}

/**
 * The statuses of Bluesky's AppView that speak for the whole of it. Its `500` is
 * about one post (a list of a post it does not hold answers it), and resting the
 * one host every Bluesky read uses on that would stop them all.
 */
export function isAppViewHostFailure(status: number): boolean {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

/** The metric label of a failure. */
export function failureResult(failure: FetchFailure): string {
  if (failure.kind !== 'status') return failure.kind;
  return failure.status === 429 || failure.status === 503
    ? 'throttled'
    : `http-${Math.floor(failure.status / 100)}xx`;
}

export async function settleOriginFailure(input: {
  failure: FetchFailure;
  host: string;
  /** The claim ids the request was made under, in `budget`'s keys. */
  claims: readonly string[];
  claimedAt: number;
  budget: OriginBudget;
  /** Who the claim was counted against. */
  person?: string;
  /** Which statuses are about the host; 429 and 5xx unless an endpoint differs. */
  aboutHost?: (status: number) => boolean;
}): Promise<void> {
  const { failure, host, claims, claimedAt, budget, person, aboutHost = isHostFailure } = input;
  const status = failure.kind === 'status' ? failure.status : undefined;
  const hostFailed = status !== undefined && aboutHost(status);
  if (hostFailed) {
    await backOffOriginHost(
      host,
      status === 429 || status === 503
        ? retryAfterSeconds(failure.kind === 'status' ? failure.retryAfter : undefined)
        : SERVER_ERROR_BACKOFF_SECONDS,
    );
  }
  if (hostFailed || failure.kind === 'unreachable') {
    await releaseOriginClaims(claims, claimedAt, budget, ...(person ? [{ person }] : []));
  }
}
