/**
 * The leader job that reads Oxy's follow feed and brings the remote half of each
 * changed follow in step (Oxy ADR 0069). `FEDERATION_FOLLOW_SYNC` decides what
 * it does: `off` nothing, `shadow` decides and counts, `enforce` applies
 * (`converge.ts`).
 *
 * LEADER-GATED: started from `startSchedulers` (`runtime/schedulers.ts`), on the
 * backend task, the only identity Oxy's feed answers.
 *
 * ## Cursors
 *
 * One row per feed in `oxy_account_event_cursors`. What is persisted is the later
 * of the stored cursor and the page's `safeCursor`, which stays 60 s behind, so
 * the last minute is read again every tick; `nextCursor` only pages within a
 * tick. Shadow starts at the feed's head and never touches the enforce cursor.
 * The first enforce tick starts at the shadow cursor (else the head) and records
 * that point as the WATERMARK: nothing older is applied. `off` leaves both where
 * they are.
 *
 * WHAT MOVES THE ENFORCE CURSOR. Only a tick whose every pair was converged,
 * left alone for a stated reason, or queued for retry (`queue/producers`). The
 * ids already handled are remembered in memory, so the re-read minute is not
 * handled twice; a new leader handles it again, which the state read makes
 * harmless.
 *
 * ## Circuit breaker
 *
 * A tick that would remove more than {@link FOLLOW_SYNC_MAX_REMOVALS_PER_TICK}
 * rows applies nothing, holds the cursor and logs an error: it guards against a
 * wrong `following: false`. It looks again after a pause, and goes on only once
 * the tick it reads is back under the limit.
 *
 * A change whose transaction commits more than 60 s after it was written can be
 * behind a persisted cursor and never be answered. Only the divergence report
 * (`scripts/reportFollowDivergence.ts`) finds those.
 */

import type { FederationFollowChange, FederationFollowPair } from '@oxy.so/contracts';
import { config } from '../../../config';
import {
  readAccountEventCursor,
  writeAccountEventCursor,
} from '../../../db/accountErasures/accountErasureRepository';
import { enqueueFollowSyncRetry } from '../../../queue/producers';
import { logger } from '../../../utils/logger';
import {
  planFollowPairs,
  settleFollowPlans,
  type FollowDecision,
  type FollowPlan,
} from './converge';
import { followCursorTime, followPairKey, readFollowChanges, readFollowStates } from './feed';

const LOG_PREFIX = '[FollowSync]';

/** Rows of `oxy_account_event_cursors`. */
export const FOLLOW_CHANGES_FEED = 'follow-changes';
export const FOLLOW_CHANGES_SHADOW_FEED = 'follow-changes:shadow';
/** Where enforce started; written once, read by the divergence report. */
export const FOLLOW_CHANGES_WATERMARK = 'follow-changes:watermark';

export const FOLLOW_SYNC_INTERVAL_MS = 5_000;
const FIRST_TICK_DELAY_MS = 15_000;
/** Pages of one tick; a longer backlog is read over several. */
export const FOLLOW_SYNC_MAX_PAGES = 25;
export const FOLLOW_SYNC_MAX_REMOVALS_PER_TICK = 1_000;
/** How long a tripped breaker waits before it reads the feed again. */
export const FOLLOW_SYNC_BREAKER_PAUSE_MS = 60_000;

export type FollowSyncMode = 'off' | 'shadow' | 'enforce';

/** One tick, as it is logged: Mention's counters are not scraped. */
export interface FollowSyncSummary {
  mode: FollowSyncMode;
  changes: number;
  pairs: number;
  /** Pairs by what they are owed (`already`, `would_follow`, `would_unfollow`, `skip:<reason>`). */
  decisions: Partial<Record<FollowDecision, number>>;
  causes: Partial<Record<FederationFollowChange['cause'], number>>;
  /** Transport Follows the decisions amount to. */
  follows: number;
  /** Rows the decisions remove, and how many of those with an Undo. */
  removals: number;
  undos: number;
  /** The age of the oldest change handled. */
  maxLagMs: number;
  feedErrors: number;
  /** Pairs that could not be planned or applied. */
  pairErrors: number;
  /** Of those, the ones no retry job holds: the cursor waits for them. */
  held: number;
  breakerTripped: boolean;
}

function emptySummary(mode: FollowSyncMode): FollowSyncSummary {
  return {
    mode,
    changes: 0,
    pairs: 0,
    decisions: {},
    causes: {},
    follows: 0,
    removals: 0,
    undos: 0,
    maxLagMs: 0,
    feedErrors: 0,
    pairErrors: 0,
    held: 0,
    breakerTripped: false,
  };
}

