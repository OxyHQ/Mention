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
 * The first enforce tick starts at the shadow cursor, if shadow wrote it within
 * {@link FOLLOW_SYNC_MAX_SHADOW_AGE_MS}, else at the head, and records that point
 * as the WATERMARK: nothing older is applied. `off` leaves both where they are.
 *
 * WHAT MOVES THE ENFORCE CURSOR. Only a tick whose every pair was converged,
 * left alone for a stated reason, or queued for retry (`queue/producers`). The
 * ids already handled are remembered in memory, so the re-read minute is not
 * handled twice; a new leader handles it again, which the state read makes
 * harmless.
 *
 * ## Circuit breaker
 *
 * Removals and Follows are spent from one hourly budget (`budget.ts`). A tick
 * that asks for more than is left applies nothing, holds the cursor, latches the
 * breaker and logs an error: it guards against a wrong `following: false`. The
 * removals are weighed from Oxy's states and the stored rows alone, before any
 * pair is planned, so a pair that cannot be planned counts too and a trip costs
 * Oxy nothing per follower. Shadow keeps the same budget in memory and reports
 * what would have tripped.
 *
 * ## Backing off
 *
 * A tick Oxy throttled (429, 503), or one holding pairs no retry would take, is
 * not tried again after 5 s but after a pause that doubles each time.
 *
 * A change whose transaction commits more than 60 s after it was written can be
 * behind a persisted cursor and never be answered. Only the divergence report
 * (`scripts/reportFollowDivergence.ts`) finds those.
 */

import type { FederationFollowChange, FederationFollowPair } from '@oxy.so/contracts';
import { config, FOLLOW_SYNC_OVERRIDE_CEILING } from '../../../config';
import {
  readAccountEventCursor,
  readAccountEventCursorState,
  writeAccountEventCursor,
} from '../../../db/accountErasures/accountErasureRepository';
import { enqueueFollowSyncRetry } from '../../../queue/producers';
import { logger } from '../../../utils/logger';
import {
  admitFollowTick,
  assessDemand,
  couldAdmitFollowTick,
  type DemandAssessment,
  emptyLedger,
  type FollowDemand,
  FOLLOW_SYNC_MAX_FOLLOWS,
  FOLLOW_SYNC_MAX_REMOVALS,
  isFollowBreakerLatched,
  isFollowBreakerPaused,
  overrideValue,
  spendDemand,
  type TickAdmission,
} from './budget';
import {
  followDemandOf,
  planFollowPairs,
  removalDemandOf,
  settleFollowPlans,
  type FollowDecision,
  type FollowPlan,
  type PlannedPairs,
} from './converge';
import {
  followSyncReasonCounts,
  isOxyThrottled,
  oxyRetryAfterMs,
  type ReasonCount,
} from './errors';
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
/** The first pause after a throttled or held tick; each further one doubles it. */
export const FOLLOW_SYNC_THROTTLE_PAUSE_MS = 30_000;
export const FOLLOW_SYNC_THROTTLE_MAX_PAUSE_MS = 5 * 60_000;
/** How recently shadow must have written its cursor for enforce to start from it. */
export const FOLLOW_SYNC_MAX_SHADOW_AGE_MS = 60 * 60_000;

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
  /** Why, commonest first. */
  pairErrorReasons: ReasonCount[];
  /** Of those, the ones no retry job holds: the cursor waits for them. */
  held: number;
  /** What the hour's budget held before this tick. */
  removalsInWindow: number;
  followsInWindow: number;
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
    pairErrorReasons: [],
    held: 0,
    removalsInWindow: 0,
    followsInWindow: 0,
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

function countWindow(summary: FollowSyncSummary, assessment: DemandAssessment): void {
  summary.removalsInWindow = assessment.removalsInWindow;
  summary.followsInWindow = assessment.followsInWindow;
}

/** An override that would let this tick through, with room for what arrives meanwhile. */
function suggestedOverride(cursor: string, admission: DemandAssessment): string {
  const room = (asked: number, limit: number) =>
    Math.min(Math.ceil(Math.max(asked, limit) / 1_000) * 1_000, FOLLOW_SYNC_OVERRIDE_CEILING);
  return overrideValue({
    heldAtMs: followCursorTime(cursor).getTime(),
    maxRemovals: room(admission.newRemovals, FOLLOW_SYNC_MAX_REMOVALS),
    maxFollows: room(admission.newFollows, FOLLOW_SYNC_MAX_FOLLOWS),
  });
}

