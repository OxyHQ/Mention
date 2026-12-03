/**
 * One-shot, READ ONLY: count where Mention's transport follows
 * (`federated_follows`) and Oxy's follow graph disagree (Oxy ADR 0069).
 *
 * It compares what IS TRUE on both sides, independently of the follow feed, so it
 * finds what the feed can never answer (a change that committed more than 60 s
 * after it was written, an identity merge that moved edges, a follow from before
 * enforce):
 *
 *  - A: a `pending` or `accepted` outbound row with no Oxy edge (a missed
 *    unfollow, OR a connector or old-app follow that never made an edge: the two
 *    look the same);
 *  - B: an Oxy edge with no row (a list follow never bridged, sharing off, a skip);
 *  - C: a `rejected` row beside an edge.
 *
 * Each class is counted by network, status, age and before or after the enforce
 * watermark W (the row's creation, or the edge's for B). Rows whose actor is
 * linked to no Oxy account and matches no edge cannot be compared and are counted
 * as `unlinked`.
 *
 * `--since <cursor|watermark>` (or `SINCE`) also re-reads the feed from there and
 * counts what each changed pair is still owed: after 24 hours of enforce,
 * `--since watermark` shows no pending action beyond the listed skip reasons.
 *
 * It writes nothing: no row, no cursor, nothing sent. Only counts and reasons are
 * logged. Every question it asks Oxy, the followers' included, goes through one
 * pace, and one Oxy refuses or fails is asked again. It
 * has to run as Mention's backend task, the only identity Oxy's feed answers
 * (`.github/workflows/run-follow-divergence-report.yml`).
 *
 *   bun packages/backend/dist/src/scripts/reportFollowDivergence.js [--since watermark]
 */

import {
  FEDERATION_FOLLOW_STATES_MAX_PAIRS,
  type FederationFollowPair,
  type FederationFollowState,
} from '@oxy.so/contracts';
import { getErrorStatus } from '@oxy.so/core';
import { and, asc, eq, gt } from 'drizzle-orm';
import { readAccountEventCursor } from '../db/accountErasures/accountErasureRepository';
import { findOutboundFollowsOfTarget } from '../db/federation/followRepository';
import { connectPostgres, getDb } from '../db/postgres';
import { federatedActors, federatedFollows } from '../db/schema/federation';
import { createFollowerReader, planFollowPairs } from '../services/federation/followSync/converge';
import { followSyncReasonCounts, type ReasonCount } from '../services/federation/followSync/errors';
import {
  followCursorTime,
  followPairKey,
  readFollowChanges,
  readFollowEdges,
  readFollowStates,
} from '../services/federation/followSync/feed';
import {
  FOLLOW_CHANGES_WATERMARK,
  pairsOfChanges,
  scanFollowChanges,
} from '../services/federation/followSync/FollowSyncJob';
import { logger } from '../utils/logger';
import { sleep as realSleep } from '../utils/sleep';
import { closeAdminScriptResources } from './lib/adminScriptLifecycle';

const SCRIPT_NAME = 'reportFollowDivergence';
/** Rows read per page. */
const ROW_PAGE = 500;
/**
 * The gap between two questions to Oxy: it allows 600 a minute for the whole
 * application, which the running job shares.
 */
const REQUEST_GAP_MS = 250;
const REQUEST_ATTEMPTS = 5;
const REQUEST_RETRY_MS = 20_000;
/** A bound on the `--since` walk, far above any real backlog. */
const SINCE_MAX_PAGES = 100_000;

const DAY_MS = 24 * 60 * 60 * 1000;
const AGE_BUCKETS: ReadonlyArray<[label: string, underDays: number]> = [
  ['under_1d', 1],
  ['1d_to_7d', 7],
  ['7d_to_30d', 30],
  ['30d_to_90d', 90],
];

type Counts = Record<string, number>;

export interface DivergenceClass {
  total: number;
  byNetwork: Counts;
  byStatus: Counts;
  byAge: Counts;
  /** `before_w`, `after_w`, or `no_watermark`. */
  byWatermark: Counts;
}

