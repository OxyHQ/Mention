/**
 * How much the follow sync may do in an hour, whoever does it: the leader's
 * tick, its repeat rounds and the retry jobs spend one rolling-window budget of
 * rows removed and Follows sent. It guards against a wrong answer from Oxy: an
 * Undo cannot be taken back.
 *
 * Each row and each Follow is spent under its own key, so the same one asked
 * again inside the window (a repeat round, a retry of a pair the tick already
 * counted) costs nothing.
 *
 * ## The breaker
 *
 * A tick whose demand does not fit applies nothing and LATCHES on the cursor it
 * holds: while latched nothing is applied, retries included, and the tick is
 * judged again only after a pause that doubles each time, up to an hour. It
 * opens when the demand fits again (the window moved on, or Oxy answers
 * differently), or when an operator names that held cursor and how much it may
 * take (`FEDERATION_FOLLOW_SYNC_OVERRIDE`). What an override admits is not
 * counted against the window.
 *
 * The state is one row of `oxy_account_event_cursors`
 * ({@link FOLLOW_SYNC_BUDGET_FEED}), taken with a row lock, because the leader
 * and the workers of every task share it. It holds hashes, never ids.
 */

import { createHash } from 'node:crypto';
import type { FollowSyncOverride } from '../../../config';
import {
  readAccountEventCursor,
  updateAccountEventCursor,
} from '../../../db/accountErasures/accountErasureRepository';
import { followCursorTime } from './feed';

export const FOLLOW_SYNC_BUDGET_FEED = 'follow-changes:budget';
export const FOLLOW_SYNC_BUDGET_WINDOW_MS = 60 * 60 * 1000;
/** Rows removed inside one window. */
export const FOLLOW_SYNC_MAX_REMOVALS = 1_000;
/** Follows sent inside one window. */
export const FOLLOW_SYNC_MAX_FOLLOWS = 2_000;
/** The first pause of a latched breaker; each further trip doubles it. */
export const FOLLOW_SYNC_BREAKER_PAUSE_MS = 60_000;
export const FOLLOW_SYNC_BREAKER_MAX_PAUSE_MS = 60 * 60 * 1000;
/** How long a retry refused by the budget waits. */
export const FOLLOW_SYNC_BUDGET_WAIT_MS = 5 * 60 * 1000;

/** What applying something would spend: one key per row to remove and per Follow to send. */
export interface FollowDemand {
  removals: readonly string[];
  follows: readonly string[];
}

interface Spent {
  at: number;
  /** Admitted by an operator override: known, and not counted. */
  approved?: true;
}

export interface BreakerLatch {
  /** The held cursor. */
  cursor: string;
  trips: number;
  /** When the held tick is judged again. */
  retryAt: number;
  /** The override in force when it was last judged: a new one is judged at once. */
  override: string | null;
}

export interface FollowLedger {
  removals: Record<string, Spent>;
  follows: Record<string, Spent>;
  latch: BreakerLatch | null;
}

export interface DemandAssessment {
  fits: boolean;
  /** Of the demand, what the window does not already hold. */
  newRemovals: number;
  newFollows: number;
  /** What the window holds before this demand. */
  removalsInWindow: number;
  followsInWindow: number;
}

export function emptyLedger(): FollowLedger {
  return { removals: {}, follows: {}, latch: null };
}

const hashed = (keys: readonly string[]): string[] => [
  ...new Set(keys.map((key) => createHash('sha256').update(key).digest('hex').slice(0, 16))),
];

const counted = (spent: Record<string, Spent>): number =>
  Object.values(spent).filter((entry) => !entry.approved).length;

function prune(ledger: FollowLedger, now: number): void {
  for (const spent of [ledger.removals, ledger.follows]) {
    for (const [key, entry] of Object.entries(spent)) {
      if (now - entry.at >= FOLLOW_SYNC_BUDGET_WINDOW_MS) delete spent[key];
    }
  }
}

/** Whether `demand` fits the window as it stands. Changes only expired entries. */
export function assessDemand(
  ledger: FollowLedger,
  demand: FollowDemand,
  now = Date.now(),
): DemandAssessment {
  prune(ledger, now);
  const newRemovals = hashed(demand.removals).filter((key) => !ledger.removals[key]).length;
  const newFollows = hashed(demand.follows).filter((key) => !ledger.follows[key]).length;
  const removalsInWindow = counted(ledger.removals);
  const followsInWindow = counted(ledger.follows);
  const within = (added: number, held: number, limit: number) =>
    added === 0 || held + added <= limit;
  return {
    fits:
      within(newRemovals, removalsInWindow, FOLLOW_SYNC_MAX_REMOVALS) &&
      within(newFollows, followsInWindow, FOLLOW_SYNC_MAX_FOLLOWS),
    newRemovals,
    newFollows,
    removalsInWindow,
    followsInWindow,
  };
}