function logTrip(cursor: string, admission: Extract<TickAdmission, { admitted: false }>): void {
  logger.error(
    `${LOG_PREFIX} circuit breaker: this tick asks for more than the hour's budget has left; nothing was applied, retries wait and the cursor is held. Check Oxy's answers. To let this held tick through, set the repository variable FEDERATION_FOLLOW_SYNC_OVERRIDE to the value of "override" and redeploy the backend configuration`,
    {
      removals: admission.newRemovals,
      removalsInWindow: admission.removalsInWindow,
      removalLimit: FOLLOW_SYNC_MAX_REMOVALS,
      // Zero when the removals alone tripped it: no Follow was planned.
      follows: admission.newFollows,
      followsInWindow: admission.followsInWindow,
      followLimit: FOLLOW_SYNC_MAX_FOLLOWS,
      cursorAt: followCursorTime(cursor).toISOString(),
      trips: admission.latch.trips,
      nextLookAt: new Date(admission.latch.retryAt).toISOString(),
      override: suggestedOverride(cursor, admission),
    },
  );
}

export class FollowSyncJob {
  private timer: ReturnType<typeof setInterval> | null = null;
  private firstTick: ReturnType<typeof setTimeout> | null = null;
  private inFlight: Promise<unknown> | null = null;
  private stopped = false;
  private pausedUntil = 0;
  /** Throttled or held ticks in a row. */
  private troubled = 0;
  /** Change ids already handled that the feed will answer again. */
  private readonly handled = new Set<string>();
  /** What enforce would have spent, while only observing. */
  private readonly shadowBudget = emptyLedger();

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

