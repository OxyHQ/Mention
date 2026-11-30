/**
 * ONE RETENTION RUN over imported federated posts: walk each deadline's posts in
 * import order, decide each batch (`./policy.ts` states the rules) and delete
 * what nothing keeps (`./removal.ts`).
 *
 * The walk is a range scan of the primary key (`./policy.ts`, the id space), so
 * it needs no index of its own and reads no post outside a deadline's range. The
 * two deadlines take turns, batch by batch. Each keeps its own cursor in
 * `admin_script_cursors`, moved after every batch: a run that stops resumes there,
 * and the standard deadline starts over once it has walked its whole range.
 *
 * A batch that fails (a statement or lock timeout, a lost connection, Oxy not
 * answering) is retried smaller after a rest; one post that still fails is left
 * behind, kept. Too many failures or slow batches in a row stop the run.
 */

import { sqlStateOf } from '@oxy.so/db';
import { sql } from 'drizzle-orm';
import { invalidateMany } from '../../posts/postDetailCache';
import { DeletionPreflightError } from '../../../scripts/lib/adminDeletionPreflight';
import {
  clearAdminScriptCursor,
  readAdminScriptCursor,
  recordAdminScriptCursor,
} from '../../../scripts/lib/adminScriptCursor';
import { logger } from '../../../utils/logger';
import type { lookupOxyUsers } from '../../../utils/oxyUserLookup';
import { withStatementTimeout } from '../../../utils/withStatementTimeout';
import { type AccountReader, createAccountReader, RetentionAccountsUnknownError } from './accounts';
import { type ConversationReader, createConversationReader } from './conversation';
import { loadFacts, type PostFacts } from './facts';
import { type RetentionGate, RetentionStoppedError, type RetentionStopReason } from './gate';
import { RETENTION_LIMITS } from './limits';
import { addNightScanned, nightDeleted, nightKey, RETENTION_SCRIPT_NAME } from './night';
import {
  daysBefore,
  DEFAULT_NIGHTLY_DELETES,
  ID_SEGMENTS,
  type IdSegment,
  idFloor,
  importedAt,
  type LaneRules,
  laneRules,
  MAX_NIGHTLY_DELETES,
  nightlyScanLimit,
  POST_KEEP_REASONS,
  type PostKeepReason,
  type RetentionDeadlines,
  type RetentionLane,
  segmentRange,
} from './policy';
import { createQualityReader, type QualityReader } from './quality';
import { removePosts } from './removal';

/** A dry run is a sample unless the caller asks for more: reads cost IO too. */
export const DEFAULT_DRY_RUN_LIMIT = 20_000;

export interface PrunePostsOptions extends Partial<RetentionDeadlines> {
  /** Report what would be deleted and write nothing, not even a cursor. */
  dryRun: boolean;
  now?: Date;
  batchSize?: number;
  /** Posts read this run, both deadlines together. */
  scanLimit?: number;
  /** Posts deleted this NIGHT, by every run of it together. */
  maxDeletes?: number;
  /** Walk from the posts imported at this time instead of from the saved cursors. */
  startAt?: Date;
  /** Forget both cursors first (a live run only). */
  resetCursor?: boolean;
  gate: RetentionGate;
  lookup?: typeof lookupOxyUsers;
  maxHistoryReads?: number;
}

export interface LaneReport {
  lane: RetentionLane;
  /** The deadline: imported before this. */
  importedBefore: Date;
  scanned: number;
  /** External posts the walk visited (the rest are native, kept). */
  external: number;
  /** Nothing keeps them: would be deleted (dry run), or were offered to the delete. */
  deletable: number;
  deleted: number;
  deletableByType: Record<string, number>;
  /**
   * Posts kept, per reason. What the database and the dates say is counted for
   * every post; the quality, account and conversation checks run in that order,
   * each only on posts nothing before it kept.
   */
  keptBy: Record<PostKeepReason, number>;
  /** Posts the delete's own re-check kept (something changed since the batch was read). */
  keptAtDelete: number;
  /** Batches the preflight refused; nothing in them was deleted. */
  preflightBlocked: number;
  failedBatches: number;
  /** Posts left behind, kept, because they could not be decided on. */
  skipped: number;
  passCompleted: boolean;
}

export interface PostRetentionReport {
  dryRun: boolean;
  night: string;
  scanned: number;
  deletable: number;
  deleted: number;
  lanes: Record<RetentionLane, LaneReport>;
  cursorWriteFailed: number;
  stopped?: RetentionStopReason;
}

