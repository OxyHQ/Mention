/**
 * ERASE EVERYTHING MENTION HOLDS FOR ONE OXY ACCOUNT (OxyHQ/Mention#1169).
 *
 * The trigger is Oxy's signed `account.deleted` event: pushed to the webhook, or
 * read from the pull feed by the reconciliation sweep, or recorded by an operator
 * for an account deleted before this shipped. All three write a row in
 * `account_erasures` and end up in {@link processAccountErasure}.
 *
 * NEVER inferred. A 404 from Oxy, a missing profile or a failed lookup is NOT a
 * deletion: only a signed event (or an operator who has checked Oxy) starts this.
 *
 * WHAT IT DOES, in order (each phase's reason is on `ErasurePhase`):
 *   drain → posts (with Delete(Note)s) → actor Delete → engagement → account →
 *   federation → caches.
 * Exactly what each table gets is `erasureMap.ts`, with the reason per row.
 *
 * IDEMPOTENT AND RESUMABLE. Every step is keyed on the account id and converges:
 * a second run finds nothing and changes nothing. A crash mid-run leaves the
 * ledger row `running` with a lease that lapses; the sweep reclaims it and the
 * re-run walks whatever survived. An unknown account, or one already erased, is a
 * successful no-op.
 *
 * RETRIED WITH A BACKOFF, UP TO A CEILING (`erasureRetry.ts`). A failed attempt
 * records when the next one may run; the sweep runs it then. After
 * `ERASURE_MAX_ATTEMPTS` the row waits for an operator, and that is logged and
 * counted so it alarms instead of re-running forever.
 *
 * LOGGED with counts per category, never content: the ledger row keeps the same
 * counts for "how do I verify".
 */

import { config } from '../../../config';
import { queueIndexNow } from '../../webshell/indexNow';
import { canonicalProfilePath } from '../../webshell/webShellRenderer';
import { warnOnFailure } from '../../../utils/error';
import { logger } from '../../../utils/logger';
import { metrics } from '../../../utils/metrics';
import { getServiceOxyClient } from '../../../utils/oxyHelpers';
import {
  claimAccountErasure,
  completeAccountErasure,
  failAccountErasure,
  findAccountErasure,
  renewAccountErasureLease,
  setAccountErasureUsername,
  type AccountErasureRow,
} from '../../../db/accountErasures/accountErasureRepository';
import { ACCOUNT_ERASURE_MAP, erasureKey, type ErasurePhase } from './erasureMap';
import { ERASURE_STEPS, type ErasureStep } from './erasureSteps';
import { countAccountPosts, eraseAccountPosts, type OwnPostRow } from './erasePosts';
import { broadcastActorDelete, broadcastPostDeletes } from './erasureFederation';
import { dropAccountCaches } from './erasureCaches';
import { normalizeUsername } from './oxyAccountEvents';
import {
  ERASURE_MAX_ATTEMPTS,
  ERASURE_RETRY_CEILING_LOG,
  ErasureStepError,
  describeErasureError,
  erasureRetryDelayMs,
  isBelowRetryCeiling,
} from './erasureRetry';

const LOG_PREFIX = '[AccountErasure]';

/** How long a run's lease lasts before another task may reclaim it. Renewed while running. */
export const ERASURE_LEASE_MS = 10 * 60 * 1000;
const LEASE_RENEW_MS = 2 * 60 * 1000;

export const ACCOUNT_ERASURE_COMPLETED_METRIC = 'account_erasure_completed_total';
export const ACCOUNT_ERASURE_FAILED_METRIC = 'account_erasure_failed_total';
/** Counted once per erasure that reaches the retry ceiling (and again if an operator's run fails). */
export const ACCOUNT_ERASURE_STUCK_TOTAL_METRIC = 'account_erasure_stuck_total';

/** Map entries a step performs, in phase order then declaration order. */
function scheduledSteps(phase: ErasurePhase): Array<{ key: string; step: ErasureStep }> {
  const scheduled: Array<{ key: string; step: ErasureStep; index: number }> = [];
  ACCOUNT_ERASURE_MAP.forEach((entry, index) => {
    if (entry.phase !== phase) return;
    const step = ERASURE_STEPS[erasureKey(entry)];
    if (step) scheduled.push({ key: erasureKey(entry), step, index });
  });
  return scheduled
    .sort(
      (left, right) => (left.step.order ?? 0) - (right.step.order ?? 0) || left.index - right.index,
    )
    .map(({ key, step }) => ({ key, step }));
}