export interface FollowDivergenceReport {
  /** When enforce started (W), once it has. */
  watermarkAt: string | null;
  edges: number;
  rows: number;
  A: DivergenceClass;
  B: DivergenceClass;
  C: DivergenceClass;
  /** Rows that cannot be compared: no Oxy account is linked to their actor. */
  unlinked: number;
  /** Edges of a follow still held on the account a verified Move left. */
  movedEdges: number;
  since?: {
    /** The instant of the cursor the feed was re-read from. */
    fromAt: string;
    changes: number;
    pairs: number;
    /** Pairs by what they are owed now. */
    decisions: Counts;
    /** `would_follow` plus `would_unfollow`. */
    pending: number;
    pairErrors: number;
    /** Why, commonest first. */
    pairErrorReasons: ReasonCount[];
  };
}

export interface ReportOptions {
  /** A feed cursor, or `watermark` for W. */
  since?: string;
  /** The gap between two questions to Oxy. */
  requestGapMs?: number;
  /** The wait before one Oxy refused or failed is asked again. */
  requestRetryMs?: number;
  /** The clock the questions are spaced by; `Date.now` by default (tests pass their own). */
  now?: () => number;
  /** How the pacing waits; a timer by default (tests pass their own). */
  sleep?: (ms: number) => Promise<void>;
}

const emptyClass = (): DivergenceClass => ({
  total: 0,
  byNetwork: {},
  byStatus: {},
  byAge: {},
  byWatermark: {},
});

const bump = (counts: Counts, key: string): void => {
  counts[key] = (counts[key] ?? 0) + 1;
};

function ageBucket(at: Date, now: number): string {
  const days = (now - at.getTime()) / DAY_MS;
  return AGE_BUCKETS.find(([, under]) => days < under)?.[0] ?? '90d_or_more';
}

/**
 * Every question to Oxy, spaced out however many callers ask at once, and asked
 * again when Oxy refuses or fails.
 */
function pacedReader(
  gapMs: number,
  retryMs: number,
  now: () => number = Date.now,
  sleep: (ms: number) => Promise<void> = realSleep,
) {
  let next = 0;
  return async <T>(read: () => Promise<T>): Promise<T> => {
    for (let attempt = 1; ; attempt += 1) {
      // The slot is taken before waiting, so two callers never share one.
      const at = Math.max(now(), next);
      next = at + gapMs;
      const wait = at - now();
      if (wait > 0) await sleep(wait);
      try {
        return await read();
      } catch (error) {
        const status = getErrorStatus(error);
        const transient = status === 429 || (status !== undefined && status >= 500);
        if (!transient || attempt >= REQUEST_ATTEMPTS) throw error;
        next = Math.max(next, now() + retryMs);
      }
    }
  };
}

type Paced = ReturnType<typeof pacedReader>;

async function pacedStates(
  paced: Paced,
  pairs: readonly FederationFollowPair[],
): Promise<FederationFollowState[]> {
  const states: FederationFollowState[] = [];
  for (let from = 0; from < pairs.length; from += FEDERATION_FOLLOW_STATES_MAX_PAIRS) {
    const asked = pairs.slice(from, from + FEDERATION_FOLLOW_STATES_MAX_PAIRS);
    const answered = await paced(() => readFollowStates(asked));
    for (const pair of asked) {
      const state = answered.get(followPairKey(pair));
      if (state) states.push(state);
    }
  }
  return states;
}

interface Tally {
  report: FollowDivergenceReport;
  count(into: DivergenceClass, found: { network: string; status: string; at: Date }): void;
}

function createTally(watermark: string | null): Tally {
  const now = Date.now();
  const since = watermark === null ? null : followCursorTime(watermark);
  return {
    report: {
      watermarkAt: since?.toISOString() ?? null,
      edges: 0,
      rows: 0,
      A: emptyClass(),
      B: emptyClass(),
      C: emptyClass(),
      unlinked: 0,
      movedEdges: 0,
    },
    count(into, found) {
      into.total += 1;
      bump(into.byNetwork, found.network);
      bump(into.byStatus, found.status);
      bump(into.byAge, ageBucket(found.at, now));
      bump(
        into.byWatermark,
        since === null ? 'no_watermark' : found.at < since ? 'before_w' : 'after_w',
      );
    },
  };
}