/** The later of two feed cursors: uuid v7 text, which sorts by the time it names. */
const laterCursor = (a: string, b: string): string => (a > b ? a : b);

/** Every change after `after`, paging while the feed says there is more, empty pages included. */
export async function scanFollowChanges(
  after: string,
  maxPages = FOLLOW_SYNC_MAX_PAGES,
  read: typeof readFollowChanges = readFollowChanges,
): Promise<{ changes: FederationFollowChange[]; safeCursor: string; complete: boolean }> {
  const changes: FederationFollowChange[] = [];
  let cursor = after;
  let safeCursor = after;
  for (let page = 0; page < maxPages; page += 1) {
    const response = await read(cursor);
    safeCursor = laterCursor(safeCursor, response.safeCursor);
    changes.push(...response.changes);
    if (!response.hasMore || response.nextCursor === cursor) {
      return { changes, safeCursor, complete: true };
    }
    cursor = response.nextCursor;
  }
  return { changes, safeCursor, complete: false };
}

/** The distinct pairs a set of changes names, in feed order. */
export function pairsOfChanges(changes: readonly FederationFollowChange[]): FederationFollowPair[] {
  const pairs = new Map<string, FederationFollowPair>();
  for (const { followerId, targetId } of changes) {
    pairs.set(followPairKey({ followerId, targetId }), { followerId, targetId });
  }
  return [...pairs.values()];
}

function countChanges(
  summary: FollowSyncSummary,
  changes: readonly FederationFollowChange[],
): void {
  const now = Date.now();
  summary.changes = changes.length;
  for (const change of changes) {
    summary.causes[change.cause] = (summary.causes[change.cause] ?? 0) + 1;
    summary.maxLagMs = Math.max(summary.maxLagMs, now - Date.parse(change.occurredAt));
  }
}

/** The rows a tick's plans remove, each once however many pairs match it. */
function plannedRemovals(plans: readonly FollowPlan[]): { removals: number; undos: number } {
  const rows = new Map<string, boolean>();
  for (const plan of plans) {
    for (const { row, sendUndo } of plan.removals) rows.set(row.id, sendUndo);
  }
  return { removals: rows.size, undos: [...rows.values()].filter(Boolean).length };
}

function countPlans(summary: FollowSyncSummary, plans: readonly FollowPlan[]): void {
  for (const plan of plans) {
    summary.decisions[plan.decision] = (summary.decisions[plan.decision] ?? 0) + 1;
    summary.follows += plan.follows.length;
  }
  Object.assign(summary, plannedRemovals(plans));
}

export class FollowSyncJob {
  private timer: ReturnType<typeof setInterval> | null = null;
  private firstTick: ReturnType<typeof setTimeout> | null = null;
  private inFlight: Promise<unknown> | null = null;
  private stopped = false;
  private breakerPausedUntil = 0;
  /** Change ids already handled that the feed will answer again. */
  private readonly handled = new Set<string>();

  constructor(private readonly mode: () => FollowSyncMode = () => config.federation.followSync) {}