/**
 * Run one named part of the erasure. A failure becomes an {@link ErasureStepError}
 * naming the part, with the Postgres code kept and the bound parameters, the
 * account id and the handle taken out of its text.
 */
async function runStep<T>(
  key: string,
  account: { oxyUserId: string; username: string | null },
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ErasureStepError) throw error;
    throw new ErasureStepError(key, error, [account.oxyUserId, account.username]);
  }
}

async function runPhase(
  phase: ErasurePhase,
  account: { oxyUserId: string; username: string | null },
  counts: Record<string, number>,
): Promise<void> {
  for (const { key, step } of scheduledSteps(phase)) {
    const affected = await runStep(key, account, () =>
      step.apply({ oxyUserId: account.oxyUserId }),
    );
    counts[key] = (counts[key] ?? 0) + affected;
  }
}

/**
 * The handle, from the event, else the ledger, else Oxy (an operator erasing an
 * archived account Oxy still resolves). A lookup failure is "unknown", never a
 * reason to stop: without a handle the local erasure still runs, only the
 * fediverse cannot be told.
 */
async function resolveUsername(row: AccountErasureRow): Promise<string | null> {
  if (row.username) return row.username;
  try {
    const user = await getServiceOxyClient().users.get(row.oxyUserId);
    return normalizeUsername(user?.username);
  } catch {
    return null;
  }
}

export interface AccountErasureReport {
  eventId: string;
  oxyUserId: string;
  counts: Record<string, number>;
  /** False when no handle was known, so no Delete could be addressed. */
  federated: boolean;
}

/**
 * Erase one account. Performs every step; does NOT touch the ledger (see
 * {@link processAccountErasure}). Exported for the operator script and tests.
 */
export async function eraseOxyUser(
  oxyUserId: string,
  options: { reason: string; eventId: string; username?: string | null },
): Promise<AccountErasureReport> {
  const counts: Record<string, number> = {};
  const username = options.username ?? null;
  logger.info(`${LOG_PREFIX} erasure started`, {
    eventId: options.eventId,
    reason: options.reason,
    federated: username !== null,
  });

  const account = { oxyUserId, username };

  await runPhase('drain', account, counts);

  const broadcast = username
    ? (batch: readonly OwnPostRow[]) => broadcastPostDeletes(oxyUserId, username, batch)
    : null;
  const walk = await runStep('posts.oxyUserId', account, () =>
    eraseAccountPosts(oxyUserId, broadcast),
  );
  counts['posts.oxyUserId'] = walk.posts;
  counts['posts.boostsByOthers'] = walk.boostsByOthers;
  counts['federation.postDeletes'] = walk.deletesSent;
  // The profile page of a local account that had posted is gone too.
  if (username && !username.includes('@') && walk.posts > 0) {
    void queueIndexNow([`${config.web.origin}${canonicalProfilePath({ username })}`]);
  }

  counts['federation.actorDelete'] =
    username &&
    (await runStep('federation.actorDelete', account, () =>
      broadcastActorDelete(oxyUserId, username),
    ))
      ? 1
      : 0;

  await runPhase('engagement', account, counts);
  await runPhase('account', account, counts);
  await runPhase('federation', account, counts);

  counts['caches.dropped'] = await runStep('caches.dropped', account, () =>
    dropAccountCaches(oxyUserId, username),
  );

  logger.info(`${LOG_PREFIX} erasure completed`, { eventId: options.eventId, counts });
  return { eventId: options.eventId, oxyUserId, counts, federated: username !== null };
}

export type ProcessOutcome =
  | { outcome: 'completed'; report: AccountErasureReport }
  | { outcome: 'already-completed' }
  | { outcome: 'busy' }
  /** A failed attempt's backoff has not passed; the sweep runs it at `retryAt`. */
  | { outcome: 'deferred'; retryAt: Date | null }
  /** At the retry ceiling: only an operator resumes it (`scripts/eraseOxyAccount.ts`). */
  | { outcome: 'needs-operator'; attempts: number }
  | { outcome: 'unknown-event' };

export interface ProcessOptions {
  /**
   * An operator resuming the erasure by hand: it runs now, whatever its backoff
   * and however many attempts it has made. Never set by the queue or the sweep.
   */
  operator?: boolean;
}