/** The network of the actor an edge without a row would be followed through. */
function edgeNetwork(state: FederationFollowState): string {
  const primary = state.target.actors.find(
    (actor) => actor.actorUri === state.target.primaryActorUri,
  );
  return primary?.protocol ?? 'unknown';
}

/** Walk every Oxy edge: classes B and C, and which rows an edge accounts for. */
async function compareEdges(paced: Paced, tally: Tally, accounted: Set<string>): Promise<void> {
  const { report } = tally;
  const seen = new Set<string>();
  let after: string | undefined;
  do {
    const page = await paced(() => readFollowEdges(after));
    report.edges += page.edges.length;
    const edges = new Map(
      page.edges
        .filter((edge) => !seen.has(followPairKey(edge)))
        .map((edge) => [followPairKey(edge), edge]),
    );
    for (const key of edges.keys()) seen.add(key);

    for (const state of await pacedStates(paced, [...edges.values()])) {
      if (state.follower.federated) continue;
      const rows = await findOutboundFollowsOfTarget(state.followerId, {
        actorUris: state.target.actors.map((actor) => actor.actorUri),
        oxyUserIds: state.target.userIds,
      });
      // Gone since the walk read it: the row walk judges these.
      if (!state.following) continue;
      for (const row of rows) accounted.add(row.id);
      if (state.target.kind === 'moved') {
        report.movedEdges += 1;
        continue;
      }
      if (rows.length === 0) {
        const edge = edges.get(followPairKey(state));
        tally.count(report.B, {
          network: edgeNetwork(state),
          status: 'none',
          at: new Date(edge?.createdAt ?? Date.now()),
        });
      } else if (rows.every((row) => row.status === 'rejected')) {
        for (const row of rows) {
          tally.count(report.C, { network: row.network, status: row.status, at: row.createdAt });
        }
      }
    }
    after = page.nextCursor ?? undefined;
  } while (after !== undefined);
}

/** Walk every outbound row no edge accounted for: class A, late C, and `unlinked`. */
async function compareRows(paced: Paced, tally: Tally, accounted: Set<string>): Promise<void> {
  const { report } = tally;
  let after = '';
  for (;;) {
    const rows = await getDb()
      .select({
        id: federatedFollows.id,
        localUserId: federatedFollows.localUserId,
        status: federatedFollows.status,
        network: federatedFollows.network,
        createdAt: federatedFollows.createdAt,
        oxyUserId: federatedActors.oxyUserId,
      })
      .from(federatedFollows)
      .leftJoin(federatedActors, eq(federatedActors.uri, federatedFollows.remoteActorUri))
      .where(and(eq(federatedFollows.direction, 'outbound'), gt(federatedFollows.id, after)))
      .orderBy(asc(federatedFollows.id))
      .limit(ROW_PAGE);
    if (rows.length === 0) return;
    after = rows[rows.length - 1].id;
    report.rows += rows.length;

    const open = rows.filter((row) => !accounted.has(row.id));
    const linked = open.flatMap((row) =>
      row.oxyUserId
        ? [{ ...row, pair: { followerId: row.localUserId, targetId: row.oxyUserId } }]
        : [],
    );
    report.unlinked += open.length - linked.length;
    const pairs = new Map(linked.map((row) => [followPairKey(row.pair), row.pair]));
    const states = new Map(
      (await pacedStates(paced, [...pairs.values()])).map((state) => [followPairKey(state), state]),
    );

    for (const row of linked) {
      const state = states.get(followPairKey(row.pair));
      if (!state || state.follower.federated) continue;
      const found = { network: row.network, status: row.status, at: row.createdAt };
      if (state.following) {
        if (row.status === 'rejected' && state.target.kind === 'remote') {
          tally.count(report.C, found);
        }
      } else if (row.status !== 'rejected') {
        tally.count(report.A, found);
      }
    }
  }
}