  start(): void {
    if (this.timer || this.mode() === 'off') return;
    this.stopped = false;
    this.timer = setInterval(() => {
      void this.tick();
    }, FOLLOW_SYNC_INTERVAL_MS);
    this.timer.unref?.();
    this.firstTick = setTimeout(() => {
      void this.tick();
    }, FIRST_TICK_DELAY_MS);
    this.firstTick.unref?.();
    logger.info(`${LOG_PREFIX} job started`, { mode: this.mode() });
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.firstTick) {
      clearTimeout(this.firstTick);
      this.firstTick = null;
    }
  }

  /** One single-flight pass. */
  async tick(): Promise<void> {
    if (this.stopped || this.inFlight) return;
    const work = this.runOnce().finally(() => {
      this.inFlight = null;
    });
    this.inFlight = work;
    await work;
  }

  /** One pass of whatever the mode says, and its summary line. Never rejects. */
  async runOnce(): Promise<FollowSyncSummary | null> {
    const mode = this.mode();
    if (mode === 'off') return null;
    if (mode === 'enforce' && Date.now() < this.breakerPausedUntil) return null;
    const summary = emptySummary(mode);
    try {
      if (mode === 'shadow') await this.observe(summary);
      else await this.enforce(summary);
    } catch (error) {
      summary.feedErrors += 1;
      logger.warn(`${LOG_PREFIX} the follow feed could not be read; the cursor did not move`, {
        mode,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    // Shadow reports every tick; enforce reports the ticks that did something.
    if (mode === 'shadow' || summary.changes > 0 || summary.feedErrors > 0) {
      logger.info(`${LOG_PREFIX} tick`, { ...summary });
    }
    return summary;
  }

  /** Shadow: decide each settled change once, write no follow, send nothing. */
  private async observe(summary: FollowSyncSummary): Promise<void> {
    const stored = await readAccountEventCursor(FOLLOW_CHANGES_SHADOW_FEED);
    if (stored === null) {
      const head = await readFollowChanges('head');
      await writeAccountEventCursor(FOLLOW_CHANGES_SHADOW_FEED, head.safeCursor);
      return;
    }
    const scan = await scanFollowChanges(stored);
    // Settled: at or behind the cursor this tick persists, so never read again.
    const settled = scan.changes.filter((change) => change.id <= scan.safeCursor);
    countChanges(summary, settled);
    const pairs = pairsOfChanges(settled);
    summary.pairs = pairs.length;
    if (pairs.length > 0) {
      const states = await readFollowStates(pairs);
      const { plans, failed } = await planFollowPairs([...states.values()], {
        resendStalePending: true,
      });
      countPlans(summary, plans);
      summary.pairErrors = failed.size;
      summary.breakerTripped = summary.removals > FOLLOW_SYNC_MAX_REMOVALS_PER_TICK;
    }
    await writeAccountEventCursor(FOLLOW_CHANGES_SHADOW_FEED, laterCursor(stored, scan.safeCursor));
  }

  /** The enforce cursor, started from the shadow one (else the head) the first time. */
  private async enforceCursor(): Promise<string> {
    const stored = await readAccountEventCursor(FOLLOW_CHANGES_FEED);
    if (stored !== null) return stored;
    const shadow = await readAccountEventCursor(FOLLOW_CHANGES_SHADOW_FEED);
    const watermark = shadow ?? (await readFollowChanges('head')).safeCursor;
    await writeAccountEventCursor(FOLLOW_CHANGES_WATERMARK, watermark);
    await writeAccountEventCursor(FOLLOW_CHANGES_FEED, watermark);
    logger.info(`${LOG_PREFIX} enforce starts at watermark W`, {
      watermarkAt: followCursorTime(watermark).toISOString(),
      from: shadow === null ? 'head' : 'shadow',
    });
    return watermark;
  }

  private async enforce(summary: FollowSyncSummary): Promise<void> {
    const stored = await this.enforceCursor();
    const scan = await scanFollowChanges(stored);
    const fresh = scan.changes.filter((change) => !this.handled.has(change.id));
    countChanges(summary, fresh);
    const pairs = pairsOfChanges(fresh);
    summary.pairs = pairs.length;

    const unqueued = new Set<string>();
    if (pairs.length > 0) {
      // Rejects as one: nothing has been done yet, so the next tick reads again.
      const states = await readFollowStates(pairs);
      const options = { resendStalePending: true };
      const { plans, failed } = await planFollowPairs([...states.values()], options);
      countPlans(summary, plans);

      if (summary.removals > FOLLOW_SYNC_MAX_REMOVALS_PER_TICK) {
        summary.breakerTripped = true;
        this.breakerPausedUntil = Date.now() + FOLLOW_SYNC_BREAKER_PAUSE_MS;
        logger.error(
          `${LOG_PREFIX} circuit breaker: too many removals in one tick; nothing was applied and the cursor is held`,
          {
            removals: summary.removals,
            limit: FOLLOW_SYNC_MAX_REMOVALS_PER_TICK,
            cursorAt: followCursorTime(stored).toISOString(),
          },
        );
        return;
      }

      const unsettled = await settleFollowPlans(plans, {
        ...options,
        keepGoing: () => !this.stopped,
      });
      const failures = new Map([...failed, ...unsettled]);
      summary.pairErrors = failures.size;
      for (const pair of pairs) {
        const key = followPairKey(pair);
        if (!failures.has(key)) continue;
        const reason = failures.get(key);
        logger.warn(`${LOG_PREFIX} a follow did not converge; queueing a retry`, {
          error: reason instanceof Error ? reason.message : String(reason),
        });
        const queued = await enqueueFollowSyncRetry(pair).catch(() => false);
        if (!queued) unqueued.add(key);
      }
      summary.held = unqueued.size;
    }

    for (const change of fresh) {
      if (!unqueued.has(followPairKey(change))) this.handled.add(change.id);
    }
    if (unqueued.size > 0 || this.stopped) return;
    const next = laterCursor(stored, scan.safeCursor);
    if (next !== stored) await writeAccountEventCursor(FOLLOW_CHANGES_FEED, next);
    // The feed answers only what is after the cursor.
    for (const id of this.handled) {
      if (id <= next) this.handled.delete(id);
    }
  }
}

export const followSyncJob = new FollowSyncJob();