// ── The walk ────────────────────────────────────────────────────────────────

interface Walk {
  rules: LaneRules;
  /** A sampling run's own starting point, instead of the saved cursor. */
  startAt?: Date;
  segment: IdSegment;
  after: string;
  /** Posts scanned since this pass began. */
  inPass: number;
  done: boolean;
  failures: number;
  report: LaneReport;
}

const scopeOf = (lane: RetentionLane): string => `posts:${lane}`;
const encodeCursor = (walk: Walk): string => `${walk.segment}|${walk.after}`;

function decodeCursor(raw: string): { segment: IdSegment; after: string } | null {
  const [segment, after] = raw.split('|');
  const known = ID_SEGMENTS.find((name) => name === segment);
  return known && after ? { segment: known, after } : null;
}

async function startWalk(rules: LaneRules, options: PrunePostsOptions, now: Date): Promise<Walk> {
  const walk: Walk = {
    rules,
    startAt: options.startAt,
    segment: ID_SEGMENTS[0],
    after: segmentStart(ID_SEGMENTS[0], rules, now, options.startAt),
    inPass: 0,
    done: false,
    failures: 0,
    report: {
      lane: rules.lane,
      importedBefore: daysBefore(now, rules.minAgeDays),
      scanned: 0,
      external: 0,
      deletable: 0,
      deleted: 0,
      deletableByType: {},
      keptBy: Object.fromEntries(POST_KEEP_REASONS.map((reason) => [reason, 0])) as Record<
        PostKeepReason,
        number
      >,
      keptAtDelete: 0,
      preflightBlocked: 0,
      failedBatches: 0,
      skipped: 0,
      passCompleted: false,
    },
  };
  if (options.startAt || options.resetCursor) return walk;
  const saved = await readAdminScriptCursor(RETENTION_SCRIPT_NAME, scopeOf(rules.lane));
  // A finished pass of a lane that starts over begins again at the oldest post.
  if (!saved || (saved.completedAt && rules.restarts)) return walk;
  const position = decodeCursor(saved.cursor);
  if (!position) return walk;
  walk.segment = position.segment;
  // A deadline's range moves forward: a cursor left behind it is brought up.
  walk.after = later(position.after, segmentStart(position.segment, rules, now));
  walk.inPass = saved.scanned;
  return walk;
}

/** The later of two ids of one segment: both start with the time, so text order is time order. */
const later = (a: string, b: string): string => (a > b ? a : b);

/** Where a segment's walk begins: the start of the deadline's range, or the sample's start. */
function segmentStart(segment: IdSegment, rules: LaneRules, now: Date, startAt?: Date): string {
  const { after } = segmentRange(segment, rules, now);
  return startAt ? later(after, idFloor(segment, startAt)) : after;
}

async function readPage(walk: Walk, now: Date, limit: number): Promise<string[]> {
  const { before } = segmentRange(walk.segment, walk.rules, now);
  const rows = await withStatementTimeout(RETENTION_LIMITS.statementTimeoutMs, (tx) =>
    tx.execute<{ id: string }>(sql`
      select id from posts
      where id > ${walk.after} and id < ${before}
      order by id
      limit ${limit}
    `),
  );
  return rows.map((row) => row.id);
}

// ── The decision ────────────────────────────────────────────────────────────

/** What the database and the dates alone say keeps a post. */
export function directReasons(post: PostFacts, importedBefore: Date, now: Date): PostKeepReason[] {
  const reasons = [...post.reasons];
  const imported = importedAt(post, now);
  if (!imported) reasons.push('unknownImportTime');
  else if (imported >= importedBefore) reasons.push('tooRecent');
  if (!post.ownerId && !reasons.includes('local')) reasons.push('unknownAuthor');
  return reasons;
}

/** The reasons that keep a post however old it gets: what a conversation looks for. */
function keptForGoodBy(accounts: AccountReader, now: Date) {
  const farFuture = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  return async (posts: readonly PostFacts[]): Promise<Set<string>> => {
    const kept = new Set<string>();
    const undecided: PostFacts[] = [];
    for (const post of posts) {
      // `referenced` is not permanent by itself: a remote reply keeps nobody.
      const permanent = directReasons(post, farFuture, now).some(
        (reason) => reason !== 'referenced',
      );
      if (permanent) kept.add(post.id);
      else undecided.push(post);
    }
    const { reasons } = await accounts(undecided);
    for (const id of reasons.keys()) kept.add(id);
    return kept;
  };
}