/** Re-read the feed from `cursor` and count what each changed pair is owed now. */
async function comparePending(
  paced: Paced,
  cursor: string,
): Promise<NonNullable<FollowDivergenceReport['since']>> {
  const scan = await scanFollowChanges(cursor, SINCE_MAX_PAGES, (after) =>
    paced(() => readFollowChanges(after)),
  );
  if (!scan.complete) throw new Error('The follow feed is longer than this report reads');
  const pairs = pairsOfChanges(scan.changes);
  const result = {
    fromAt: followCursorTime(cursor).toISOString(),
    changes: scan.changes.length,
    pairs: pairs.length,
    decisions: {} as Counts,
    pending: 0,
    pairErrors: 0,
    pairErrorReasons: [] as ReasonCount[],
  };
  const followers = createFollowerReader(paced);
  const failures: unknown[] = [];
  for (let from = 0; from < pairs.length; from += FEDERATION_FOLLOW_STATES_MAX_PAIRS) {
    const states = await pacedStates(
      paced,
      pairs.slice(from, from + FEDERATION_FOLLOW_STATES_MAX_PAIRS),
    );
    // A follow still unanswered is not owed again by a re-read.
    const { plans, failed } = await planFollowPairs(
      states,
      { resendStalePending: false, readOnly: true },
      followers,
    );
    result.pairErrors += failed.size;
    failures.push(...failed.values());
    for (const plan of plans) {
      bump(result.decisions, plan.decision);
      if (plan.decision === 'would_follow' || plan.decision === 'would_unfollow') {
        result.pending += 1;
      }
    }
  }
  result.pairErrorReasons = followSyncReasonCounts(failures);
  return result;
}

export async function reportFollowDivergence(
  options: ReportOptions = {},
): Promise<FollowDivergenceReport> {
  const paced = pacedReader(
    options.requestGapMs ?? REQUEST_GAP_MS,
    options.requestRetryMs ?? REQUEST_RETRY_MS,
    options.now,
    options.sleep,
  );
  const watermark = await readAccountEventCursor(FOLLOW_CHANGES_WATERMARK);
  const since = options.since === 'watermark' ? watermark : options.since;
  if (options.since !== undefined && !since) {
    throw new Error('No enforce watermark is recorded yet; pass a feed cursor');
  }

  const tally = createTally(watermark);
  const accounted = new Set<string>();
  await compareEdges(paced, tally, accounted);
  await compareRows(paced, tally, accounted);
  if (since) tally.report.since = await comparePending(paced, since);

  logger.info(`[${SCRIPT_NAME}] complete`, { ...tally.report });
  return tally.report;
}

/** `--since <value>`, else `SINCE`; empty is not asked. */
export function sinceArgument(
  argv: readonly string[],
  environment: Record<string, string | undefined>,
): string | undefined {
  const flag = argv.indexOf('--since');
  const value = flag >= 0 ? argv[flag + 1] : environment.SINCE;
  if (flag >= 0 && !value) throw new Error('--since needs a feed cursor or "watermark"');
  if (!value) return undefined;
  if (value !== 'watermark' && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)) {
    throw new Error('--since takes a feed cursor or "watermark"');
  }
  return value;
}

async function main(): Promise<void> {
  const since = sinceArgument(process.argv.slice(2), process.env);
  await connectPostgres();
  const report = await reportFollowDivergence({ since });
  // A pair that could not be judged leaves the count of pending actions short.
  process.exitCode = report.since && report.since.pairErrors > 0 ? 1 : 0;
}

if (require.main === module) {
  main()
    .then(async () => {
      await closeAdminScriptResources();
      process.exit(process.exitCode ?? 0);
    })
    .catch(async (error) => {
      logger.error(`[${SCRIPT_NAME}] failed`, {
        reason: error instanceof Error ? error.message : 'unknown',
      });
      await closeAdminScriptResources().catch(() => undefined);
      process.exit(1);
    });
}