  /**
   * One pass of whatever the mode says, and its summary line. Never rejects.
   * `null` when nothing was looked at: off, backing off, or a latched breaker not
   * yet due.
   */
  async runOnce(): Promise<FollowSyncSummary | null> {
    const mode = this.mode();
    if (mode === 'off' || Date.now() < this.pausedUntil) return null;
    const summary = emptySummary(mode);
    const troubled = this.troubled;
    try {
      if (mode === 'shadow') await this.observe(summary);
      else if (!(await this.enforce(summary))) return null;
      // A tick that found nothing wrong ends the run of troubled ones.
      if (this.troubled === troubled) this.troubled = 0;
    } catch (error) {
      summary.feedErrors += 1;
      if (isOxyThrottled(error)) this.backOff(oxyRetryAfterMs(error));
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

  private backOff(askedMs = 0): void {
    const now = Date.now();
    // Once per tick: a second reason in the same tick only lengthens the pause.
    if (now < this.pausedUntil) {
      this.pausedUntil = Math.max(this.pausedUntil, now + askedMs);
      return;
    }
    const pause = Math.min(
      FOLLOW_SYNC_THROTTLE_PAUSE_MS * 2 ** this.troubled,
      FOLLOW_SYNC_THROTTLE_MAX_PAUSE_MS,
    );
    this.troubled += 1;
    this.pausedUntil = now + Math.max(pause, askedMs);
  }

  /** Name why pairs failed, and back off when Oxy was throttling. */
  private countFailures(summary: FollowSyncSummary, failures: ReadonlyMap<string, unknown>): void {
    summary.pairErrors = failures.size;
    summary.pairErrorReasons = followSyncReasonCounts(failures.values());
    const throttled = [...failures.values()].find(isOxyThrottled);
    if (throttled !== undefined) this.backOff(oxyRetryAfterMs(throttled));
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
      const states = [...(await readFollowStates(pairs)).values()];
      const removals = await removalDemandOf(states);
      const { plans, failed } = await planFollowPairs(states, { resendStalePending: true });
      countPlans(summary, plans);
      this.countFailures(summary, failed);
      const demand = { removals, follows: followDemandOf(plans).follows };
      const assessment = assessDemand(this.shadowBudget, demand);
      countWindow(summary, assessment);
      summary.breakerTripped = !assessment.fits;
      if (assessment.fits) spendDemand(this.shadowBudget, demand);
    }
    await writeAccountEventCursor(FOLLOW_CHANGES_SHADOW_FEED, laterCursor(stored, scan.safeCursor));
  }

  /** The enforce cursor, started from a fresh shadow one (else the head) the first time. */
  private async enforceCursor(): Promise<string> {
    const stored = await readAccountEventCursor(FOLLOW_CHANGES_FEED);
    if (stored !== null) return stored;
    const shadow = await readAccountEventCursorState(FOLLOW_CHANGES_SHADOW_FEED);
    const fresh =
      shadow !== null && Date.now() - shadow.updatedAt.getTime() <= FOLLOW_SYNC_MAX_SHADOW_AGE_MS;
    const watermark = fresh ? shadow.cursor : (await readFollowChanges('head')).safeCursor;
    await writeAccountEventCursor(FOLLOW_CHANGES_WATERMARK, watermark);
    await writeAccountEventCursor(FOLLOW_CHANGES_FEED, watermark);
    logger.info(`${LOG_PREFIX} enforce starts at watermark W`, {
      watermarkAt: followCursorTime(watermark).toISOString(),
      from: fresh ? 'shadow' : 'head',
      ...(fresh ? {} : { reason: shadow ? 'shadow_cursor_stale' : 'no_shadow_cursor' }),
      ...(shadow ? { shadowReadAt: shadow.updatedAt.toISOString() } : {}),
    });
    return watermark;
  }

  /** @returns `false` when the latched breaker is not yet due: nothing was looked at. */
  private async enforce(summary: FollowSyncSummary): Promise<boolean> {
    const stored = await this.enforceCursor();
    const override = config.federation.followSyncOverride;
    if (await isFollowBreakerPaused(stored, override)) return false;
    const scan = await scanFollowChanges(stored);
    const fresh = scan.changes.filter((change) => !this.handled.has(change.id));
    countChanges(summary, fresh);
    const pairs = pairsOfChanges(fresh);
    summary.pairs = pairs.length;

    const unqueued = new Set<string>();
    // A latch with nothing left to weigh has to be opened too: retries wait on it.
    if (pairs.length > 0 || (await isFollowBreakerLatched())) {
      // Rejects as one: nothing has been done yet, so the next tick reads again.
      const states = pairs.length > 0 ? [...(await readFollowStates(pairs)).values()] : [];
      const options = { resendStalePending: true };
      const removals = await removalDemandOf(states);
      // Removals over the budget trip it before any follower is asked about.
      const plannable = await couldAdmitFollowTick(stored, { removals, follows: [] }, override);
      const planned: PlannedPairs = plannable
        ? await planFollowPairs(states, options)
        : { plans: [], failed: new Map() };
      countPlans(summary, planned.plans);

      const demand: FollowDemand = { removals, follows: followDemandOf(planned.plans).follows };
      const admission = await admitFollowTick(stored, demand, override);
      countWindow(summary, admission);
      if (!admission.admitted) {
        summary.breakerTripped = true;
        summary.removals = removals.length;
        this.countFailures(summary, planned.failed);
        logTrip(stored, admission);
        return true;
      }
      // Room appeared between the two looks: the next tick plans it.
      if (!plannable) return true;
      if (admission.via === 'override') {
        logger.warn(`${LOG_PREFIX} the operator override admitted a held tick`, {
          removals: admission.newRemovals,
          follows: admission.newFollows,
          cursorAt: followCursorTime(stored).toISOString(),
        });
      }

      const unsettled = await settleFollowPlans(planned.plans, {
        ...options,
        keepGoing: () => !this.stopped,
      });
      const failures = new Map([...planned.failed, ...unsettled]);
      this.countFailures(summary, failures);
      if (failures.size > 0) {
        logger.warn(`${LOG_PREFIX} follows did not converge; queueing retries`, {
          pairs: failures.size,
          reasons: summary.pairErrorReasons,
        });
      }
      for (const pair of pairs) {
        const key = followPairKey(pair);
        if (!failures.has(key)) continue;
        const queued = await enqueueFollowSyncRetry(pair).catch(() => false);
        if (!queued) unqueued.add(key);
      }
      summary.held = unqueued.size;
      if (unqueued.size > 0) this.backOff();
    }

    for (const change of fresh) {
      if (!unqueued.has(followPairKey(change))) this.handled.add(change.id);
    }
    if (unqueued.size > 0 || this.stopped) return true;
    const next = laterCursor(stored, scan.safeCursor);
    if (next !== stored) await writeAccountEventCursor(FOLLOW_CHANGES_FEED, next);
    // The feed answers only what is after the cursor.
    for (const id of this.handled) {
      if (id <= next) this.handled.delete(id);
    }
    return true;
  }
}

export const followSyncJob = new FollowSyncJob();