interface Readers {
  accounts: AccountReader;
  quality: QualityReader;
  conversation: ConversationReader;
}

interface Decision {
  doomed: PostFacts[];
  remote: Set<string>;
  external: number;
  keptBy: PostKeepReason[];
}

async function decide(
  facts: readonly PostFacts[],
  walk: Walk,
  now: Date,
  readers: Readers,
): Promise<Decision> {
  const keptBy: PostKeepReason[] = [];
  let open = facts.filter((post) => {
    const reasons = directReasons(post, walk.report.importedBefore, now);
    keptBy.push(...reasons);
    return reasons.length === 0;
  });
  const external = facts.filter((post) => !post.reasons.includes('local')).length;
  const keep = (reasonOf: (post: PostFacts) => readonly PostKeepReason[] | undefined): void => {
    open = open.filter((post) => {
      const reasons = reasonOf(post);
      if (!reasons?.length) return true;
      keptBy.push(...reasons);
      return false;
    });
  };

  // Quality first: on the short deadline it settles most posts without asking Oxy.
  if (walk.rules.belowMinimumOnly) {
    const below = await readers.quality(open);
    keep((post) => (below.has(post.id) ? undefined : ['passesQuality']));
  }
  const standing = await readers.accounts(open);
  keep((post) => standing.reasons.get(post.id));
  const conversations = await readers.conversation(open);
  keep((post) => {
    const reason = conversations.get(post.id);
    return reason ? [reason] : undefined;
  });
  return { doomed: open, remote: standing.remote, external, keptBy };
}

// ── The run ─────────────────────────────────────────────────────────────────

/** Errors that may pass on their own: the batch is retried, the run goes on. */
function isTransient(error: unknown): boolean {
  if (error instanceof RetentionAccountsUnknownError) return true;
  // Connection, rollback, resource, lock and cancelled-statement classes, and the
  // driver's own connection failures.
  return /^(08|40|53|55|57)|^CONNECT/.test(sqlStateOf(error) ?? '');
}