/** Record `demand` in the window. A key already there keeps its first entry. */
export function spendDemand(
  ledger: FollowLedger,
  demand: FollowDemand,
  options: { approved?: boolean; now?: number } = {},
): void {
  const entry: Spent = {
    at: options.now ?? Date.now(),
    ...(options.approved ? { approved: true as const } : {}),
  };
  for (const key of hashed(demand.removals)) ledger.removals[key] ??= entry;
  for (const key of hashed(demand.follows)) ledger.follows[key] ??= entry;
}

/** The override as the operator writes it. */
export function overrideValue(override: FollowSyncOverride): string {
  return `${override.heldAtMs}-${override.maxRemovals}-${override.maxFollows}`;
}

/** Whether `override` names this held cursor and allows this much. */
function overrideAdmits(
  override: FollowSyncOverride | undefined,
  cursor: string,
  assessment: DemandAssessment,
): boolean {
  return (
    override !== undefined &&
    followCursorTime(cursor).getTime() === override.heldAtMs &&
    assessment.newRemovals <= override.maxRemovals &&
    assessment.newFollows <= override.maxFollows
  );
}

function parseLedger(stored: string | null): FollowLedger {
  return stored === null ? emptyLedger() : { ...emptyLedger(), ...JSON.parse(stored) };
}

async function readLedger(): Promise<FollowLedger> {
  return parseLedger(await readAccountEventCursor(FOLLOW_SYNC_BUDGET_FEED));
}

function updateLedger<T>(update: (ledger: FollowLedger) => T): Promise<T> {
  return updateAccountEventCursor(
    FOLLOW_SYNC_BUDGET_FEED,
    JSON.stringify(emptyLedger()),
    (stored) => {
      const ledger = parseLedger(stored);
      const result = update(ledger);
      return { cursor: JSON.stringify(ledger), result };
    },
  );
}

/**
 * Whether the breaker is latched on `cursor` and not yet due to be judged again,
 * so that nothing, not even Oxy, is worth asking.
 */
export async function isFollowBreakerPaused(
  cursor: string,
  override: FollowSyncOverride | undefined,
  now = Date.now(),
): Promise<boolean> {
  const { latch } = await readLedger();
  return (
    latch !== null &&
    latch.cursor === cursor &&
    now < latch.retryAt &&
    latch.override === (override ? overrideValue(override) : null)
  );
}

/** Whether the tick holding `cursor` could be admitted with this demand. Writes nothing. */
export async function couldAdmitFollowTick(
  cursor: string,
  demand: FollowDemand,
  override: FollowSyncOverride | undefined,
): Promise<boolean> {
  const assessment = assessDemand(await readLedger(), demand);
  return assessment.fits || overrideAdmits(override, cursor, assessment);
}

export type TickAdmission = DemandAssessment &
  ({ admitted: true; via: 'budget' | 'override' } | { admitted: false; latch: BreakerLatch });

/**
 * Spend what the tick holding `cursor` demands and open the breaker, or latch it.
 */
export async function admitFollowTick(
  cursor: string,
  demand: FollowDemand,
  override: FollowSyncOverride | undefined,
): Promise<TickAdmission> {
  return updateLedger((ledger): TickAdmission => {
    const now = Date.now();
    const assessment = assessDemand(ledger, demand, now);
    const approved = !assessment.fits && overrideAdmits(override, cursor, assessment);
    if (assessment.fits || approved) {
      spendDemand(ledger, demand, { approved, now });
      ledger.latch = null;
      return { ...assessment, admitted: true, via: approved ? 'override' : 'budget' };
    }
    const trips = ledger.latch?.cursor === cursor ? ledger.latch.trips + 1 : 1;
    const pause = Math.min(
      FOLLOW_SYNC_BREAKER_PAUSE_MS * 2 ** (trips - 1),
      FOLLOW_SYNC_BREAKER_MAX_PAUSE_MS,
    );
    ledger.latch = {
      cursor,
      trips,
      retryAt: now + pause,
      override: override ? overrideValue(override) : null,
    };
    return { ...assessment, admitted: false, latch: ledger.latch };
  });
}

export async function isFollowBreakerLatched(): Promise<boolean> {
  return (await readLedger()).latch !== null;
}

/**
 * Spend `demand`, all of it or nothing, before it is applied.
 *
 * @returns `false`, spending nothing, when the breaker is latched or the window
 *   has no room: ask again after {@link FOLLOW_SYNC_BUDGET_WAIT_MS}.
 */
export async function reserveFollowBudget(demand: FollowDemand): Promise<boolean> {
  return updateLedger((ledger) => {
    const now = Date.now();
    if (ledger.latch || !assessDemand(ledger, demand, now).fits) return false;
    spendDemand(ledger, demand, { now });
    return true;
  });
}