/** Why a row that exists could not be claimed. */
function unclaimedOutcome(row: AccountErasureRow, now: number): ProcessOutcome {
  if (row.status === 'completed') return { outcome: 'already-completed' };
  const leased = Boolean(row.leaseUntil && row.leaseUntil.getTime() > now);
  if (row.status === 'running' && leased) return { outcome: 'busy' };
  if (!isBelowRetryCeiling(row.attempts)) {
    return { outcome: 'needs-operator', attempts: row.attempts };
  }
  if (row.status === 'failed' && leased) return { outcome: 'deferred', retryAt: row.leaseUntil };
  // Free, so another run of the same account holds the lease.
  return { outcome: 'busy' };
}

/**
 * Run the erasure recorded under `eventId`, holding its lease. Throws when the
 * attempt fails, after recording the failure and when the next attempt may run
 * (or that none will, at the ceiling). The queue does not retry the throw; the
 * sweep runs the next attempt once its backoff has passed.
 */
export async function processAccountErasure(
  eventId: string,
  options: ProcessOptions = {},
): Promise<ProcessOutcome> {
  const existing = await findAccountErasure(eventId);
  if (!existing) return { outcome: 'unknown-event' };
  if (existing.status === 'completed') return { outcome: 'already-completed' };

  const row = await claimAccountErasure(
    eventId,
    ERASURE_LEASE_MS,
    options.operator ? { operator: true } : { maxAttempts: ERASURE_MAX_ATTEMPTS },
  );
  if (!row) {
    // Completed between the read and the claim, another task holds the lease, or
    // the row is waiting out its backoff or for an operator.
    const now = await findAccountErasure(eventId);
    return now ? unclaimedOutcome(now, Date.now()) : { outcome: 'unknown-event' };
  }

  const renew = setInterval(() => {
    void renewAccountErasureLease(eventId, ERASURE_LEASE_MS).catch(
      warnOnFailure('[AccountErasure] lease renewal failed', { eventId }),
    );
  }, LEASE_RENEW_MS);
  renew.unref?.();

  let username: string | null = row.username;
  try {
    username = await resolveUsername(row);
    if (username && !row.username) await setAccountErasureUsername(eventId, username);
    const report = await eraseOxyUser(row.oxyUserId, {
      reason: 'account.deleted',
      eventId,
      username,
    });
    await completeAccountErasure(eventId, report.counts);
    metrics.incrementCounter(ACCOUNT_ERASURE_COMPLETED_METRIC, 1, { source: row.source });
    return { outcome: 'completed', report };
  } catch (error) {
    const message =
      error instanceof ErasureStepError
        ? error.message
        : describeErasureError(error, [row.oxyUserId, username]);
    const step = error instanceof ErasureStepError ? error.step : null;
    const sqlState = error instanceof ErasureStepError ? error.sqlState : null;
    const atCeiling = !isBelowRetryCeiling(row.attempts);
    const retryInMs = atCeiling ? null : erasureRetryDelayMs(row.attempts);
    await failAccountErasure(
      eventId,
      message,
      retryInMs === null ? null : new Date(Date.now() + retryInMs),
    );
    metrics.incrementCounter(ACCOUNT_ERASURE_FAILED_METRIC, 1, { source: row.source });
    if (atCeiling) {
      metrics.incrementCounter(ACCOUNT_ERASURE_STUCK_TOTAL_METRIC, 1, { source: row.source });
      logger.error(ERASURE_RETRY_CEILING_LOG, {
        eventId,
        // The logger redacts every `*Id` key, and an operator's event id embeds
        // the account id. The ledger row's own key names the row and nobody.
        ledgerRow: row.id,
        attempts: row.attempts,
        maxAttempts: ERASURE_MAX_ATTEMPTS,
        step,
        sqlState,
        error: message,
      });
    } else {
      logger.error(`${LOG_PREFIX} erasure failed; it will be retried`, {
        eventId,
        ledgerRow: row.id,
        attempts: row.attempts,
        step,
        sqlState,
        retryInMs,
        error: message,
      });
    }
    throw error instanceof ErasureStepError ? error : new Error(message);
  } finally {
    clearInterval(renew);
  }
}

/** What an erasure WOULD remove, per category. Strictly read-only. */
export async function previewAccountErasure(oxyUserId: string): Promise<Record<string, number>> {
  const preview: Record<string, number> = {};
  const postCounts = await countAccountPosts(oxyUserId);
  preview['posts.oxyUserId'] = postCounts.posts;
  preview['federation.postDeletes'] = postCounts.federated;
  for (const entry of ACCOUNT_ERASURE_MAP) {
    const step = ERASURE_STEPS[erasureKey(entry)];
    if (!step) continue;
    preview[erasureKey(entry)] = await step.count({ oxyUserId });
  }
  return preview;
}