export async function prunePosts(options: PrunePostsOptions): Promise<PostRetentionReport> {
  const now = options.now ?? new Date();
  const maxDeletes = options.maxDeletes ?? DEFAULT_NIGHTLY_DELETES;
  if (!(maxDeletes >= 1 && maxDeletes <= MAX_NIGHTLY_DELETES)) {
    throw new Error(
      `[retention] the nightly deletion cap must be 1 to ${MAX_NIGHTLY_DELETES} (got ${maxDeletes})`,
    );
  }
  const scanLimit =
    options.scanLimit ?? (options.dryRun ? DEFAULT_DRY_RUN_LIMIT : nightlyScanLimit(maxDeletes));
  const batchSize = options.batchSize ?? RETENTION_LIMITS.batchSize;
  const lanes = laneRules(options);
  const night = nightKey(now);

  if (options.resetCursor && !options.dryRun) {
    for (const { lane } of lanes) {
      await clearAdminScriptCursor(RETENTION_SCRIPT_NAME, scopeOf(lane));
    }
  }
  const walks: Walk[] = [];
  for (const rules of lanes) walks.push(await startWalk(rules, options, now));

  const accounts = createAccountReader({ lookup: options.lookup });
  const readers: Readers = {
    accounts,
    quality: createQualityReader(options.maxHistoryReads),
    conversation: createConversationReader({ keptForGood: keptForGoodBy(accounts, now) }),
  };

  const report: PostRetentionReport = {
    dryRun: options.dryRun,
    night,
    scanned: 0,
    deletable: 0,
    deleted: 0,
    lanes: Object.fromEntries(walks.map((walk) => [walk.rules.lane, walk.report])) as Record<
      RetentionLane,
      LaneReport
    >,
    cursorWriteFailed: 0,
  };
  let deletedTonight = options.dryRun ? 0 : await nightDeleted(night);

  const saveCursor = async (walk: Walk, completed = false): Promise<void> => {
    if (options.dryRun) return;
    const ok = await recordAdminScriptCursor(RETENTION_SCRIPT_NAME, scopeOf(walk.rules.lane), {
      cursor: encodeCursor(walk),
      scanned: walk.inPass,
      completed,
    });
    if (!ok) report.cursorWriteFailed += 1;
  };

  const advance = async (walk: Walk, ids: readonly string[]): Promise<void> => {
    walk.after = ids[ids.length - 1];
    walk.inPass += ids.length;
    walk.report.scanned += ids.length;
    report.scanned += ids.length;
    await saveCursor(walk);
    if (!options.dryRun) await addNightScanned(night, ids.length);
  };

  /** One batch of one deadline. Returns whether the night's cap stopped it. */
  const runBatch = async (walk: Walk, ids: readonly string[]): Promise<boolean> => {
    const [clock] = await withStatementTimeout(RETENTION_LIMITS.statementTimeoutMs, (tx) =>
      tx.execute<{ now: string }>(sql`select clock_timestamp() as now`),
    );
    const decision = await decide(await loadFacts(ids), walk, now, readers);
    let deleted: string[] = [];
    let blocked = false;
    let overCap = 0;
    if (!options.dryRun && decision.doomed.length > 0) {
      try {
        const removal = await removePosts({
          posts: decision.doomed,
          remote: decision.remote,
          readAt: new Date(clock.now),
          night,
          maxDeletes,
        });
        ({ deleted, overCap } = removal);
        deletedTonight += deleted.length;
        walk.report.deleted += deleted.length;
        report.deleted += deleted.length;
      } catch (error) {
        if (!(error instanceof DeletionPreflightError)) throw error;
        // Fail closed on the batch, never on the run.
        logger.warn('[retention] deletion preflight refused a batch; nothing removed', {
          batchSize: decision.doomed.length,
          blockers: error.blockers,
        });
        walk.report.preflightBlocked += 1;
        blocked = true;
      }
    }

    // Counted once the batch is settled, so a retried batch counts once.
    walk.report.external += decision.external;
    walk.report.deletable += decision.doomed.length;
    report.deletable += decision.doomed.length;
    for (const post of decision.doomed) {
      walk.report.deletableByType[post.type] = (walk.report.deletableByType[post.type] ?? 0) + 1;
    }
    for (const reason of decision.keptBy) walk.report.keptBy[reason] += 1;
    if (!options.dryRun && !blocked) {
      walk.report.keptAtDelete += decision.doomed.length - overCap - deleted.length;
    }
    // A batch the cap cut short is not done: the next night reads it again.
    if (overCap === 0) await advance(walk, ids);
    // The pages' cached copies go now rather than when they expire.
    if (deleted.length > 0) await invalidateMany(deleted);
    return overCap > 0;
  };

  try {
    // A turn that found a segment empty ran no batch, so the gate is not told of
    // one: it would read as a fast batch and forget the slow ones before it.
    let ran = true;
    for (let turn = 0; ; turn += 1) {
      const open = walks.filter((walk) => !walk.done);
      if (open.length === 0) break;
      if (report.scanned >= scanLimit) {
        report.stopped = 'scan-cap';
        break;
      }
      if (!options.dryRun && deletedTonight >= maxDeletes) {
        report.stopped = 'night-cap';
        break;
      }
      const walk = open[turn % open.length];
      if (ran) await options.gate.beforeBatch();
      ran = true;
      const sizes = [batchSize, ...RETENTION_LIMITS.retryBatchSizes];
      const size = Math.min(
        sizes[Math.min(walk.failures, sizes.length - 1)],
        batchSize,
        scanLimit - report.scanned,
      );
      let ids: string[] = [];
      try {
        ids = await readPage(walk, now, size);
        if (ids.length === 0) {
          ran = false;
          const next = ID_SEGMENTS[ID_SEGMENTS.indexOf(walk.segment) + 1];
          if (next) {
            walk.segment = next;
            walk.after = segmentStart(next, walk.rules, now, walk.startAt);
          } else {
            walk.done = true;
            walk.report.passCompleted = true;
            // A lane that only walks forward is never marked finished: it goes on from here.
            if (walk.rules.restarts) await saveCursor(walk, true);
          }
          continue;
        }
        if (await runBatch(walk, ids)) {
          report.stopped = 'night-cap';
          break;
        }
        walk.failures = 0;
      } catch (error) {
        if (!isTransient(error)) throw error;
        options.gate.failed();
        walk.failures += 1;
        walk.report.failedBatches += 1;
        logger.warn('[retention] batch failed; nothing in it was removed', {
          lane: walk.rules.lane,
          batchSize: ids.length || size,
          sqlState: sqlStateOf(error) ?? null,
          error: error instanceof Error ? error.name : 'unknown',
        });
        // A single post that keeps failing is left behind, kept.
        if (walk.failures >= sizes.length && ids.length === 1) {
          walk.report.skipped += 1;
          await advance(walk, ids);
        }
      }
    }
  } catch (error) {
    if (!(error instanceof RetentionStoppedError)) throw error;
    report.stopped = error.reason;
  }
  return report;
}
